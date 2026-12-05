import { describe, expect, it, vi } from 'vitest';

vi.mock('vscode', () => ({}));

import {
  AUTO_COMPACTION_THRESHOLD,
  compactAgentMessagesIntelligently,
  computeProjectedContextTokens,
  estimateCanonicalContextTokens,
  resolveEffectiveMaxContextTokens,
  shouldTriggerAutoCompaction,
} from '../autoCompaction';

describe('autoCompaction (85% threshold & intelligent summarization)', () => {
  it('uses authoritative live engineCtxSize for local models without inflating small windows', () => {
    expect(
      resolveEffectiveMaxContextTokens({
        model: 'local:LFM2.5-24B-A2B-QAD-Q4_0.gguf',
        engineCtxSize: 16384,
        savedPrefCtxSize: 32768,
        localConfigCtxSize: 131072,
      }),
    ).toBe(16384);

    expect(
      resolveEffectiveMaxContextTokens({
        model: 'local:Refact-1_6B-fim.i1-Q4_K_M.gguf',
        daemonModelMaxCtx: 4096,
      }),
    ).toBe(4096);

    expect(
      resolveEffectiveMaxContextTokens({
        model: 'gemini-2.5-pro',
      }),
    ).toBe(1000000);
  });

  it('triggers compaction strictly at >= 85% capacity and not at 84%', () => {
    expect(AUTO_COMPACTION_THRESHOLD).toBe(0.85);
    expect(shouldTriggerAutoCompaction(8499, 10000)).toBe(false);
    expect(shouldTriggerAutoCompaction(8500, 10000)).toBe(true);
    expect(shouldTriggerAutoCompaction(850000, 1000000)).toBe(true);
  });

  it('counts system prompt, tool schemas, and projected engine prompt delta accurately', () => {
    const messages = [
      { role: 'user', parts: [{ text: 'hello' }] },
      { role: 'model', parts: [{ text: 'working' }] },
      { role: 'user', parts: [{ text: 'a'.repeat(360) }] },
    ];
    const projected = computeProjectedContextTokens({
      messages,
      systemInstruction: 'sys',
      toolDeclarations: [],
      reportedPromptTokens: 7000,
      reportedTokensBaseMessagesCount: 2,
    });
    expect(projected).toBeGreaterThanOrEqual(7100);
  });

  it('summarizes older turns intelligently via LLM callback while preserving recent tool pairs & valid alternation', async () => {
    const summarizeWithLlm = vi.fn(async () => '- Modified `src/auth.ts`\n- Tests failing on line 42');
    const bigPayload = 'line content\n'.repeat(600);
    const messages = [
      { role: 'user', parts: [{ text: 'Fix login bug in src/auth.ts' }] },
      { role: 'model', parts: [{ functionCall: { name: 'viewFile', args: { relativePath: 'src/auth.ts' } } }] },
      { role: 'user', parts: [{ functionResponse: { name: 'viewFile', response: { result: bigPayload } } }] },
      { role: 'model', parts: [{ functionCall: { name: 'viewFile', args: { relativePath: 'src/session.ts' } } }] },
      { role: 'user', parts: [{ functionResponse: { name: 'viewFile', response: { result: bigPayload } } }] },
      { role: 'model', parts: [{ text: 'Patching src/auth.ts now.' }, { functionCall: { name: 'applyPatch', args: { relativePath: 'src/auth.ts' } } }] },
      { role: 'user', parts: [{ functionResponse: { name: 'applyPatch', response: { result: 'Patched ok' } } }] },
    ];

    const res = await compactAgentMessagesIntelligently({
      messages,
      maxContextTokens: 8192,
      summarizeWithLlm,
    });

    expect(res.compacted).toBe(true);
    expect(res.usedLlm).toBe(true);
    expect(res.afterTokens).toBeLessThan(res.beforeTokens);
    expect(summarizeWithLlm).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(res.messages[0])).toContain('COMPACTED_WORKING_MEMORY');
    expect(JSON.stringify(res.messages[0])).toContain('Modified `src/auth.ts`');
    // Latest tool pair must remain intact verbatim
    expect(JSON.stringify(res.messages)).toContain('Patched ok');
    // Roles must alternate cleanly
    for (let i = 0; i < res.messages.length - 1; i++) {
      expect(res.messages[i].role).not.toBe(res.messages[i + 1].role);
    }
  });

  it('falls back to structured deterministic memory digest when LLM callback fails', async () => {
    const bigPayload = 'x'.repeat(8000);
    const messages = [
      { role: 'user', parts: [{ text: 'Build chart component' }] },
      { role: 'model', parts: [{ functionCall: { name: 'viewFile', args: { relativePath: 'src/Chart.tsx' } } }] },
      { role: 'user', parts: [{ functionResponse: { name: 'viewFile', response: { result: bigPayload } } }] },
      { role: 'model', parts: [{ text: 'Inspecting styles next' }] },
      { role: 'user', parts: [{ text: 'Continue with SVG export' }] },
    ];

    const res = await compactAgentMessagesIntelligently({
      messages,
      maxContextTokens: 4096,
      summarizeWithLlm: async () => {
        throw new Error('offline');
      },
    });

    expect(res.compacted).toBe(true);
    expect(res.usedLlm).toBe(false);
    const memoryText = JSON.stringify(res.messages[0]);
    expect(memoryText).toContain('Build chart component');
    expect(memoryText).toContain('src/Chart.tsx');
    expect(estimateCanonicalContextTokens(res.messages)).toBeLessThan(res.beforeTokens);
  });
});
