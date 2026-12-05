import * as http from 'http';
import * as https from 'https';
import { buildOpenAiPayload } from './modelMapper';
import { ThoughtAnswerStreamRouter } from './openAiStreamHelpers';

export interface CompactionProgressEvent {
  type: 'reasoning' | 'output';
  text: string;
}

export interface OpenAiCompactionEndpoint {
  isHttps: boolean;
  hostname: string;
  port: number;
  path: string;
  apiKey: string;
  targetModel: string;
}

export interface StreamCompactionResult {
  reasoning: string;
  output: string;
}

function emitRoutedChunk(
  router: ThoughtAnswerStreamRouter,
  text: string,
  state: StreamCompactionResult,
  onProgress?: (ev: CompactionProgressEvent) => void,
): void {
  const routed = router.push(text);
  if (routed.reasoning) {
    state.reasoning += routed.reasoning;
    onProgress?.({ type: 'reasoning', text: routed.reasoning });
  }
  if (routed.answer) {
    state.output += routed.answer;
    onProgress?.({ type: 'output', text: routed.answer });
  }
}

function flushRouter(
  router: ThoughtAnswerStreamRouter,
  state: StreamCompactionResult,
  onProgress?: (ev: CompactionProgressEvent) => void,
): void {
  const flushed = router.flush();
  if (flushed.reasoning) {
    state.reasoning += flushed.reasoning;
    onProgress?.({ type: 'reasoning', text: flushed.reasoning });
  }
  if (flushed.answer) {
    state.output += flushed.answer;
    onProgress?.({ type: 'output', text: flushed.answer });
  }
}

function processSseLine(
  line: string,
  router: ThoughtAnswerStreamRouter,
  state: StreamCompactionResult,
  onProgress?: (ev: CompactionProgressEvent) => void,
): boolean {
  const cleanLine = line.trim();
  if (!cleanLine.startsWith('data:')) {
    return false;
  }
  const payload = cleanLine.slice(5).trim();
  if (!payload || payload === '[DONE]') {
    return true;
  }
  try {
    const chunk = JSON.parse(payload);
    const delta = chunk?.choices?.[0]?.delta;
    const rawReasoning = delta?.reasoning_content || delta?.reasoning || delta?.thought;
    if (typeof rawReasoning === 'string' && rawReasoning) {
      state.reasoning += rawReasoning;
      onProgress?.({ type: 'reasoning', text: rawReasoning });
    }
    const contentPiece = delta?.content ?? chunk?.choices?.[0]?.message?.content ?? chunk?.choices?.[0]?.text;
    if (typeof contentPiece === 'string' && contentPiece) {
      emitRoutedChunk(router, contentPiece, state, onProgress);
    }
  } catch {
    // Skip malformed partial SSE JSON line
  }
  return true;
}

/**
 * Streams an OpenAI-compatible compaction request and routes reasoning vs.
 * compacted brief tokens incrementally via `ThoughtAnswerStreamRouter`.
 */
export async function streamOpenAiCompaction(params: {
  endpoint: OpenAiCompactionEndpoint;
  systemPrompt: string;
  userPrompt: string;
  maxTokens: number;
  onProgress?: (ev: CompactionProgressEvent) => void;
}): Promise<StreamCompactionResult> {
  const { endpoint, systemPrompt, userPrompt, maxTokens, onProgress } = params;
  const openAiMessages = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt },
  ];
  const payloadObj = {
    ...buildOpenAiPayload(endpoint.targetModel, openAiMessages, [], { includeUsage: true }),
    temperature: 0.2,
    max_tokens: maxTokens,
    stream: true,
  };
  const payload = JSON.stringify(payloadObj);
  const transport = endpoint.isHttps ? https : http;

  return new Promise<StreamCompactionResult>((resolve, reject) => {
    const req = transport.request(
      {
        hostname: endpoint.hostname,
        port: endpoint.port,
        path: endpoint.path,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${endpoint.apiKey}`,
          'Content-Length': Buffer.byteLength(payload),
        },
        timeout: 120000,
      },
      (res) => {
        const router = new ThoughtAnswerStreamRouter();
        const state: StreamCompactionResult = { reasoning: '', output: '' };
        let rawBody = '';
        let sseBuffer = '';
        let sawSseData = false;

        res.on('data', (chunk: Buffer | string) => {
          const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
          rawBody += text;
          sseBuffer += text;
          const lines = sseBuffer.split(/\r?\n/);
          sseBuffer = lines.pop() ?? '';
          for (const line of lines) {
            if (processSseLine(line, router, state, onProgress)) {
              sawSseData = true;
            }
          }
        });

        res.on('end', () => {
          if (res.statusCode && res.statusCode >= 400) {
            reject(new Error(`HTTP ${res.statusCode}: ${rawBody.slice(0, 300)}`));
            return;
          }
          if (sseBuffer.trim() && processSseLine(sseBuffer, router, state, onProgress)) {
            sawSseData = true;
          }
          if (!sawSseData && rawBody.trim()) {
            try {
              const json = JSON.parse(rawBody.trim());
              const msg = json?.choices?.[0]?.message;
              const rawReasoning = msg?.reasoning_content || msg?.reasoning;
              if (typeof rawReasoning === 'string' && rawReasoning) {
                state.reasoning += rawReasoning;
                onProgress?.({ type: 'reasoning', text: rawReasoning });
              }
              const choiceText = msg?.content ?? json?.choices?.[0]?.text ?? '';
              if (typeof choiceText === 'string' && choiceText) {
                emitRoutedChunk(router, choiceText, state, onProgress);
              }
            } catch {
              // Ignore non-JSON body
            }
          }
          flushRouter(router, state, onProgress);
          resolve(state);
        });
      },
    );

    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error('Compaction request timed out'));
    });
    req.write(payload);
    req.end();
  });
}

/**
 * Streams a Gemini compaction request via `generateContentStream` and emits
 * incremental reasoning vs. compacted output progress events.
 */
export async function streamGeminiCompaction(params: {
  ai: any;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  maxTokens: number;
  onProgress?: (ev: CompactionProgressEvent) => void;
}): Promise<StreamCompactionResult> {
  const { ai, model, systemPrompt, userPrompt, maxTokens, onProgress } = params;
  const router = new ThoughtAnswerStreamRouter();
  const state: StreamCompactionResult = { reasoning: '', output: '' };

  const stream = await ai.models.generateContentStream({
    model,
    config: { systemInstruction: systemPrompt, maxOutputTokens: maxTokens, temperature: 0.2 },
    contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
  });

  for await (const chunk of stream) {
    const parts = chunk?.candidates?.[0]?.content?.parts;
    if (!Array.isArray(parts)) {
      continue;
    }
    for (const part of parts) {
      if (typeof part?.text !== 'string' || !part.text) {
        continue;
      }
      if (part.thought) {
        state.reasoning += part.text;
        onProgress?.({ type: 'reasoning', text: part.text });
      } else {
        emitRoutedChunk(router, part.text, state, onProgress);
      }
    }
  }

  flushRouter(router, state, onProgress);
  return state;
}
