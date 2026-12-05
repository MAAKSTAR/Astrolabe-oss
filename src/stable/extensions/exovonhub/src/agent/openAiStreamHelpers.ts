export interface AccumulatedFunctionCall {
  id?: string;
  name: string;
  args: Record<string, any>;
}

export interface PendingToolCall {
  index: number;
  id?: string;
  name: string;
  arguments: string;
}

/**
 * Accumulates OpenAI-compatible streaming tool_call deltas keyed by `tc.index ?? 0`
 * so parallel tool calls across llama.cpp, vLLM, SGLang, and Ollama never clobber
 * each other's arguments.
 */
export class ToolCallAccumulator {
  private readonly calls = new Map<number, PendingToolCall>();

  public hasPending(): boolean {
    return this.calls.size > 0;
  }

  public getSnapshots(): PendingToolCall[] {
    return [...this.calls.values()].map((entry) => ({ ...entry }));
  }

  /**
   * Incorporates a batch of `delta.tool_calls` fragments and returns any completed
   * tool calls that were displaced when a runtime reused the same index.
   */
  public pushDeltas(deltas: any[]): AccumulatedFunctionCall[] {
    const displaced: AccumulatedFunctionCall[] = [];
    for (const tc of deltas) {
      const idx = typeof tc?.index === 'number' ? tc.index : 0;
      const incomingName = typeof tc?.function?.name === 'string' ? tc.function.name : '';
      const incomingArgs = typeof tc?.function?.arguments === 'string' ? tc.function.arguments : '';
      const incomingId = typeof tc?.id === 'string' && tc.id.length > 0 ? tc.id : undefined;

      const existing = this.calls.get(idx);
      if (existing) {
        const isNewToolOnSameIndex =
          (incomingName && existing.name && incomingName !== existing.name) ||
          (incomingId && existing.id && incomingId !== existing.id);

        if (isNewToolOnSameIndex) {
          const completed = this.finalizeCall(existing);
          if (completed) {
            displaced.push(completed);
          }
          this.calls.set(idx, {
            index: idx,
            id: incomingId,
            name: incomingName,
            arguments: incomingArgs,
          });
        } else {
          if (incomingId && !existing.id) {
            existing.id = incomingId;
          }
          if (incomingName && !existing.name) {
            existing.name = incomingName;
          }
          if (incomingArgs) {
            existing.arguments += incomingArgs;
          }
        }
      } else {
        this.calls.set(idx, {
          index: idx,
          id: incomingId,
          name: incomingName,
          arguments: incomingArgs,
        });
      }
    }
    return displaced;
  }

  /** Flushes all pending tool calls in index order and clears internal state. */
  public flushAll(): AccumulatedFunctionCall[] {
    if (this.calls.size === 0) {
      return [];
    }
    const ordered = [...this.calls.values()].sort((a, b) => a.index - b.index);
    this.calls.clear();
    const out: AccumulatedFunctionCall[] = [];
    for (const entry of ordered) {
      const finalized = this.finalizeCall(entry);
      if (finalized) {
        out.push(finalized);
      }
    }
    return out;
  }

  private finalizeCall(entry: PendingToolCall): AccumulatedFunctionCall | null {
    if (!entry.name) {
      return null;
    }
    let parsedArgs: Record<string, any> = {};
    if (entry.arguments.trim()) {
      try {
        parsedArgs = JSON.parse(entry.arguments);
      } catch {
        parsedArgs = {};
      }
    }
    return {
      ...(entry.id ? { id: entry.id } : {}),
      name: entry.name,
      args: parsedArgs,
    };
  }
}

const OPEN_THINK_TAG = '<think>';
const CLOSE_THINK_TAG = '</think>';

/**
 * Incrementally normalizes `<think>...</think>` blocks inside `delta.content`
 * into `<thought>...</thought>`, safely buffering partial tag prefixes across
 * arbitrary SSE chunk boundaries.
 */
export class ThinkTagStreamNormalizer {
  private pending = '';

  public push(chunk: string): string {
    if (!chunk) {
      return '';
    }
    let text = (this.pending + chunk)
      .replace(/<think>/gi, '<thought>')
      .replace(/<\/think>/gi, '</thought>');
    this.pending = '';

    const lastLt = text.lastIndexOf('<');
    if (lastLt !== -1 && text.length - lastLt < CLOSE_THINK_TAG.length) {
      const tailLower = text.slice(lastLt).toLowerCase();
      if (OPEN_THINK_TAG.startsWith(tailLower) || CLOSE_THINK_TAG.startsWith(tailLower)) {
        this.pending = text.slice(lastLt);
        text = text.slice(0, lastLt);
      }
    }
    return text;
  }

  public flush(): string {
    if (!this.pending) {
      return '';
    }
    const out = this.pending
      .replace(/<think>/gi, '<thought>')
      .replace(/<\/think>/gi, '</thought>');
    this.pending = '';
    return out;
  }
}

/**
 * Computes fallback tokens-per-second when a non-llama.cpp runtime omits `data.timings`.
 */
