export type TelemetryPhase = 'idle' | 'prefilling' | 'thinking' | 'decoding' | 'tool_calling';

export interface LiveTelemetrySnapshot {
  phase: TelemetryPhase;
  modelName?: string;
  decodeTps?: number;
  avgDecodeTps?: number;
  prefillTps?: number;
  promptTokens?: number;
  promptProcessed?: number;
  promptEvalTokens?: number;
  cachedTokens?: number;
  prefillTimeMs?: number;
  generatedTokens?: number;
  decodeTimeMs?: number;
  updatedAt: number;
}

interface DecodeSample { t: number; tokens: number; }

const SLIDING_WINDOW_MS = 2000;
const pos = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined);
const nonNeg = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
const round1 = (v: number | undefined): number | undefined => (v !== undefined && Number.isFinite(v) ? Math.round(v * 10) / 10 : undefined);

export class LiveTelemetryTracker {
  private snap: LiveTelemetrySnapshot = { phase: 'idle', updatedAt: Date.now() };
  private completedStepsGeneratedTokens = 0;
  private stepGeneratedTokens = 0;
  private decodeStartMs?: number;
  private firstDecodeTokens = 0;
  private decodeSamples: DecodeSample[] = [];
  private prefillAnchorMs?: number;
  private prefillAnchorProcessed = 0;

  public beginTurn(modelName?: string, nowMs?: number): void {
    this.snap = {
      phase: 'prefilling',
      modelName: modelName ?? this.snap.modelName,
      updatedAt: nowMs ?? Date.now(),
    };
    this.completedStepsGeneratedTokens = 0;
    this.stepGeneratedTokens = 0;
    this.decodeStartMs = undefined;
    this.firstDecodeTokens = 0;
    this.decodeSamples = [];
    this.prefillAnchorMs = nowMs;
    this.prefillAnchorProcessed = 0;
  }

  public beginStep(nowMs?: number): void {
    this.completedStepsGeneratedTokens += this.stepGeneratedTokens;
    this.stepGeneratedTokens = 0;
    this.decodeStartMs = undefined;
    this.firstDecodeTokens = 0;
    this.decodeSamples = [];
    this.snap.decodeTps = undefined;
    this.snap.phase = 'prefilling';
    this.snap.promptProcessed = undefined;
    this.prefillAnchorMs = nowMs;
    this.prefillAnchorProcessed = 0;
    this.snap.updatedAt = nowMs ?? Date.now();
  }

  public observePromptProgress(promptTokens?: number, promptProcessed?: number, nowMs?: number): void {
    const ts = nowMs ?? Date.now();
    this.snap.phase = 'prefilling';
    const total = nonNeg(promptTokens);
    const processed = nonNeg(promptProcessed);
    if (total !== undefined) this.snap.promptTokens = total;
    if (processed !== undefined) this.snap.promptProcessed = processed;
    if (
      this.prefillAnchorMs === undefined ||
      ts < this.prefillAnchorMs ||
      (nowMs !== undefined && Math.abs(ts - this.prefillAnchorMs) > 60_000)
    ) {
      this.prefillAnchorMs = ts;
      this.prefillAnchorProcessed = processed ?? 0;
    } else if (processed !== undefined) {
      const elapsedMs = ts - this.prefillAnchorMs;
      const delta = processed - this.prefillAnchorProcessed;
      if (elapsedMs > 0) {
        this.snap.prefillTimeMs = elapsedMs;
        if (delta > 0) this.snap.prefillTps = (delta * 1000) / elapsedMs;
      }
    }
    this.snap.updatedAt = ts;
  }

