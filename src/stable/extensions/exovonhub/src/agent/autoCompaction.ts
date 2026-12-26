import { buildCompactionPrompts, stripMediaPayloadsForCompaction } from './ContextCompactionService';
import { extractThoughtAndCleanText } from './thoughtMarkup';

export const AUTO_COMPACTION_THRESHOLD = 0.85;

export interface ContextBudgetParams {
  model: string;
  engineCtxSize?: number;
  savedPrefCtxSize?: number;
  localConfigCtxSize?: number;
  daemonModelMaxCtx?: number;
}

export interface AutoCompactParams {
  messages: any[];
  systemInstruction?: string;
  toolDeclarations?: any[];
  maxContextTokens: number;
  reportedPromptTokens?: number;
  reportedTokensBaseMessagesCount?: number;
  summarizeWithLlm?: (systemPrompt: string, userPrompt: string) => Promise<string>;
}

export interface AutoCompactResult {
  compacted: boolean;
  messages: any[];
  beforeTokens: number;
  afterTokens: number;
  savedTokens: number;
  summaryText: string;
  usedLlm: boolean;
}

/** Resolve the authoritative context ceiling for the active model without inflating small loaded n_ctx values. */
export function resolveEffectiveMaxContextTokens(params: ContextBudgetParams): number {
  const { model, engineCtxSize, savedPrefCtxSize, localConfigCtxSize, daemonModelMaxCtx } = params;
  const lower = (model || '').toLowerCase();
  const isLocal = lower === 'local-custom-model' || lower.startsWith('local:');

  if (isLocal) {
    if (typeof engineCtxSize === 'number' && engineCtxSize > 0) {
      return engineCtxSize;
    }
    if (typeof savedPrefCtxSize === 'number' && savedPrefCtxSize > 0) {
      return savedPrefCtxSize;
    }
    if (typeof daemonModelMaxCtx === 'number' && daemonModelMaxCtx > 0) {
      return typeof localConfigCtxSize === 'number' && localConfigCtxSize > 0
        ? Math.min(daemonModelMaxCtx, localConfigCtxSize)
        : daemonModelMaxCtx;
    }
    if (typeof localConfigCtxSize === 'number' && localConfigCtxSize > 0) {
      return localConfigCtxSize;
    }
    return 32768;
  }

  if (lower.includes('gemini-1.5-pro')) return 2000000;
  if (lower.includes('gemini')) return 1000000;
  if (lower.includes('claude')) return 200000;
  if (lower.includes('gpt-4.1')) return 1000000;
  if (lower.includes('gpt-5')) return 400000;
  if (lower.includes('gpt-4') || lower.includes('o3') || lower.includes('o4')) return 128000;
  if (lower.includes('deepseek')) return 128000;
  if (lower.includes('qwen')) return 131072;
  if (lower.includes('glm')) return 128000;
  if (lower.includes('gemma')) return 128000;
  return 128000;
}

function estimateCanonicalPartWeight(part: any): { chars: number; images: number } {
  if (!part || typeof part !== 'object') {
    return { chars: 0, images: 0 };
  }
  let chars = 0;
  let images = 0;
  if (typeof part.text === 'string') {
    chars += part.text.length;
  }
  if (part.functionCall) {
    chars += String(part.functionCall.name || '').length + JSON.stringify(part.functionCall.args || {}).length + 24;
  }
  if (part.functionResponse) {
    chars += String(part.functionResponse.name || '').length + JSON.stringify(part.functionResponse.response || {}).length + 24;
  }
  if (part.inlineData?.data) {
    // Images occupy fixed vision patch tokens rather than raw base64 byte length.
    images += 1;
  }
  return { chars, images };
}

/** Estimate total active context tokens across system prompt, tool declarations, and canonical messages. */
export function estimateCanonicalContextTokens(
  messages: any[],
  systemInstruction?: string,
  toolDeclarations?: any[],
): number {
  let chars = typeof systemInstruction === 'string' ? systemInstruction.length : 0;
  if (Array.isArray(toolDeclarations) && toolDeclarations.length > 0) {
    chars += JSON.stringify(toolDeclarations).length;
  }
  let images = 0;
  for (const msg of messages || []) {
    if (!Array.isArray(msg?.parts)) continue;
    for (const part of msg.parts) {
      const w = estimateCanonicalPartWeight(part);
      chars += w.chars;
      images += w.images;
    }
  }
  return Math.ceil(chars / 3.6) + images * 512;
}

