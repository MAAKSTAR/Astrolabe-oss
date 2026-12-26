import * as vscode from 'vscode';
import { classifyDiffusionModel } from './DiffusionChatService';
import { stripMediaPayloadsOnly } from './ProjectMemoryService';
import { ThoughtAnswerStreamRouter } from './openAiStreamHelpers';
import {
  CompactionProgressEvent,
  streamGeminiCompaction,
  streamOpenAiCompaction,
  StreamCompactionResult,
} from './contextCompactionStream';

const MAX_COMPACTION_INPUT_CHARS = 160000;
const MAX_SINGLE_TURN_CHARS = 16000;

export interface CompactableMessage {
  id?: string;
  sender?: string;
  role?: string;
  text?: string;
  contextFiles?: string[];
  contextMarkerType?: 'compacted' | 'cleared';
  timeline?: Array<{
    type?: string;
    toolName?: string;
    title?: string;
    status?: string;
    content?: string;
    output?: string;
  }>;
}

export interface CompactContextParams {
  model: string;
  messages: CompactableMessage[];
  context?: vscode.ExtensionContext;
  maxContextTokens?: number;
  reportedContextTokens?: number;
  onProgress?: (ev: CompactionProgressEvent) => void;
  customLlmCall?: (systemPrompt: string, userPrompt: string) => Promise<string>;
}

export interface CompactContextResult {
  success: boolean;
  compactedSummary: string;
  reasoningSummary?: string;
  beforeTokens: number;
  afterTokens: number;
  anchorMessageId?: string;
  modelUsed: string;
  error?: string;
}

/** Rough BPE token estimate calibrated to local/OpenAI tokenizers. */
export function estimateTokenCount(text: string): number {
  if (!text) {
    return 0;
  }
  return Math.max(1, Math.round(text.length / 3.8));
}

/** Strip raw base64 images/videos while preserving file paths and technical context without hard-chopping at 4k chars. */
export function stripMediaPayloadsForCompaction(raw: string): string {
  return stripMediaPayloadsOnly(raw || '');
}

/** Remove internal chain-of-thought tags so only the clean compacted memory remains. */
export function cleanCompactedOutput(raw: string): string {
  if (!raw) {
    return '';
  }
  return raw
    .replace(/<\|?thought[^>]*>[\s\S]*?<\/thought>/gi, '')
    .replace(/<\|?think[^>]*>[\s\S]*?<\/think>/gi, '')
    .replace(/<\|?channel[^>]*>[\s\S]*?<\/channel>/gi, '')
    .replace(/<reasoning[^>]*>[\s\S]*?<\/reasoning>/gi, '')
    .trim();
}

/** Build a dense transcript from only the active un-cleared context slice. */
export function formatMessagesForCompaction(
  messages: CompactableMessage[],
  maxChars: number = MAX_COMPACTION_INPUT_CHARS,
): { transcript: string; beforeTokens: number; anchorMessageId?: string } {
  if (!Array.isArray(messages) || messages.length === 0) {
    return { transcript: '', beforeTokens: 0 };
  }

  let startIdx = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.contextMarkerType === 'cleared' || messages[i]?.contextMarkerType === 'compacted') {
      startIdx = i;
      break;
    }
  }

  const activeSlice = messages.slice(startIdx).filter((m) => m?.contextMarkerType !== 'cleared');
  const lastMsg = messages[messages.length - 1];
  const anchorMessageId = lastMsg?.id;

  const lines: string[] = [];
  for (const msg of activeSlice) {
    if (msg?.timeline?.some((ev) => ev?.toolName === 'compactContext' && ev?.status === 'running')) {
      continue;
    }

    const roleLabel = msg.contextMarkerType === 'compacted'
      ? 'PRIOR COMPACTED BRIEF'
      : String(msg.sender || msg.role || 'user').toUpperCase();

    const fallbackTimelineText = Array.isArray(msg.timeline)
      ? msg.timeline
          .filter((ev) => ev?.type === 'text' && typeof ev.content === 'string' && ev.content.trim().length > 0)
          .map((ev) => ev.content!.trim())
          .join('\n\n')
      : '';
    const rawBodyText = (msg.text && msg.text.trim()) ? msg.text : fallbackTimelineText;
    const body = stripMediaPayloadsForCompaction(rawBodyText);
    const clippedBody = body.length > MAX_SINGLE_TURN_CHARS
      ? `${body.slice(0, MAX_SINGLE_TURN_CHARS)}\n...[turn trimmed]`
      : body;

    const filesNote = Array.isArray(msg.contextFiles) && msg.contextFiles.length > 0
      ? ` [Attached files: ${msg.contextFiles.join(', ')}]`
      : '';

    const toolNotes = Array.isArray(msg.timeline)
      ? msg.timeline
          .filter((ev) => ev?.type === 'tool' && ev.toolName)
          .slice(-8)
          .map((ev) => `${ev.toolName}(${ev.status || 'done'})`)
      : [];
    const toolsSuffix = toolNotes.length > 0 ? `\n[Tools run: ${toolNotes.join(', ')}]` : '';

    if (clippedBody || toolsSuffix || filesNote) {
      lines.push(`${roleLabel}${filesNote}:\n${clippedBody}${toolsSuffix}`);
    }
  }

  let transcript = lines.join('\n\n---\n\n').trim();
  const beforeTokens = estimateTokenCount(transcript);
  if (transcript.length > maxChars) {
    transcript = `...[earlier segment truncated]\n\n${transcript.slice(-maxChars)}`;
  }
  return { transcript, beforeTokens, anchorMessageId };
}