export function computeFallbackCompletionTps(params: {
  generationStartMs: number | undefined;
  nowMs?: number;
  completionTokens?: number;
  streamedChunkCount?: number;
}): number | undefined {
  if (!params.generationStartMs) {
    return undefined;
  }
  const tokenCount =
    typeof params.completionTokens === 'number' && params.completionTokens > 0
      ? params.completionTokens
      : typeof params.streamedChunkCount === 'number' && params.streamedChunkCount > 0
        ? params.streamedChunkCount
        : 0;
  if (tokenCount <= 0) {
    return undefined;
  }
  const now = params.nowMs ?? Date.now();
  const elapsedSec = Math.max(0.05, (now - params.generationStartMs) / 1000);
  return Math.round((tokenCount / elapsedSec) * 10) / 10;
}

const OPEN_THINKING_RE =
  /^(?:<\|?(?:thought|think|reasoning|reason|thinking)(?:\s*\|?>|[ \t]+|\r?\n)|<\|?(?:start_of_thought|begin_of_thought|start_thinking)\|?>|<\|?channel\|?>(?:thought|analysis|thinking)(?:\|?>|[ \t]*\r?\n?)?|<channel\|thought>[ \t]*\r?\n?)/i;
const CLOSE_THINKING_RE =
  /^(?:<\/(?:thought|think|reasoning|reason|thinking|channel)\s*\|?>|<\|?\/(?:thought|think|reasoning|reason|thinking|channel)\|?>|<\|?(?:end_of_thought|end_thinking|end)\|?>|<\|?channel\|?>|<channel\|>|<\|?channel>(?:final|model)(?:<\|message\|>)?)/i;
const TOOL_INVOCATION_RE = /^(?:<call:|<\|call|<function_call|<tool_call|<tool_name)/i;

const STREAM_ROUTER_TAG_PREFIXES = [
  '<thought>',
  '<thought ',
  '<thought\n',
  '</thought>',
  '<think>',
  '<think ',
  '<think\n',
  '</think>',
  '<thinking>',
  '</thinking>',
  '<reasoning>',
  '</reasoning>',
  '<reason>',
  '</reason>',
  '<|thought|>',
  '<|thought>',
  '<|thought ',
  '<|think|>',
  '<|think>',
  '<|end_of_thought|>',
  '<|start_of_thought|>',
  '<|begin_of_thought|>',
  '<end_of_thought>',
  '<start_of_thought>',
  '<|end_thinking|>',
  '<|start_thinking|>',
  '<|channel>thought',
  '<|channel>analysis',
  '<|channel>thinking',
  '<|channel>final',
  '<|channel>model',
  '<channel|thought>',
  '<channel|>',
  '</channel>',
  '<|channel|>',
  '<|end|>',
  '<call:',
  '<|call',
  '<function_call',
  '<tool_call',
  '<tool_name',
];
const MAX_ROUTER_TAG_LEN = 24;

export interface RoutedStreamText {
  reasoning: string;
  answer: string;
}

/**
 * Incrementally routes streamed model text into `{ reasoning, answer }` so
 * tokens outside thinking tags stream immediately to the answer bubble while
 * raw XML tool-call markup and leading post-thought whitespace are suppressed.
 */
export class ThoughtAnswerStreamRouter {
  private pending = '';
  private inThinking = false;
  private suppressingToolMarkup = false;
  private hasEmittedAnswer = false;

  public push(textChunk: string): RoutedStreamText {
    if (!textChunk) {
      return { reasoning: '', answer: '' };
    }
    const text = this.pending + textChunk;
    this.pending = '';

    let reasoning = '';
    let answer = '';
    let i = 0;

    while (i < text.length) {
      const ltIdx = text.indexOf('<', i);
      if (ltIdx === -1) {
        const plain = text.slice(i);
        if (this.inThinking) {
          reasoning += plain;
        } else if (!this.suppressingToolMarkup) {
          answer += plain;
        }
        break;
      }

      if (ltIdx > i) {
        const plain = text.slice(i, ltIdx);
        if (this.inThinking) {
          reasoning += plain;
        } else if (!this.suppressingToolMarkup) {
          answer += plain;
        }
        i = ltIdx;
      }

      const rest = text.slice(i);
      if (this.inThinking) {
        const closeMatch = rest.match(CLOSE_THINKING_RE);
        if (closeMatch) {
          this.inThinking = false;
          i += closeMatch[0].length;
          continue;
        }
        const toolMatch = rest.match(TOOL_INVOCATION_RE);
        if (toolMatch) {
          this.inThinking = false;
          this.suppressingToolMarkup = true;
          i += toolMatch[0].length;
          continue;
        }
        if (rest.length < MAX_ROUTER_TAG_LEN && this.isTagPrefix(rest)) {
          this.pending = rest;
          break;
        }
        reasoning += '<';
        i += 1;
      } else {
        const openMatch = rest.match(OPEN_THINKING_RE);
        if (openMatch) {
          this.inThinking = true;
          i += openMatch[0].length;
          continue;
        }
        const strayCloseMatch = rest.match(CLOSE_THINKING_RE);
        if (strayCloseMatch) {
          i += strayCloseMatch[0].length;
          continue;
        }
        const toolMatch = rest.match(TOOL_INVOCATION_RE);
        if (toolMatch) {
          this.suppressingToolMarkup = true;
          i += toolMatch[0].length;
          continue;
        }
        if (rest.length < MAX_ROUTER_TAG_LEN && this.isTagPrefix(rest)) {
          this.pending = rest;
          break;
        }
        if (!this.suppressingToolMarkup) {
          answer += '<';
        }
        i += 1;
      }
    }

    return {
      reasoning,
      answer: this.filterLeadingAnswerWhitespace(answer),
    };
  }