  public observeTimings(timings: any, usage?: any, nowMs?: number): void {
    const ts = nowMs ?? Date.now();
    const t = timings && typeof timings === 'object' ? timings : {};
    const u = usage && typeof usage === 'object' ? usage : {};
    const evalTok = pos(t.prompt_n) ?? pos(t.prompt_eval_tokens);
    const cachedTok = nonNeg(t.cache_n) ?? nonNeg(t.cache_tokens) ?? nonNeg(u.prompt_tokens_details?.cached_tokens);
    const promptTotal = pos(u.prompt_tokens) ?? (cachedTok !== undefined && evalTok !== undefined ? cachedTok + evalTok : (evalTok ?? cachedTok));
    if (evalTok !== undefined) this.snap.promptEvalTokens = evalTok;
    if (cachedTok !== undefined) this.snap.cachedTokens = cachedTok;
    if (promptTotal !== undefined) {
      this.snap.promptTokens = promptTotal;
      if (this.snap.promptProcessed === undefined) this.snap.promptProcessed = promptTotal;
    }
    const promptMs = pos(t.prompt_ms) ?? pos(t.prompt_time_ms);
    if (promptMs !== undefined) this.snap.prefillTimeMs = promptMs;
    const promptTps = pos(t.prompt_per_second) ?? pos(t.prompt_tps) ?? (evalTok !== undefined && promptMs !== undefined ? (evalTok * 1000) / promptMs : undefined);
    if (promptTps !== undefined) this.snap.prefillTps = promptTps;
    const predTok = pos(t.predicted_n) ?? pos(t.completion_tokens) ?? pos(u.completion_tokens);
    if (predTok !== undefined) this.stepGeneratedTokens = predTok;
    const predMs = pos(t.predicted_ms) ?? pos(t.completion_time_ms);
    if (predMs !== undefined) this.snap.decodeTimeMs = predMs;
    const engineDecodeTps = pos(t.predicted_per_second) ?? pos(t.completion_tps) ?? (predTok !== undefined && predMs !== undefined ? (predTok * 1000) / predMs : undefined);
    if (engineDecodeTps !== undefined) {
      this.snap.avgDecodeTps = engineDecodeTps;
      if (this.snap.decodeTps === undefined) this.snap.decodeTps = engineDecodeTps;
    }
    this.snap.updatedAt = ts;
  }

  public observeGeneratedDelta(approxTokenDelta: number, kind: 'reasoning' | 'answer' | 'tool', nowMs?: number): void {
    const ts = nowMs ?? Date.now();
    this.snap.phase = kind === 'reasoning' ? 'thinking' : kind === 'tool' ? 'tool_calling' : 'decoding';
    const delta = Number.isFinite(approxTokenDelta) && approxTokenDelta > 0 ? approxTokenDelta : 0;
    if (this.decodeStartMs === undefined || ts < this.decodeStartMs) {
      this.decodeStartMs = ts;
      this.firstDecodeTokens = delta;
      this.stepGeneratedTokens = delta;
      this.decodeSamples = [{ t: ts, tokens: delta }];
      this.snap.updatedAt = ts;
      return;
    }
    this.stepGeneratedTokens += delta;
    this.decodeSamples.push({ t: ts, tokens: delta });
    while (this.decodeSamples.length > 2 && ts - this.decodeSamples[1].t > SLIDING_WINDOW_MS) {
      this.decodeSamples.shift();
    }
    if (this.decodeSamples.length >= 2) {
      const windowMs = ts - this.decodeSamples[0].t;
      if (windowMs > 0) {
        const windowTokens = this.decodeSamples.slice(1).reduce((sum, s) => sum + s.tokens, 0);
        this.snap.decodeTps = (windowTokens * 1000) / windowMs;
      }
    }
    const totalMs = ts - this.decodeStartMs;
    if (totalMs > 0) {
      this.snap.decodeTimeMs = totalMs;
      const elapsedTokens = this.stepGeneratedTokens - this.firstDecodeTokens;
      if (elapsedTokens > 0) this.snap.avgDecodeTps = (elapsedTokens * 1000) / totalMs;
    }
    this.snap.updatedAt = ts;
  }

  public setPhase(phase: TelemetryPhase, nowMs?: number): void {
    this.snap.phase = phase;
    this.snap.updatedAt = nowMs ?? Date.now();
  }

  public finalizeTurn(usageOrTimings?: any, nowMs?: number): void {
    const ts = nowMs ?? Date.now();
    if (usageOrTimings && typeof usageOrTimings === 'object') {
      this.observeTimings(usageOrTimings.timings ?? usageOrTimings, usageOrTimings.usage ?? usageOrTimings, ts);
    }
    this.snap.phase = 'idle';
    this.snap.updatedAt = ts;
  }

  public getSnapshot(nowMs?: number): LiveTelemetrySnapshot {
    const totalGenerated = this.completedStepsGeneratedTokens + this.stepGeneratedTokens;
    return {
      ...this.snap,
      decodeTps: round1(this.snap.decodeTps),
      avgDecodeTps: round1(this.snap.avgDecodeTps),
      prefillTps: round1(this.snap.prefillTps),
      prefillTimeMs: this.snap.prefillTimeMs !== undefined ? Math.round(this.snap.prefillTimeMs) : undefined,
      generatedTokens: totalGenerated > 0 ? Math.round(totalGenerated) : undefined,
      decodeTimeMs: this.snap.decodeTimeMs !== undefined ? Math.round(this.snap.decodeTimeMs) : undefined,
      updatedAt: nowMs ?? this.snap.updatedAt,
    };
  }
}
