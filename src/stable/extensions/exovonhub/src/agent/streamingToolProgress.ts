export interface ToolPreparingUpdate {
  streamToolKey: string;
  toolName: string;
  partialTarget?: string;
  bytesStreamed: number;
}

export interface StructuredToolSnapshot {
  index: number;
  id?: string;
  name: string;
  arguments: string;
}

const TARGET_KEYS = [
  'relativePath',
  'file_path',
  'filePath',
  'filepath',
  'path',
  'TargetFile',
  'target_file',
  'targetFile',
  'TargetPath',
  'target_path',
  'targetPath',
  'AbsolutePath',
  'absolutePath',
  'filename',
  'fileName',
  'file_name',
  'title',
  'file',
  'command',
  'processId',
  'timerId',
  'label',
  'url',
  'query',
  'SearchPath',
  'DirectoryPath',
  'directory',
];

const TARGET_KEY_PATTERN = TARGET_KEYS.join('|');
const JSON_TARGET_RE = new RegExp(`"(?:${TARGET_KEY_PATTERN})"\\s*:\\s*"([^"\\r\\n]*)`);
const KV_TARGET_RE = new RegExp(`(?:^|[,(\\s])(?:${TARGET_KEY_PATTERN})\\s*=\\s*(?:"([^"\\r\\n]*)|'([^'\\r\\n]*))`);
const TEXT_CALL_START_RE = /<\|?(?:call|function_call):([a-zA-Z0-9_]+)[|:]?\s*(?:\(|\{)/gi;
const TOOL_NAME_TAG_RE = /<tool_name>\s*([a-zA-Z0-9_]+)\s*<\/tool_name>\s*(?:<tool_args>\s*)?(\{)/gi;

function scanBalancedJsonEnd(text: string, braceStart: number): { endIdx: number; depth: number; inString: boolean } {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = braceStart; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return { endIdx: i, depth: 0, inString: false };
      }
    }
  }
  return { endIdx: -1, depth, inString };
}

/**
 * Extracts `<tool_name>NAME</tool_name>{...}` (and optional `<tool_args>`)
 * invocations using a balanced-brace JSON scanner so nested `{...}` inside
 * commands or code never truncates arguments.
 */
export function extractToolNameCalls(
  text: string,
): { cleanedText: string; calls: Array<{ name: string; args: Record<string, any> }> } {
  if (!text) {
    return { cleanedText: '', calls: [] };
  }
  const calls: Array<{ name: string; args: Record<string, any> }> = [];
  const spans: Array<[number, number]> = [];
  TOOL_NAME_TAG_RE.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = TOOL_NAME_TAG_RE.exec(text)) !== null) {
    const name = match[1];
    const braceStart = match.index + match[0].length - 1;
    const scan = scanBalancedJsonEnd(text, braceStart);
    let rawJson = scan.endIdx !== -1 ? text.slice(braceStart, scan.endIdx + 1) : text.slice(braceStart);
    if (scan.endIdx === -1 && scan.depth > 0) {
      if (scan.inString) {
        rawJson += '"';
      }
      rawJson += '}'.repeat(scan.depth);
    }
    let args: Record<string, any> = {};
    try {
      const parsed = JSON.parse(rawJson);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        args = parsed;
      }
    } catch {
      args = {};
    }
    calls.push({ name, args });

    let spanEnd = scan.endIdx !== -1 ? scan.endIdx + 1 : text.length;
    const after = text.slice(spanEnd);
    const closeArgs = after.match(/^\s*<\/tool_args>/i);
    if (closeArgs) {
      spanEnd += closeArgs[0].length;
    }
    spans.push([match.index, spanEnd]);
    TOOL_NAME_TAG_RE.lastIndex = spanEnd;
  }

  if (spans.length === 0) {
    return { cleanedText: text, calls };
  }
  let cleaned = '';
  let cursor = 0;
  for (const [start, end] of spans) {
    cleaned += text.slice(cursor, start);
    cursor = end;
  }
  cleaned += text.slice(cursor);
  return { cleanedText: cleaned.trim(), calls };
}

/**
 * Extracts a partial target string (path, title, command, url, query) from
 * in-flight tool arguments even before the closing quote or brace arrives.
 */
export function extractPartialToolTarget(rawArgs: string): string | undefined {
  if (!rawArgs) {
    return undefined;
  }
  const jsonMatch = rawArgs.match(JSON_TARGET_RE);
  const kvMatch = jsonMatch ? null : rawArgs.match(KV_TARGET_RE);
  const rawVal = (jsonMatch?.[1] ?? kvMatch?.[1] ?? kvMatch?.[2] ?? '').trim();
  if (!rawVal) {
    return undefined;
  }
  return rawVal.length > 120 ? `${rawVal.slice(0, 117)}...` : rawVal;
}

/**
 * Tracks partial structured and text-embedded tool calls and emits throttled
 * `toolPreparing` updates so the UI shows live progress during long writes.
 */