  public flush(): RoutedStreamText {
    if (!this.pending) {
      return { reasoning: '', answer: '' };
    }
    const tail = this.pending;
    this.pending = '';
    if (this.inThinking) {
      if (tail.length >= 3 && this.isTagPrefix(tail)) {
        return { reasoning: '', answer: '' };
      }
      return { reasoning: tail, answer: '' };
    }
    if (this.suppressingToolMarkup || (tail.length >= 3 && this.isTagPrefix(tail))) {
      return { reasoning: '', answer: '' };
    }
    return {
      reasoning: '',
      answer: this.filterLeadingAnswerWhitespace(tail),
    };
  }

  private isTagPrefix(fragment: string): boolean {
    const lower = fragment.toLowerCase();
    return STREAM_ROUTER_TAG_PREFIXES.some((tag) => tag.startsWith(lower));
  }

  private filterLeadingAnswerWhitespace(chunk: string): string {
    if (!chunk || this.hasEmittedAnswer) {
      return chunk;
    }
    const trimmed = chunk.replace(/^\s+/, '');
    if (!trimmed) {
      return '';
    }
    this.hasEmittedAnswer = true;
    return trimmed;
  }
}

export interface ExtractedTimingMetrics {
  prompt_tokens?: number;
  prompt_eval_tokens?: number;
  cache_tokens?: number;
  completion_tokens?: number;
  completion_tps?: number;
  prompt_tps?: number;
  prompt_time_ms?: number;
  completion_time_ms?: number;
}

const positiveFinite = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined;

/**
 * Extracts positive finite token counts, speeds, and latencies from llama.cpp /
 * exovon-daemon `data.timings` payloads without letting suffix-only `prompt_n`
 * drop KV-cached `cache_n` prefix counts.
 */
export function extractTimingMetrics(timings: any): ExtractedTimingMetrics {
  if (!timings || typeof timings !== 'object') {
    return {};
  }

  const out: ExtractedTimingMetrics = {};
  const promptEvalTokens = positiveFinite(timings.prompt_n);
  const cacheTokens = positiveFinite(timings.cache_n);
  const activePrompt =
    cacheTokens !== undefined && promptEvalTokens !== undefined
      ? cacheTokens + promptEvalTokens
      : (cacheTokens ?? promptEvalTokens);
  const completionTokens = positiveFinite(timings.predicted_n);
  const completionTps = positiveFinite(timings.predicted_per_second);
  const promptTps = positiveFinite(timings.prompt_per_second);
  const promptTimeMs = positiveFinite(timings.prompt_ms);
  const completionTimeMs = positiveFinite(timings.predicted_ms);

  if (activePrompt !== undefined) out.prompt_tokens = activePrompt;
  if (promptEvalTokens !== undefined) out.prompt_eval_tokens = promptEvalTokens;
  if (cacheTokens !== undefined) out.cache_tokens = cacheTokens;
  if (completionTokens !== undefined) out.completion_tokens = completionTokens;
  if (completionTps !== undefined) out.completion_tps = completionTps;
  if (promptTps !== undefined) out.prompt_tps = promptTps;
  if (promptTimeMs !== undefined) out.prompt_time_ms = promptTimeMs;
  if (completionTimeMs !== undefined) out.completion_time_ms = completionTimeMs;
  return out;
}

/**
 * Merges OpenAI `data.usage` with `data.timings`, ensuring explicit `usage`
 * token counts always win over partial KV-cached `timings.prompt_n` deltas.
 */
export function mergeUsageAndTimings(usage: any, timings: any): Record<string, any> | undefined {
  const hasUsage = Boolean(usage && typeof usage === 'object');
  const t = extractTimingMetrics(timings);
  const hasTimings = Object.keys(t).length > 0;
  if (!hasUsage && !hasTimings) {
    return undefined;
  }

  const base = hasUsage ? { ...usage } : {};
  const promptTokens = positiveFinite(base.prompt_tokens) ?? t.prompt_tokens;
  const completionTokens = positiveFinite(base.completion_tokens) ?? t.completion_tokens;
  const totalTokens =
    positiveFinite(base.total_tokens) ??
    (promptTokens !== undefined || completionTokens !== undefined
      ? (promptTokens ?? 0) + (completionTokens ?? 0)
      : undefined);

  const merged: Record<string, any> = {
    ...base,
    ...t,
  };
  if (promptTokens !== undefined) merged.prompt_tokens = promptTokens;
  if (completionTokens !== undefined) merged.completion_tokens = completionTokens;
  if (totalTokens !== undefined) merged.total_tokens = totalTokens;
  return merged;
}
