import { describe, it, expect } from 'vitest';
import {
  computeFallbackCompletionTps,
  extractTimingMetrics,
  mergeUsageAndTimings,
  ThinkTagStreamNormalizer,
  ThoughtAnswerStreamRouter,
  ToolCallAccumulator,
} from '../openAiStreamHelpers';
import {
  adaptPromptForNativeReasoning,
  extractThoughtAndCleanText,
  stripThoughtWrapperTags,
} from '../thoughtMarkup';

describe('ToolCallAccumulator', () => {
  it('accumulates interleaved parallel tool calls keyed by tc.index without clobbering arguments', () => {
    const acc = new ToolCallAccumulator();

    expect(
      acc.pushDeltas([
        { index: 0, id: 'call_a', function: { name: 'viewFile', arguments: '{"rel' } },
        { index: 1, id: 'call_b', function: { name: 'listDir', arguments: '{"rel' } },
      ]),
    ).toEqual([]);

    expect(
      acc.pushDeltas([
        { index: 1, function: { arguments: 'ativePath":"src"}' } },
        { index: 0, function: { arguments: 'ativePath":"src/a.ts"}' } },
      ]),
    ).toEqual([]);

    const flushed = acc.flushAll();
    expect(flushed).toEqual([
      { id: 'call_a', name: 'viewFile', args: { relativePath: 'src/a.ts' } },
      { id: 'call_b', name: 'listDir', args: { relativePath: 'src' } },
    ]);
    expect(acc.hasPending()).toBe(false);
  });

  it('flushes displaced call if a runtime reuses the same index for a subsequent tool call', () => {
    const acc = new ToolCallAccumulator();
    acc.pushDeltas([{ index: 0, id: 'c1', function: { name: 'listDir', arguments: '{"relativePath":"."}' } }]);

    const displaced = acc.pushDeltas([
      { index: 0, id: 'c2', function: { name: 'viewFile', arguments: '{"relativePath":"README.md"}' } },
    ]);
    expect(displaced).toEqual([
      { id: 'c1', name: 'listDir', args: { relativePath: '.' } },
    ]);

    expect(acc.flushAll()).toEqual([
      { id: 'c2', name: 'viewFile', args: { relativePath: 'README.md' } },
    ]);
  });

  it('handles malformed JSON args safely without dropping valid sibling calls', () => {
    const acc = new ToolCallAccumulator();
    acc.pushDeltas([
      { index: 0, function: { name: 'brokenTool', arguments: '{not-json' } },
      { index: 1, function: { name: 'listDir', arguments: '{"relativePath":"src"}' } },
    ]);

    expect(acc.flushAll()).toEqual([
      { name: 'brokenTool', args: {} },
      { name: 'listDir', args: { relativePath: 'src' } },
    ]);
  });
});

describe('ThinkTagStreamNormalizer', () => {
  it('normalizes <think>...</think> split across arbitrary chunk boundaries into <thought>...</thought>', () => {
    const normalizer = new ThinkTagStreamNormalizer();
    const chunks = ['<th', 'ink>Analyzing', ' code</thi', 'nk>\nDone.'];
    const output = chunks.map((c) => normalizer.push(c)).join('') + normalizer.flush();
    expect(output).toBe('<thought>Analyzing code</thought>\nDone.');
  });

  it('handles case-insensitive tags and preserves unrelated < expressions', () => {
    const normalizer = new ThinkTagStreamNormalizer();
    const chunks = ['x <', ' y and <THI', 'NK>reasoning</TH', 'INK> answer'];
    const output = chunks.map((c) => normalizer.push(c)).join('') + normalizer.flush();
    expect(output).toBe('x < y and <thought>reasoning</thought> answer');
  });

  it('flushes trailing partial prefixes cleanly at end of stream', () => {
    const normalizer = new ThinkTagStreamNormalizer();
    expect(normalizer.push('Hello <thi')).toBe('Hello ');
    expect(normalizer.flush()).toBe('<thi');
  });
});

