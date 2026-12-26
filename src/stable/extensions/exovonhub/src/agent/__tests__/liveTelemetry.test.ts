import { describe, expect, it } from 'vitest';
import { LiveTelemetryTracker } from '../liveTelemetry';

describe('LiveTelemetryTracker', () => {
  it('tracks live prefill progress and computes prefill TPS', () => {
    const tracker = new LiveTelemetryTracker();
    tracker.beginTurn('qwen2.5-coder-32b', 1000);

    let snap = tracker.getSnapshot(1000);
    expect(snap.phase).toBe('prefilling');
    expect(snap.modelName).toBe('qwen2.5-coder-32b');

    tracker.observePromptProgress(4000, 1000, 1250);
    snap = tracker.getSnapshot(1250);
    expect(snap.phase).toBe('prefilling');
    expect(snap.promptTokens).toBe(4000);
    expect(snap.promptProcessed).toBe(1000);
    expect(snap.prefillTimeMs).toBe(250);
    expect(snap.prefillTps).toBe(4000);

    tracker.observePromptProgress(4000, 4000, 2000);
    snap = tracker.getSnapshot(2000);
    expect(snap.promptProcessed).toBe(4000);
    expect(snap.prefillTimeMs).toBe(1000);
    expect(snap.prefillTps).toBe(4000);
  });

  it('captures KV cache hits and engine prefill/decode timings', () => {
    const tracker = new LiveTelemetryTracker();
    tracker.beginTurn('llama-3.3-70b', 5000);

    tracker.observeTimings(
      {
        prompt_n: 512,
        cache_n: 1536,
        prompt_ms: 256,
        prompt_per_second: 2000,
        predicted_n: 120,
        predicted_ms: 2000,
        predicted_per_second: 60.24,
      },
      {
        prompt_tokens: 2048,
        completion_tokens: 120,
      },
      7500,
    );

    const snap = tracker.getSnapshot(7500);
    expect(snap.promptTokens).toBe(2048);
    expect(snap.promptEvalTokens).toBe(512);
    expect(snap.cachedTokens).toBe(1536);
    expect(snap.prefillTimeMs).toBe(256);
    expect(snap.prefillTps).toBe(2000);
    expect(snap.generatedTokens).toBe(120);
    expect(snap.decodeTimeMs).toBe(2000);
    expect(snap.avgDecodeTps).toBe(60.2);
    expect(snap.decodeTps).toBe(60.2);
  });

  it('computes rolling sliding-window decode TPS and phase transitions smoothly', () => {
    const tracker = new LiveTelemetryTracker();
    tracker.beginTurn('deepseek-r1', 1000);

    // Reasoning phase at 40 t/s (4 tokens per 100ms)
    tracker.observeGeneratedDelta(4, 'reasoning', 1100);
    expect(tracker.getSnapshot(1100).phase).toBe('thinking');

    for (let t = 1200; t <= 2100; t += 100) {
      tracker.observeGeneratedDelta(4, 'reasoning', t);
    }
    let snap = tracker.getSnapshot(2100);
    expect(snap.phase).toBe('thinking');
    expect(snap.decodeTps).toBe(40);
    expect(snap.avgDecodeTps).toBe(40);
    expect(snap.generatedTokens).toBe(44);
    expect(snap.decodeTimeMs).toBe(1000);

    // Speed increases to 100 t/s (10 tokens per 100ms) over >2s window so old 40 t/s samples age out
    for (let t = 2200; t <= 4600; t += 100) {
      tracker.observeGeneratedDelta(10, 'answer', t);
    }
    snap = tracker.getSnapshot(4600);
    expect(snap.phase).toBe('decoding');
    expect(snap.decodeTps).toBe(100);
    expect(snap.avgDecodeTps).toBeGreaterThan(75);
    expect(snap.avgDecodeTps).toBeLessThan(95);

    // Tool call phase and multi-step accumulation
    tracker.observeGeneratedDelta(5, 'tool', 4700);
    expect(tracker.getSnapshot(4700).phase).toBe('tool_calling');

    tracker.beginStep(5000);
    expect(tracker.getSnapshot(5000).phase).toBe('prefilling');
    expect(tracker.getSnapshot(5000).decodeTps).toBeUndefined();

    tracker.observeGeneratedDelta(10, 'answer', 5100);
    tracker.observeGeneratedDelta(10, 'answer', 5300);
    tracker.finalizeTurn(undefined, 5400);

    snap = tracker.getSnapshot(5400);
    expect(snap.phase).toBe('idle');
    expect(snap.avgDecodeTps).toBe(50);
    expect(snap.generatedTokens).toBe(44 + 250 + 5 + 20);
  });
});
