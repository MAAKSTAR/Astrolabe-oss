import { describe, expect, it } from 'vitest';
import {
  applyAtMentionReplacement,
  detectAtMentionQuery,
  scoreWorkspaceFuzzy,
} from '../fuzzyFileMatch';
import {
  clampReasoningSelection,
  getReasoningCapabilities,
  isReasoningSupportedModel,
} from '../reasoningSupport';

describe('fuzzyFileMatch & reasoningSupport', () => {
  it('detects @query at start or after whitespace and ignores email-like tokens', () => {
    expect(detectAtMentionQuery('@chsc', 5)).toEqual({ start: 0, end: 5, query: 'chsc' });
    expect(detectAtMentionQuery('inspect @src/App.tsx', 20)).toEqual({
      start: 8,
      end: 20,
      query: 'src/App.tsx',
    });
    expect(detectAtMentionQuery('user@example.com', 16)).toBeNull();
    expect(detectAtMentionQuery('hello @', 7)).toEqual({ start: 6, end: 7, query: '' });
  });

  it('replaces or strips @query cleanly while preserving surrounding spacing', () => {
    expect(applyAtMentionReplacement('check @chsc please', { start: 6, end: 11 }, '')).toEqual({
      nextValue: 'check please',
      nextCursor: 6,
    });
    expect(applyAtMentionReplacement('@/home/ma', { start: 0, end: 9 }, '@/home/maakstar/')).toEqual({
      nextValue: '@/home/maakstar/',
      nextCursor: 16,
    });
  });

  it('scores subsequence matches cleanly', () => {
    const exact = scoreWorkspaceFuzzy('chsc', 'webview-ui/src/components/ChatScreen.tsx');
    const miss = scoreWorkspaceFuzzy('zzz', 'webview-ui/src/components/ChatScreen.tsx');
    expect(exact).toBeGreaterThan(0);
    expect(miss).toBe(0);
  });

  it('detects reasoning models accurately and honors daemon GGUF capabilities', () => {
    expect(isReasoningSupportedModel('')).toBe(false);
    expect(isReasoningSupportedModel('local:Qwen3.5-4B-Q5_K_S.gguf')).toBe(true);
    expect(isReasoningSupportedModel('gemini-2.5-pro')).toBe(true);
    expect(isReasoningSupportedModel('flux-dev.safetensors', { modality: 'image' })).toBe(false);
    expect(isReasoningSupportedModel('llama-3.1-8b-instruct.gguf')).toBe(false);
    expect(isReasoningSupportedModel('local:Refact-1_6B-fim.i1-Q4_K_M.gguf')).toBe(false);

    // Daemon metadata overrides coarse filename matches (e.g. Qwen3-VL instruct GGUF without thinking)
    const instructQwen = getReasoningCapabilities('local:Qwen-Image-2.1-Turbo.gguf', {
      architecture: 'qwen3vl',
      reasoning_capabilities: { supported: false, can_toggle: false, default_enabled: false, modes: [], efforts: [] },
    });
    expect(instructQwen.supported).toBe(false);

    // Spark supports only low/high effort; Bonsai supports xhigh/medium/low; Qwen3.5 supports toggle only
    const sparkCaps = getReasoningCapabilities('local:Spark-X2.6-4B-Q5_K_S.gguf', {
      reasoning_capabilities: {
        supported: true,
        can_toggle: true,
        default_enabled: true,
        modes: ['auto', 'on', 'off'],
        efforts: ['auto', 'low', 'high'],
      },
    });
    expect(sparkCaps.efforts).toEqual(['auto', 'low', 'high']);
    expect(clampReasoningSelection('on', 'medium', sparkCaps)).toEqual({ mode: 'on', effort: 'auto' });

    const bonsaiCaps = getReasoningCapabilities('local:Ternary-Bonsai-2.5-27B-PTQ1_0.gguf');
    expect(bonsaiCaps.efforts).toEqual(['auto', 'low', 'medium', 'xhigh']);

    const qwen35Caps = getReasoningCapabilities('local:Qwen3.5-4B-Q5_K_S.gguf');
    expect(qwen35Caps.modes).toEqual(['auto', 'on', 'off']);
    expect(qwen35Caps.efforts).toEqual([]);

    const gemProCaps = getReasoningCapabilities('gemini-2.5-pro');
    expect(gemProCaps.canToggle).toBe(false);
    expect(gemProCaps.modes).toEqual(['on']);
    expect(clampReasoningSelection('off', 'high', gemProCaps)).toEqual({ mode: 'on', effort: 'high' });
  });
});