describe('computeFallbackCompletionTps', () => {
  it('computes TPS from elapsed generation time and usage.completion_tokens', () => {
    const tps = computeFallbackCompletionTps({
      generationStartMs: 1000,
      nowMs: 3000,
      completionTokens: 50,
      streamedChunkCount: 10,
    });
    expect(tps).toBe(25);
  });

  it('falls back to streamedChunkCount when completion_tokens is unavailable', () => {
    const tps = computeFallbackCompletionTps({
      generationStartMs: 1000,
      nowMs: 2000,
      streamedChunkCount: 18,
    });
    expect(tps).toBe(18);
  });

  it('returns undefined when generationStartMs is missing or token count is zero', () => {
    expect(computeFallbackCompletionTps({ generationStartMs: undefined, completionTokens: 10 })).toBeUndefined();
    expect(computeFallbackCompletionTps({ generationStartMs: 1000, nowMs: 2000, completionTokens: 0 })).toBeUndefined();
  });
});

describe('ThoughtAnswerStreamRouter', () => {
  it('streams reasoning inside <think>...</think> and immediately emits post-think Markdown answer', () => {
    const router = new ThoughtAnswerStreamRouter();
    const chunks = ['<th', 'ink>Step 1', ' check</thi', 'nk>\n\n**Final', ' Answer**'];
    const reasoningParts: string[] = [];
    const answerParts: string[] = [];

    for (const c of chunks) {
      const out = router.push(c);
      if (out.reasoning) reasoningParts.push(out.reasoning);
      if (out.answer) answerParts.push(out.answer);
    }
    const tail = router.flush();
    if (tail.reasoning) reasoningParts.push(tail.reasoning);
    if (tail.answer) answerParts.push(tail.answer);

    expect(reasoningParts.join('')).toBe('Step 1 check');
    expect(answerParts).toEqual(['**Final', ' Answer**']);
  });

  it('suppresses whitespace and raw <call:> tool-call markup after </thought>', () => {
    const router = new ThoughtAnswerStreamRouter();
    const chunks = ['<thought>Need to inspect</thought>', '\n  \n<', 'call:listDir(relativePath=".")>'];
    let reasoning = '';
    let answer = '';

    for (const c of chunks) {
      const out = router.push(c);
      reasoning += out.reasoning;
      answer += out.answer;
    }
    const tail = router.flush();
    reasoning += tail.reasoning;
    answer += tail.answer;

    expect(reasoning).toBe('Need to inspect');
    expect(answer).toBe('');
  });

  it('streams plain responses without thinking tags and preserves unrelated < comparisons', () => {
    const router = new ThoughtAnswerStreamRouter();
    const chunks = ['  Here is ', 'x <', ' y\nDone.'];
    let reasoning = '';
    let answer = '';

    for (const c of chunks) {
      const out = router.push(c);
      reasoning += out.reasoning;
      answer += out.answer;
    }
    const tail = router.flush();
    reasoning += tail.reasoning;
    answer += tail.answer;

    expect(reasoning).toBe('');
    expect(answer).toBe('Here is x < y\nDone.');
  });

  it('buffers partial < tag prefixes safely across chunks inside and outside thinking', () => {
    const router = new ThoughtAnswerStreamRouter();
    expect(router.push('<|thou')).toEqual({ reasoning: '', answer: '' });
    expect(router.push('ght|>Plan<|end_of_')).toEqual({ reasoning: 'Plan', answer: '' });
    expect(router.push('thought|>  Hi!')).toEqual({ reasoning: '', answer: 'Hi!' });
    expect(router.flush()).toEqual({ reasoning: '', answer: '' });
  });

  it('routes Gemma 4 <|channel>thought...<channel|> and malformed <thought without > out of answer', () => {
    const gemma = new ThoughtAnswerStreamRouter();
    const g1 = gemma.push('<|chan');
    const g2 = gemma.push('nel>thought\nLet me plan.<chan');
    const g3 = gemma.push('nel|>  Final SVG ready.');
    const gf = gemma.flush();
    expect(g1.reasoning + g2.reasoning + g3.reasoning + gf.reasoning).toBe('Let me plan.');
    expect(g1.answer + g2.answer + g3.answer + gf.answer).toBe('Final SVG ready.');

    const malformed = new ThoughtAnswerStreamRouter();
    const m1 = malformed.push('<thought I will create ');
    const m2 = malformed.push('horse_desert.html.<call:createFile(relativePath="horse_desert.html")>');
    const mf = malformed.flush();
    expect(m1.reasoning + m2.reasoning + mf.reasoning).toBe('I will create horse_desert.html.');
    expect(m1.answer + m2.answer + mf.answer).toBe('');
  });

  it('suppresses stray closing tags and preserves non-tag words like <thoughtful', () => {
    const router = new ThoughtAnswerStreamRouter();
    const a1 = router.push('Plan in prefix</thi');
    const a2 = router.push('nk>\n\nRead <thoughtful note>');
    const af = router.flush();
    expect(a1.answer + a2.answer + af.answer).toBe('Plan in prefix\n\nRead <thoughtful note>');
  });
});