/** Construct prompts instructing the LLM to retain vital facts and drop noise. */
export function buildCompactionPrompts(transcript: string): { systemPrompt: string; userPrompt: string } {
  const systemPrompt = [
    'You are a KV-cache and working-memory compaction engine for an AI coding assistant.',
    'Rewrite the conversation into a compact, self-contained Working Memory Brief so older raw turns can be dropped from model KV memory.',
    'KEEP everything necessary:',
    '- Active user goals, requirements, preferences, and explicit constraints',
    '- Exact file paths, symbols/functions, settings, URLs, and line numbers modified or inspected',
    '- Verified build/test results, root causes, and unresolved bugs or errors',
    '- Design decisions made and the exact remaining next steps',
    '- File/media path references (never include base64 image/video data)',
    'FORGET everything unnecessary:',
    '- Conversational chatter, greetings, apologies, and redundant repetition',
    '- Verbose raw tool outputs or long directory listings once key facts are extracted',
    '- Superseded false starts and obsolete intermediate debugging noise',
    'Output structured markdown under clear headings. Decide the appropriate length and detail level yourself so every essential technical detail, invariant, and decision stays intact — never truncate or drop critical context just to satisfy an artificial word count.',
  ].join('\n');

  const userPrompt = `Compact the following conversation context now. Preserve every necessary fact to continue working without re-reading old turns, and discard everything unnecessary:\n\n<CONVERSATION>\n${transcript}\n</CONVERSATION>`;

  return { systemPrompt, userPrompt };
}

async function resolveOpenAiEndpoint(
  model: string,
  config: vscode.WorkspaceConfiguration,
  context?: vscode.ExtensionContext,
): Promise<{ isHttps: boolean; hostname: string; port: number; path: string; apiKey: string; targetModel: string }> {
  if (model === 'local-custom-model' || model.startsWith('local:')) {
    let daemonAlive = false;
    try {
      const { DaemonManager } = require('./DaemonManager');
      daemonAlive = await DaemonManager.getInstance().isAlive();
    } catch {
      daemonAlive = false;
    }

    const targetModel = model.startsWith('local:')
      ? model.slice('local:'.length)
      : (config.get<string>('localLlmModelName') || 'local-model');

    if (daemonAlive) {
      return {
        isHttps: false,
        hostname: '127.0.0.1',
        port: 47990,
        path: '/v1/chat/completions',
        apiKey: 'local',
        targetModel,
      };
    }

    const localUrlStr = config.get<string>('localLlmBaseUrl') || 'http://localhost:11434/v1';
    try {
      const parsed = new URL(localUrlStr);
      const isHttps = parsed.protocol === 'https:';
      const basePath = parsed.pathname.endsWith('/') ? parsed.pathname.slice(0, -1) : parsed.pathname;
      return {
        isHttps,
        hostname: parsed.hostname,
        port: parseInt(parsed.port, 10) || (isHttps ? 443 : 80),
        path: `${basePath}/chat/completions`,
        apiKey: 'local',
        targetModel,
      };
    } catch {
      return { isHttps: false, hostname: 'localhost', port: 11434, path: '/v1/chat/completions', apiKey: 'local', targetModel };
    }
  }

  let secretKey = '';
  if (context) {
    secretKey = (await context.secrets.get('EXOVON_PAT')) || '';
  }
  const gatewayUrlString = config.get<string>('apiGatewayUrl') || 'https://exovon.in';
  const parsed = new URL(gatewayUrlString);
  const isHttps = parsed.protocol === 'https:';
  return {
    isHttps,
    hostname: parsed.hostname,
    port: parseInt(parsed.port, 10) || (isHttps ? 443 : 80),
    path: '/api/ai/openai',
    apiKey: secretKey || 'missing-pat',
    targetModel: model,
  };
}