/** Estimate OpenAI-formatted messages + tools token usage accurately (ignoring huge data URIs as text). */
export function estimateOpenAiContextTokens(messages: any[], toolsChars: number): number {
  let chars = toolsChars;
  let images = 0;
  for (const msg of messages || []) {
    if (typeof msg?.content === 'string') {
      chars += msg.content.length;
    } else if (Array.isArray(msg?.content)) {
      for (const block of msg.content) {
        if (block?.type === 'image_url') {
          images += 1;
        } else {
          chars += JSON.stringify(block).length;
        }
      }
    }
    if (msg?.tool_calls) {
      chars += JSON.stringify(msg.tool_calls).length;
    }
  }
  return Math.ceil(chars / 3.6) + images * 512;
}

export function computeProjectedContextTokens(params: {
  messages: any[];
  systemInstruction?: string;
  toolDeclarations?: any[];
  reportedPromptTokens?: number;
  reportedTokensBaseMessagesCount?: number;
}): number {
  const estimated = estimateCanonicalContextTokens(
    params.messages,
    params.systemInstruction,
    params.toolDeclarations,
  );
  if (
    typeof params.reportedPromptTokens === 'number' &&
    params.reportedPromptTokens > 0 &&
    typeof params.reportedTokensBaseMessagesCount === 'number' &&
    params.reportedTokensBaseMessagesCount >= 0 &&
    params.reportedTokensBaseMessagesCount <= params.messages.length
  ) {
    const deltaMessages = params.messages.slice(params.reportedTokensBaseMessagesCount);
    const deltaTokens = estimateCanonicalContextTokens(deltaMessages);
    return Math.max(estimated, params.reportedPromptTokens + deltaTokens);
  }
  return estimated;
}

export function shouldTriggerAutoCompaction(
  currentTokens: number,
  maxContextTokens: number,
  threshold: number = AUTO_COMPACTION_THRESHOLD,
): boolean {
  if (!Number.isFinite(maxContextTokens) || maxContextTokens <= 0) return false;
  return currentTokens >= Math.floor(maxContextTokens * threshold);
}

/** Choose a safe split index preserving recent turns without stranding tool call/response pairs. */
export function selectCompactionSplitIndex(messages: any[], maxContextTokens: number): number {
  if (!Array.isArray(messages) || messages.length <= 2) return 0;
  const maxTailTokens = Math.max(600, Math.floor(maxContextTokens * 0.32));
  const minKeep = Math.min(4, Math.max(2, messages.length - 1));
  let split = Math.max(1, messages.length - minKeep);
  let tailTokens = estimateCanonicalContextTokens(messages.slice(split));

  // Trim kept tail further if even those recent turns consume excessive context.
  while (split < messages.length - 2 && tailTokens > maxTailTokens) {
    split++;
    tailTokens = estimateCanonicalContextTokens(messages.slice(split));
  }

  // Never begin the kept tail with a tool response orphaned from its model call.
  while (split > 0 && isToolResponseMessage(messages[split])) {
    split--;
  }
  if (split === 0 && messages.length > 2) {
    // Move forward past the response only if an older pair wasn't already merged.
    let candidate = Math.max(1, messages.length - 2);
    while (candidate < messages.length - 1 && isToolResponseMessage(messages[candidate])) {
      candidate++;
    }
    split = candidate < messages.length - 1 ? candidate : 0;
  }
  return split;
}

function isToolResponseMessage(msg: any): boolean {
  return Boolean(
    msg &&
      msg.role === 'user' &&
      Array.isArray(msg.parts) &&
      msg.parts.some((p: any) => Boolean(p?.functionResponse)),
  );
}

function stripThoughtBlocks(text: string): string {
  return extractThoughtAndCleanText(text).cleanText;
}