describe('thoughtMarkup helpers', () => {
  it('strips malformed unclosed <thought openers and channel blocks without harming prose', () => {
    expect(
      extractThoughtAndCleanText('<thought I will create horse_desert.html'),
    ).toEqual({
      cleanText: '',
      thought: 'I will create horse_desert.html',
    });

    expect(
      extractThoughtAndCleanText('<|channel>thought\nInternal plan<channel|>Done! <thoughtful>'),
    ).toEqual({
      cleanText: 'Done! <thoughtful>',
      thought: 'Internal plan',
    });

    expect(stripThoughtWrapperTags('<thought>Keep inner </thought><channel|>text')).toBe('Keep inner text');
  });

  it('adapts system prompt to native thinking when model natively supports reasoning', () => {
    const prompt = '- Formulate a clear strategy in your internal <thought>...</thought>.\n5. Always wrap internal reasoning in <thought>...</thought> tags. Only text outside those tags is shown to the user.';
    const adapted = adaptPromptForNativeReasoning(prompt);
    expect(adapted).not.toContain('<thought>...</thought>');
    expect(adapted).toContain('native thinking channel');
  });
});

describe('extractTimingMetrics', () => {
  it('extracts prompt_tps, completion_tps, token counts, and latencies from llama.cpp timings', () => {
    expect(
      extractTimingMetrics({
        prompt_n: 1240,
        predicted_n: 86,
        prompt_per_second: 512.4,
        predicted_per_second: 42.8,
        prompt_ms: 2420,
        predicted_ms: 2009,
      }),
    ).toEqual({
      prompt_tokens: 1240,
      prompt_eval_tokens: 1240,
      completion_tokens: 86,
      prompt_tps: 512.4,
      completion_tps: 42.8,
      prompt_time_ms: 2420,
      completion_time_ms: 2009,
    });
  });

  it('ignores non-positive or missing fields cleanly', () => {
    expect(extractTimingMetrics(null)).toEqual({});
    expect(extractTimingMetrics({ prompt_n: 0, predicted_per_second: -1, prompt_per_second: Number.NaN })).toEqual({});
  });
});

describe('mergeUsageAndTimings', () => {
  it('never lets KV-cached timings.prompt_n overwrite explicit usage.prompt_tokens', () => {
    const merged = mergeUsageAndTimings(
      { prompt_tokens: 14000, completion_tokens: 120, total_tokens: 14120 },
      { cache_n: 13603, prompt_n: 397, predicted_n: 120, prompt_per_second: 610.5, predicted_per_second: 45.2, prompt_ms: 650, predicted_ms: 2655 },
    );
    expect(merged).toMatchObject({
      prompt_tokens: 14000,
      completion_tokens: 120,
      total_tokens: 14120,
      prompt_eval_tokens: 397,
      cache_tokens: 13603,
      prompt_tps: 610.5,
      completion_tps: 45.2,
      prompt_time_ms: 650,
      completion_time_ms: 2655,
    });
  });

  it('sums cache_n + prompt_n for active prompt_tokens when usage is omitted', () => {
    const merged = mergeUsageAndTimings(undefined, {
      cache_n: 13603,
      prompt_n: 397,
      predicted_n: 80,
      prompt_per_second: 500,
      predicted_per_second: 40,
    });
    expect(merged).toMatchObject({
      prompt_tokens: 14000,
      completion_tokens: 80,
      total_tokens: 14080,
      prompt_eval_tokens: 397,
      cache_tokens: 13603,
    });
  });
});