export class StreamingToolProgressTracker {
  private readonly lastEmitted = new Map<
    string,
    { toolName: string; partialTarget?: string; bytes: number; timeMs: number }
  >();

  public observeStructuredCalls(
    calls: StructuredToolSnapshot[],
    nowMs: number = Date.now(),
  ): ToolPreparingUpdate[] {
    const updates: ToolPreparingUpdate[] = [];
    for (const call of calls) {
      if (!call?.name) {
        continue;
      }
      const key = call.id || `idx_${call.index}`;
      const bytesStreamed = typeof call.arguments === 'string' ? call.arguments.length : 0;
      const partialTarget = extractPartialToolTarget(call.arguments || '');
      if (this.shouldEmit(key, call.name, partialTarget, bytesStreamed, nowMs)) {
        updates.push({
          streamToolKey: key,
          toolName: call.name,
          ...(partialTarget ? { partialTarget } : {}),
          bytesStreamed,
        });
      }
    }
    return updates;
  }

  public observeTextStream(accumulatedText: string, nowMs: number = Date.now()): ToolPreparingUpdate | null {
    if (!accumulatedText) {
      return null;
    }

    let lastCallMatch: RegExpExecArray | null = null;
    TEXT_CALL_START_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = TEXT_CALL_START_RE.exec(accumulatedText)) !== null) {
      lastCallMatch = match;
    }

    if (lastCallMatch) {
      const toolName = lastCallMatch[1];
      const argsStart = lastCallMatch.index + lastCallMatch[0].length;
      const argsSlice = accumulatedText.slice(argsStart);
      if (!/[)}]\s*\|?>\s*$/.test(argsSlice)) {
        const key = `text_${lastCallMatch.index}_${toolName}`;
        const bytesStreamed = argsSlice.length;
        const partialTarget = extractPartialToolTarget(argsSlice);
        if (this.shouldEmit(key, toolName, partialTarget, bytesStreamed, nowMs)) {
          return {
            streamToolKey: key,
            toolName,
            ...(partialTarget ? { partialTarget } : {}),
            bytesStreamed,
          };
        }
      }
      return null;
    }

    const tcIdx = accumulatedText.lastIndexOf('<tool_call>');
    if (tcIdx !== -1 && accumulatedText.indexOf('</tool_call>', tcIdx) === -1) {
      const body = accumulatedText.slice(tcIdx + '<tool_call>'.length);
      const nameMatch = body.match(/"name"\s*:\s*"([^"]+)"/);
      if (nameMatch?.[1]) {
        const toolName = nameMatch[1];
        const key = `text_${tcIdx}_${toolName}`;
        const bytesStreamed = body.length;
        const partialTarget = extractPartialToolTarget(body);
        if (this.shouldEmit(key, toolName, partialTarget, bytesStreamed, nowMs)) {
          return {
            streamToolKey: key,
            toolName,
            ...(partialTarget ? { partialTarget } : {}),
            bytesStreamed,
          };
        }
      }
    }

    const tnRe = /<tool_name>\s*([a-zA-Z0-9_]+)\s*<\/tool_name>/gi;
    let lastTn: RegExpExecArray | null = null;
    while ((match = tnRe.exec(accumulatedText)) !== null) {
      lastTn = match;
    }
    if (lastTn) {
      const toolName = lastTn[1];
      const argsSlice = accumulatedText.slice(lastTn.index + lastTn[0].length);
      const braceIdx = argsSlice.indexOf('{');
      const isUnclosed = braceIdx === -1 || scanBalancedJsonEnd(argsSlice, braceIdx).endIdx === -1;
      if (isUnclosed) {
        const key = `text_${lastTn.index}_${toolName}`;
        const bytesStreamed = argsSlice.length;
        const partialTarget = extractPartialToolTarget(argsSlice);
        if (this.shouldEmit(key, toolName, partialTarget, bytesStreamed, nowMs)) {
          return {
            streamToolKey: key,
            toolName,
            ...(partialTarget ? { partialTarget } : {}),
            bytesStreamed,
          };
        }
      }
    }

    return null;
  }

  private shouldEmit(
    key: string,
    toolName: string,
    partialTarget: string | undefined,
    bytesStreamed: number,
    nowMs: number,
  ): boolean {
    const prev = this.lastEmitted.get(key);
    const shouldSend =
      !prev ||
      prev.toolName !== toolName ||
      (partialTarget !== undefined && partialTarget !== prev.partialTarget) ||
      (bytesStreamed - prev.bytes >= 280 && nowMs - prev.timeMs >= 250);

    if (shouldSend) {
      this.lastEmitted.set(key, {
        toolName,
        partialTarget: partialTarget ?? prev?.partialTarget,
        bytes: bytesStreamed,
        timeMs: nowMs,
      });
    }
    return shouldSend;
  }
}