export function serializeCanonicalMessagesForSummary(messages: any[], maxChars: number): string {
  const blocks: string[] = [];
  const perToolLimit = Math.max(600, Math.min(4000, Math.floor(maxChars / Math.max(4, messages.length))));
  const perTextLimit = Math.max(4000, Math.min(16000, Math.floor(maxChars * 0.35)));

  for (const msg of messages) {
    const role = msg?.role === 'model' ? 'ASSISTANT' : 'USER';
    const parts = Array.isArray(msg?.parts) ? msg.parts : [];
    const segments: string[] = [];

    for (const part of parts) {
      if (part?.thought) {
        continue;
      }
      if (typeof part?.text === 'string' && part.text.trim()) {
        const clean = stripMediaPayloadsForCompaction(
          role === 'ASSISTANT' ? stripThoughtBlocks(part.text) : part.text,
        );
        if (clean) {
          segments.push(
            clean.length > perTextLimit
              ? `${clean.slice(0, Math.floor(perTextLimit * 0.7))}\n...[trimmed]...\n${clean.slice(-Math.floor(perTextLimit * 0.25))}`
              : clean,
          );
        }
      }
      if (part?.functionCall) {
        const argsStr = JSON.stringify(part.functionCall.args || {});
        const clippedArgs = argsStr.length > 260 ? `${argsStr.slice(0, 260)}...` : argsStr;
        segments.push(`[Tool Call: ${part.functionCall.name}(${clippedArgs})]`);
      }
      if (part?.functionResponse) {
        const resRaw = JSON.stringify(part.functionResponse.response?.result ?? part.functionResponse.response ?? '');
        const cleanRes = stripMediaPayloadsForCompaction(resRaw);
        const clippedRes = cleanRes.length > perToolLimit
          ? `${cleanRes.slice(0, Math.floor(perToolLimit * 0.7))}\n...[output omitted]...\n${cleanRes.slice(-Math.floor(perToolLimit * 0.25))}`
          : cleanRes;
        segments.push(`[Tool Result (${part.functionResponse.name}): ${clippedRes}]`);
      }
      if (part?.inlineData) {
        segments.push('[Attached image/media omitted]');
      }
    }
    if (segments.length > 0) {
      blocks.push(`${role}:\n${segments.join('\n')}`);
    }
  }

  const full = blocks.join('\n\n---\n\n').trim();
  if (full.length <= maxChars) return full;
  const head = full.slice(0, Math.floor(maxChars * 0.35));
  const tail = full.slice(-Math.floor(maxChars * 0.6));
  return `${head}\n\n...[middle history omitted to fit compaction budget]...\n\n${tail}`;
}

/** Deterministic structured fallback digest if the LLM compaction call fails or returns empty. */
export function buildDeterministicWorkingMemoryDigest(olderMessages: any[]): string {
  const userGoals: string[] = [];
  const touchedPaths = new Set<string>();
  const toolSummaries: string[] = [];
  const modelNotes: string[] = [];

  for (const msg of olderMessages) {
    const parts = Array.isArray(msg?.parts) ? msg.parts : [];
    for (const part of parts) {
      if (msg?.role === 'user' && typeof part?.text === 'string' && part.text.trim()) {
        const text = stripMediaPayloadsForCompaction(part.text).trim();
        if (text.includes('<|COMPACTED_WORKING_MEMORY|>')) {
          modelNotes.push(text.replace(/<\/?\|COMPACTED_WORKING_MEMORY\|?>/g, '').trim());
        } else if (userGoals.length < 3) {
          userGoals.push(text.length > 350 ? `${text.slice(0, 350)}...` : text);
        }
      }
      if (part?.functionCall) {
        const args = part.functionCall.args || {};
        for (const key of ['relativePath', 'path', 'file', 'target_file', 'TargetFile', 'DirectoryPath', 'SearchPath']) {
          if (typeof args[key] === 'string' && args[key].trim()) touchedPaths.add(args[key].trim());
        }
        const summaryArg = args.command || args.relativePath || args.path || args.query || '';
        toolSummaries.push(`${part.functionCall.name}(${String(summaryArg).slice(0, 80)})`);
      }
      if (msg?.role === 'model' && typeof part?.text === 'string') {
        const clean = stripThoughtBlocks(part.text);
        if (clean && !clean.startsWith('Understood. Working memory')) {
          modelNotes.push(clean.length > 300 ? `${clean.slice(0, 300)}...` : clean);
        }
      }
    }
  }

  const sections: string[] = [];
  if (userGoals.length > 0) sections.push(`### User Goals\n${userGoals.map((g) => `- ${g}`).join('\n')}`);
  if (touchedPaths.size > 0) sections.push(`### Files & Paths\n${Array.from(touchedPaths).slice(0, 24).map((p) => `- \`${p}\``).join('\n')}`);
  if (toolSummaries.length > 0) sections.push(`### Actions Executed\n${toolSummaries.slice(-14).map((t) => `- ${t}`).join('\n')}`);
  if (modelNotes.length > 0) sections.push(`### Prior Findings & State\n${modelNotes.slice(-4).join('\n')}`);
  return sections.join('\n\n') || 'Earlier context compacted cleanly.';
}

function mergeAlternatingMessages(messages: any[]): any[] {
  const merged: any[] = [];
  for (const msg of messages) {
    if (!msg || !Array.isArray(msg.parts) || msg.parts.length === 0) continue;
    const prev = merged[merged.length - 1];
    if (prev && prev.role === msg.role) {
      prev.parts.push(...msg.parts);
    } else {
      merged.push({ role: msg.role, parts: [...msg.parts] });
    }
  }
  return merged;
}

