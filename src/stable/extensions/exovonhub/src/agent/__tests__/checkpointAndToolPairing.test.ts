import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('vscode', () => ({
  workspace: { workspaceFolders: [] },
}));

import { StateGraphCheckpointer } from '../checkpoint/StateGraphCheckpointer';
import { sanitizeMessagesForCheckpoint, shouldCreateCheckpointForTool } from '../checkpoint/checkpointSanitizer';
import { ToolCallIdTracker } from '../tools/toolCallPairing';

describe('checkpointSanitizer & ToolCallIdTracker', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exovon-chk-pair-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('checkpoints only successful file-mutating tools', () => {
    expect(shouldCreateCheckpointForTool('viewFile', false)).toBe(false);
    expect(shouldCreateCheckpointForTool('multiReadFiles', false)).toBe(false);
    expect(shouldCreateCheckpointForTool('runCommand', false)).toBe(false);
    expect(shouldCreateCheckpointForTool('grepSearch', false)).toBe(false);
    expect(shouldCreateCheckpointForTool('applyPatch', true)).toBe(false);

    expect(shouldCreateCheckpointForTool('createFile', false)).toBe(true);
    expect(shouldCreateCheckpointForTool('applyPatch', false)).toBe(true);
    expect(shouldCreateCheckpointForTool('multiReplaceFiles', false)).toBe(true);
    expect(shouldCreateCheckpointForTool('deleteFile', false)).toBe(true);
  });

  it('strips base64 images and caps oversized strings inside checkpoints and flushes compact JSON', async () => {
    const bigText = 'x'.repeat(6000);
    const bigB64 = 'A'.repeat(3000);
    const sanitized = sanitizeMessagesForCheckpoint([
      {
        role: 'user',
        parts: [
          { text: bigText },
          { inlineData: { mimeType: 'image/png', data: bigB64 } },
        ],
      },
      {
        role: 'user',
        parts: [{ text: `data:image/png;base64,${bigB64}` }],
      },
    ]);

    expect(sanitized[0].parts[0].text.length).toBeLessThan(4200);
    expect(sanitized[0].parts[0].text).toContain('trimmed');
    expect(sanitized[0].parts[1].inlineData.data).toBe('[image omitted from checkpoint]');
    expect(sanitized[1].parts[0].text).toBe('[image data URI omitted from checkpoint]');

    const checkpointer = new StateGraphCheckpointer(tmpDir, path.join(tmpDir, '.store'));
    await checkpointer.createCheckpoint('t1', null, 'tool_complete', 'Edit a.ts', [
      { role: 'user', parts: [{ inlineData: { mimeType: 'image/png', data: bigB64 } }] },
    ]);
    await checkpointer.flush();

    const sessionsPath = path.join(tmpDir, '.store', 'checkpoints', 'sessions.json');
    const raw = fs.readFileSync(sessionsPath, 'utf-8');
    // Compact single-line JSON (no pretty-print indentation bloat)
    expect(raw.includes('\n  ')).toBe(false);
    expect(raw).not.toContain(bigB64);
  });

  it('pairs multiple calls to the same tool in FIFO order without overwriting tool_call_id', () => {
    const tracker = new ToolCallIdTracker();
    const registered = tracker.registerAssistantCalls([
      { functionCall: { name: 'viewFile', args: { relativePath: 'a.rs' } } },
      { functionCall: { name: 'viewFile', args: { relativePath: 'b.rs' } } },
      { functionCall: { id: 'custom-99', name: 'runCommand', args: { command: 'cargo test' } } },
      { functionCall: { name: 'read_file', args: { relativePath: 'c.rs' } } },
    ]);

    expect(registered).toHaveLength(4);
    expect(new Set(registered.map((r) => r.id)).size).toBe(4);

    // Same-tool responses consume distinct FIFO IDs
    expect(tracker.consumeResponseCallId({ name: 'viewFile' })).toBe(registered[0].id);
    expect(tracker.consumeResponseCallId({ name: 'viewFile' })).toBe(registered[1].id);
    // Explicit ID matches exact call
    expect(tracker.consumeResponseCallId({ id: 'custom-99', name: 'runCommand' })).toBe('custom-99');
    // Aliased call (`read_file` -> `viewFile`) falls back cleanly to remaining ordered ID
    expect(tracker.consumeResponseCallId({ name: 'viewFile' })).toBe(registered[3].id);
  });
});
