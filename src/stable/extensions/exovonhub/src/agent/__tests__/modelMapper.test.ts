import { describe, expect, it, vi } from 'vitest';

vi.mock('vscode', () => ({
  workspace: {
    getConfiguration: () => ({
      get: () => 16384,
    }),
  },
}));

import { buildOpenAiPayload } from '../modelMapper';

describe('buildOpenAiPayload reasoning clamping', () => {
  it('omits thinking parameters when model does not support reasoning', () => {
    const payload = buildOpenAiPayload('Refact-1_6B-fim.i1-Q4_K_M.gguf', [], [], {
      reasoning: {
        mode: 'on',
        effort: 'high',
        supported: false,
        canToggle: false,
        supportedEfforts: [],
      },
    });
    expect(payload.reasoning_effort).toBeUndefined();
    expect(payload.chat_template_kwargs).toBeUndefined();
  });

  it('uses model-specific disableViaEffort sentinel and omits unsupported efforts', () => {
    const qwen4Off = buildOpenAiPayload('Qwen4-35B-A3B.gguf', [], [], {
      reasoning: {
        mode: 'off',
        effort: 'auto',
        supported: true,
        canToggle: true,
        supportedEfforts: ['auto', 'low', 'high', 'xhigh'],
        disableViaEffort: 'off',
      },
    });
    expect(qwen4Off.reasoning_effort).toBe('off');
    expect(qwen4Off.chat_template_kwargs?.enable_thinking).toBe(false);

    const sparkInvalidEffort = buildOpenAiPayload('Spark-X2.6-4B.gguf', [], [], {
      reasoning: {
        mode: 'on',
        effort: 'medium', // not supported by Spark (only low, high)
        supported: true,
        canToggle: true,
        supportedEfforts: ['auto', 'low', 'high'],
      },
    });
    expect(sparkInvalidEffort.reasoning_effort).toBeUndefined();
    expect(sparkInvalidEffort.chat_template_kwargs?.enable_thinking).toBe(true);

    const bonsaiValidXHigh = buildOpenAiPayload('Ternary-Bonsai-2.5-27B.gguf', [], [], {
      reasoning: {
        mode: 'on',
        effort: 'xhigh',
        supported: true,
        canToggle: true,
        supportedEfforts: ['auto', 'low', 'medium', 'xhigh'],
      },
    });
    expect(bonsaiValidXHigh.reasoning_effort).toBe('xhigh');
    expect(bonsaiValidXHigh.chat_template_kwargs?.reasoning_effort).toBe('xhigh');
    expect(bonsaiValidXHigh.cache_prompt).toBeUndefined();

    const cachedLocal = buildOpenAiPayload('Qwen4-35B-A3B.gguf', [], [], {
      cachePrompt: true,
    });
    expect(cachedLocal.cache_prompt).toBe(true);
  });
});