/** Intelligently compact earlier messages when active context hits >= 85% while keeping recent turns intact. */
export async function compactAgentMessagesIntelligently(
  params: AutoCompactParams,
): Promise<AutoCompactResult> {
  const beforeTokens =
    typeof params.reportedPromptTokens === 'number' && params.reportedPromptTokens > 0
      ? Math.max(
          params.reportedPromptTokens,
          estimateCanonicalContextTokens(params.messages, params.systemInstruction, params.toolDeclarations),
        )
      : estimateCanonicalContextTokens(params.messages, params.systemInstruction, params.toolDeclarations);

  const splitIndex = selectCompactionSplitIndex(params.messages, params.maxContextTokens);
  if (splitIndex <= 0) {
    return {
      compacted: false,
      messages: params.messages,
      beforeTokens,
      afterTokens: beforeTokens,
      savedTokens: 0,
      summaryText: '',
      usedLlm: false,
    };
  }

  const olderMessages = params.messages.slice(0, splitIndex);
  const preservedRecent = params.messages.slice(splitIndex).map((m) => ({
    ...m,
    parts: Array.isArray(m.parts) ? m.parts.map((p: any) => ({ ...p })) : [],
  }));

  const maxTranscriptChars = Math.max(12000, Math.min(240000, Math.floor(params.maxContextTokens * 0.60 * 3.5)));
  const transcript = serializeCanonicalMessagesForSummary(olderMessages, maxTranscriptChars);
  let summaryText = '';
  let usedLlm = false;

  if (params.summarizeWithLlm && transcript.trim()) {
    try {
      const { systemPrompt, userPrompt } = buildCompactionPrompts(transcript);
      const raw = (await params.summarizeWithLlm(systemPrompt, userPrompt)) || '';
      const cleaned = stripThoughtBlocks(raw).trim();
      if (cleaned.length >= 24) {
        summaryText = cleaned;
        usedLlm = true;
      }
    } catch {
      usedLlm = false;
    }
  }

  if (!summaryText) {
    summaryText = buildDeterministicWorkingMemoryDigest(olderMessages);
  }

  const usagePct = Math.round((beforeTokens / Math.max(1, params.maxContextTokens)) * 100);
  const memoryBanner = `<|COMPACTED_WORKING_MEMORY|>\nEarlier turns were auto-compacted at ${usagePct}% context usage (${beforeTokens.toLocaleString()}/${params.maxContextTokens.toLocaleString()} tokens). Continue cleanly using these retained facts:\n\n${summaryText}\n</|COMPACTED_WORKING_MEMORY|>`;

  const rebuilt =
    preservedRecent[0]?.role === 'model'
      ? [{ role: 'user', parts: [{ text: memoryBanner }] }, ...preservedRecent]
      : [
          { role: 'user', parts: [{ text: memoryBanner }] },
          { role: 'model', parts: [{ text: 'Understood. Working memory from earlier turns is loaded; continuing cleanly.' }] },
          ...preservedRecent,
        ];

  let nextMessages = mergeAlternatingMessages(rebuilt);
  let afterTokens = estimateCanonicalContextTokens(nextMessages, params.systemInstruction, params.toolDeclarations);

  // If the preserved tail still contains a massive older tool response > 85%, keep head+tail of intermediate tool outputs only.
  if (shouldTriggerAutoCompaction(afterTokens, params.maxContextTokens, AUTO_COMPACTION_THRESHOLD)) {
    const perResponseBudgetChars = Math.max(1200, Math.floor(params.maxContextTokens * 0.25 * 3.5));
    for (let i = 1; i < nextMessages.length - 1; i++) {
      const parts = nextMessages[i]?.parts;
      if (!Array.isArray(parts)) continue;
      for (const part of parts) {
        const res = part?.functionResponse?.response?.result;
        if (typeof res === 'string' && res.length > perResponseBudgetChars) {
          const head = res.slice(0, Math.floor(perResponseBudgetChars * 0.65));
          const tail = res.slice(-Math.floor(perResponseBudgetChars * 0.25));
          part.functionResponse.response = {
            ...part.functionResponse.response,
            result: `${head}\n... [Trimmed ${res.length - perResponseBudgetChars} chars to stay within 85% context budget] ...\n${tail}`,
          };
        }
      }
    }
    afterTokens = estimateCanonicalContextTokens(nextMessages, params.systemInstruction, params.toolDeclarations);
  }

  return {
    compacted: afterTokens < beforeTokens,
    messages: nextMessages,
    beforeTokens,
    afterTokens,
    savedTokens: Math.max(0, beforeTokens - afterTokens),
    summaryText,
    usedLlm,
  };
}
