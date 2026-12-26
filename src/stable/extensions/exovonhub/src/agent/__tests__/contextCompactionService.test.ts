import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { describe, it, expect, vi, afterEach } from 'vitest';

const findFilesMock = vi.fn(async (..._args: any[]) => []);

vi.mock('vscode', () => ({
  workspace: {
    findFiles: (...args: any[]) => findFilesMock(...args),
    getConfiguration: () => ({ get: () => undefined }),
  },
}));

import {
  formatMessagesForCompaction,
  buildCompactionPrompts,
  cleanCompactedOutput,
  compactConversationWithLlm,
} from '../ContextCompactionService';
import { CompactionProgressEvent, streamOpenAiCompaction } from '../contextCompactionStream';
import { resolveContextFilesContent } from '../ContextFileResolver';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exovon-compact-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  findFilesMock.mockReset();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('ContextCompactionService', () => {
  it('slices messages at latest cleared/compacted boundary and strips base64 payloads', () => {
    const formatted = formatMessagesForCompaction([
      { id: '1', sender: 'user', text: 'STALE_BEFORE_CLEAR' },
      { id: '2', sender: 'agent', text: 'STALE_ANSWER_BEFORE_CLEAR' },
      { id: '3', sender: 'agent', contextMarkerType: 'cleared', text: 'Context cleared' },
      { id: '4', sender: 'user', text: 'Inspect ![shot](data:image/png;base64,AAAA)', contextFiles: ['src/App.tsx'] },
      {
        id: '5',
        sender: 'agent',
        text: 'Found bug in App.tsx. *Saved to: `assets/fixed.png`*',
        timeline: [{ type: 'tool', toolName: 'viewFile', status: 'success' }],
      },
    ]);

    expect(formatted.transcript).not.toContain('STALE_BEFORE_CLEAR');
    expect(formatted.transcript).not.toContain('base64,');
    expect(formatted.transcript).toContain('[Attached files: src/App.tsx]');
    expect(formatted.transcript).toContain('assets/fixed.png');
    expect(formatted.transcript).toContain('[Tools run: viewFile(success)]');
    expect(formatted.anchorMessageId).toBe('5');
    expect(formatted.beforeTokens).toBeGreaterThan(0);
  });

  it('prompts the LLM to keep essentials and forget stale noise, stripping thought tags', async () => {
    const { systemPrompt, userPrompt } = buildCompactionPrompts('USER: Fix auth bug');
    expect(systemPrompt).toContain('KEEP everything necessary');
    expect(systemPrompt).toContain('FORGET everything unnecessary');
    expect(userPrompt).toContain('<CONVERSATION>');

    expect(cleanCompactedOutput('<thought>internal scratchpad</thought>## Active Goal\n- Fix bug')).toBe(
      '## Active Goal\n- Fix bug',
    );

    const mockLlm = vi.fn(async () => '<think>thinking...</think>## Active Goal\n- Fix App.tsx line 10');
    const res = await compactConversationWithLlm({
      model: 'local:Xing4.0-29B',
      messages: [
        { id: 'm1', sender: 'user', text: 'Please read App.tsx and fix the bug and write tests' },
        { id: 'm2', sender: 'agent', text: 'Lots of verbose exploration output '.repeat(20) },
      ],
      reportedContextTokens: 4800,
      customLlmCall: mockLlm,
    });

    expect(mockLlm).toHaveBeenCalledTimes(1);
    expect(res.success).toBe(true);
    expect(res.compactedSummary).toBe('## Active Goal\n- Fix App.tsx line 10');
    expect(res.compactedSummary).not.toContain('<think>');
    expect(res.beforeTokens).toBe(4800);
    expect(res.beforeTokens).toBeGreaterThan(res.afterTokens);
  });

  it('rejects diffusion models and empty histories cleanly', async () => {
    const diffRes = await compactConversationWithLlm({
      model: 'diffusion:flux1-schnell',
      messages: [{ id: '1', sender: 'user', text: 'hi' }],
    });
    expect(diffRes.success).toBe(false);
    expect(diffRes.error).toContain('text LLM');

    const emptyRes = await compactConversationWithLlm({
      model: 'local:Xing4.0',
      messages: [],
    });
    expect(emptyRes.success).toBe(false);
  });

  it('resolves dropped absolute, file:// URL, relative, and duplicate context files cleanly', async () => {
    const ws = makeTempDir();
    const nestedDir = path.join(ws, 'src');
    fs.mkdirSync(nestedDir, { recursive: true });
    const fileA = path.join(nestedDir, 'My File.ts');
    const fileB = path.join(ws, 'notes.md');
    fs.writeFileSync(fileA, 'export const answer = 42;');
    fs.writeFileSync(fileB, '# Design Notes');

    const outsideDir = makeTempDir();
    const externalFile = path.join(outsideDir, 'external.py');
    fs.writeFileSync(externalFile, 'print("hello from outside workspace")');

    const content = await resolveContextFilesContent(ws, [
      `file://${encodeURI(fileA)}`,
      'src/My File.ts', // duplicate after resolution
      'notes.md',
      externalFile,
    ]);

    expect(content).toContain('[Context File: src/My File.ts]');
    expect(content).toContain('export const answer = 42;');
    expect(content).toContain('[Context File: notes.md]');
    expect(content).toContain('# Design Notes');
    expect(content).toContain(`[Context File: ${externalFile}]`);
    expect(content).toContain(`print("hello from outside workspace")`);
    expect(content.match(/\[Context File: src\/My File\.ts\]/g)?.length).toBe(1);
  });

  it('extracts fallback timeline text items and skips in-progress compactContext placeholders', () => {
    const formatted = formatMessagesForCompaction([
      {
        id: '1',
        sender: 'user',
        text: 'Inspect src/App.tsx',
      },
      {
        id: '2',
        sender: 'agent',
        text: '',
        timeline: [
          { type: 'think', status: 'success', content: 'Thinking...' },
          { type: 'text', status: 'success', content: 'Checked App.tsx and found state bug.' },
          { type: 'tool', toolName: 'viewFile', status: 'success' },
        ],
      },
      {
        id: '3',
        sender: 'agent',
        text: '',
        timeline: [
          { type: 'think', status: 'running', content: '' },
          { type: 'tool', toolName: 'compactContext', status: 'running' },
        ],
      },
    ]);

    expect(formatted.transcript).toContain('Checked App.tsx and found state bug.');
    expect(formatted.transcript).not.toContain('compactContext(running)');
  });

  it('preserves reasoningSummary alongside clean compactedSummary and on empty-output failure', async () => {
    const events: CompactionProgressEvent[] = [];
    const res = await compactConversationWithLlm({
      model: 'local:Qwen3.5-9B',
      messages: [{ id: '1', sender: 'user', text: 'Fix bug in src/main.ts and run tests' }],
      onProgress: (ev) => events.push(ev),
      customLlmCall: async () => '<think>Reviewing modified files and test results.</think>\n## Active Goal\n- Fix src/main.ts',
    });

    expect(res.success).toBe(true);
    expect(res.reasoningSummary).toBe('Reviewing modified files and test results.');
    expect(res.compactedSummary).toBe('## Active Goal\n- Fix src/main.ts');
    expect(res.compactedSummary).not.toContain('<think>');
    expect(events).toEqual([
      { type: 'reasoning', text: 'Reviewing modified files and test results.' },
      { type: 'output', text: '## Active Goal\n- Fix src/main.ts' },
    ]);

    const failRes = await compactConversationWithLlm({
      model: 'local:Qwen3.5-9B',
      messages: [{ id: '1', sender: 'user', text: 'Fix bug in src/main.ts' }],
      customLlmCall: async () => '<think>Partial thought before token limit</think>',
    });
    expect(failRes.success).toBe(false);
    expect(failRes.reasoningSummary).toBe('Partial thought before token limit');
  });

  it('streams OpenAI SSE delta.reasoning_content and <think> tags into ordered reasoning and output events', async () => {
    const sseChunks = [
      'data: ' + JSON.stringify({ choices: [{ delta: { reasoning_content: 'Channel thought. ' } }] }) + '\n\n',
      'data: ' + JSON.stringify({ choices: [{ delta: { content: '<thi' } }] }) + '\n\n',
      'data: ' + JSON.stringify({ choices: [{ delta: { content: 'nk>Inline thought.</thi' } }] }) + '\n\n',
      'data: ' + JSON.stringify({ choices: [{ delta: { content: 'nk>\n\n## Brief\n- Keep ' } }] }) + '\n\n',
      'data: ' + JSON.stringify({ choices: [{ delta: { content: 'state intact.' } }] }) + '\n\n',
      'data: [DONE]\n\n',
    ];

    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      for (const chunk of sseChunks) {
        res.write(chunk);
      }
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address() as { port: number };

    try {
      const events: CompactionProgressEvent[] = [];
      const result = await streamOpenAiCompaction({
        endpoint: {
          isHttps: false,
          hostname: '127.0.0.1',
          port: address.port,
          path: '/v1/chat/completions',
          apiKey: 'local',
          targetModel: 'Qwen3.5-9B',
        },
        systemPrompt: 'sys',
        userPrompt: 'usr',
        maxTokens: 4096,
        onProgress: (ev) => events.push(ev),
      });

      expect(result.reasoning).toBe('Channel thought. Inline thought.');
      expect(result.output).toBe('## Brief\n- Keep state intact.');
      expect(events.map((e) => e.type)).toEqual(['reasoning', 'reasoning', 'output', 'output']);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('preserves detailed compaction summaries beyond 4,000 characters and lets the model choose length', async () => {
    const detailedSummary = Array.from(
      { length: 90 },
      (_, idx) => `- File src/module_${idx}.rs: updated chunked noise sampler and mesher state #${idx} (${'detail '.repeat(8)})`,
    ).join('\n');
    expect(detailedSummary.length).toBeGreaterThan(6000);

    const prompts = buildCompactionPrompts('User asked to optimize chunk generation.');
    expect(prompts.systemPrompt).not.toContain('under 700 words');
    expect(prompts.userPrompt).not.toContain('under 700 words');

    const res = await compactConversationWithLlm({
      model: 'local:Qwen4-35B',
      messages: [
        { id: '1', sender: 'user', text: 'Optimize chunk generation and meshing in src/' },
        { id: '2', sender: 'agent', text: 'Implemented simplex noise and greedy meshing across all modules.' },
      ],
      customLlmCall: async () => detailedSummary,
    });

    expect(res.success).toBe(true);
    expect(res.compactedSummary.length).toBeGreaterThan(6000);
    expect(res.compactedSummary).not.toContain('[session entry trimmed for memory budget]');
    expect(res.compactedSummary).toBe(detailedSummary);
  });
});