async function callActiveLlmForCompaction(
  model: string,
  systemPrompt: string,
  userPrompt: string,
  context?: vscode.ExtensionContext,
  onProgress?: (ev: CompactionProgressEvent) => void,
): Promise<StreamCompactionResult> {
  const config = vscode.workspace.getConfiguration('exovonhub');
  const configuredMaxTokens = config.get<number>('localMaxTokens');
  const maxTokens = Math.max(8192, Math.min(16384, configuredMaxTokens || 16384));

  if (model.startsWith('gemini') || model.startsWith('gemma')) {
    const secretKey = context ? ((await context.secrets.get('EXOVON_PAT')) || '') : '';
    const apiKey = secretKey || config.get<string>('googleApiKey') || process.env.GEMINI_API_KEY || '';
    if (apiKey) {
      const { GoogleGenAI } = await import('@google/genai');
      const gatewayUrl = config.get<string>('apiGatewayUrl') || 'https://exovon.in';
      const ai = secretKey
        ? new GoogleGenAI({
            apiKey: 'exovon-server-managed',
            httpOptions: { baseUrl: `${gatewayUrl}/api/ai/google`, headers: { Authorization: `Bearer ${apiKey}` } },
          })
        : new GoogleGenAI({ apiKey });

      return streamGeminiCompaction({
        ai,
        model,
        systemPrompt,
        userPrompt,
        maxTokens,
        onProgress,
      });
    }
  }

  const endpoint = await resolveOpenAiEndpoint(model, config, context);
  return streamOpenAiCompaction({
    endpoint,
    systemPrompt,
    userPrompt,
    maxTokens,
    onProgress,
  });
}

function routeCustomCompactionResponse(
  rawResponse: string,
  onProgress?: (ev: CompactionProgressEvent) => void,
): StreamCompactionResult {
  const router = new ThoughtAnswerStreamRouter();
  const first = router.push(rawResponse || '');
  const tail = router.flush();
  const reasoning = first.reasoning + tail.reasoning;
  const output = first.answer + tail.answer;
  if (reasoning) {
    onProgress?.({ type: 'reasoning', text: reasoning });
  }
  if (output) {
    onProgress?.({ type: 'output', text: output });
  }
  return { reasoning, output };
}

/** Prompt the active LLM to distill conversation turns into essential KV working memory. */
export async function compactConversationWithLlm(params: CompactContextParams): Promise<CompactContextResult> {
  const { model, messages, context, maxContextTokens = 131072, customLlmCall, onProgress } = params;

  if (!model || classifyDiffusionModel(model).isDiffusion) {
    return {
      success: false,
      compactedSummary: '',
      beforeTokens: 0,
      afterTokens: 0,
      modelUsed: model || '',
      error: 'Select a text LLM (local or cloud) to compact chat context.',
    };
  }

  const maxChars = Math.max(24000, Math.min(MAX_COMPACTION_INPUT_CHARS, Math.floor(maxContextTokens * 0.65 * 3.5)));
  const { transcript, beforeTokens: transcriptTokens, anchorMessageId } = formatMessagesForCompaction(messages, maxChars);
  const beforeTokens = Math.max(transcriptTokens, Math.round(params.reportedContextTokens || 0));

  if (!transcript.trim()) {
    return {
      success: false,
      compactedSummary: '',
      beforeTokens: 0,
      afterTokens: 0,
      modelUsed: model,
      error: 'No active conversation history to compact yet.',
    };
  }

  const { systemPrompt, userPrompt } = buildCompactionPrompts(transcript);

  try {
    const streamed = customLlmCall
      ? routeCustomCompactionResponse(await customLlmCall(systemPrompt, userPrompt), onProgress)
      : await callActiveLlmForCompaction(model, systemPrompt, userPrompt, context, onProgress);

    const reasoningSummary = stripMediaPayloadsForCompaction(streamed.reasoning.trim()) || undefined;
    const cleaned = cleanCompactedOutput(streamed.output);
    if (!cleaned) {
      return {
        success: false,
        compactedSummary: '',
        ...(reasoningSummary ? { reasoningSummary } : {}),
        beforeTokens,
        afterTokens: beforeTokens,
        anchorMessageId,
        modelUsed: model,
        error: 'The active LLM returned an empty compaction summary.',
      };
    }

    const sanitized = stripMediaPayloadsForCompaction(cleaned);
    return {
      success: true,
      compactedSummary: sanitized,
      ...(reasoningSummary ? { reasoningSummary } : {}),
      beforeTokens,
      afterTokens: estimateTokenCount(sanitized),
      anchorMessageId,
      modelUsed: model,
    };
  } catch (err: any) {
    return {
      success: false,
      compactedSummary: '',
      beforeTokens,
      afterTokens: beforeTokens,
      anchorMessageId,
      modelUsed: model,
      error: err?.message || String(err),
    };
  }
}
