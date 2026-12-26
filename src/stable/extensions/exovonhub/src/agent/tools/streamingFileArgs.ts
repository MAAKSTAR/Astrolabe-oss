import { FILE_PATH_ARG_KEYS } from './toolArgUtils';
import type { StructuredToolSnapshot } from '../streamingToolProgress';

export interface LiveWritePreviewTarget {
  streamToolKey: string;
  toolName: string;
  relativePath: string;
  content: string;
  mode: 'full' | 'patch' | 'lines';
  startLine?: number;
  endLine?: number;
  searchBlock?: string;
  isComplete: boolean;
}

const FULL_WRITE_TOOLS = new Set(['createFile', 'writeFile', 'writeToFile', 'write_file', 'write_to_file', 'saveFile', 'save_file']);
const PATCH_TOOLS = new Set(['applyPatch', 'editFile', 'edit_file']);
const MULTI_REPLACE_TOOLS = new Set(['multiReplaceFileContent', 'multi_replace_file_content', 'multiReplaceFiles', 'multi_replace_files']);
const CONTENT_KEYS = ['replacementContent', 'replaceBlock', 'new_content', 'newContent', 'newText', 'new_string', 'content', 'contents', 'CodeContent', 'codeContent', 'code_content', 'text', 'code'] as const;
const SEARCH_KEYS = ['searchBlock', 'old_string', 'oldString', 'oldText', 'old_text', 'targetContent'] as const;
const START_LINE_KEYS = ['startLine', 'start_line', 'StartLine'] as const;
const END_LINE_KEYS = ['endLine', 'end_line', 'EndLine'] as const;
const ARRAY_EDIT_KEYS = new Set(['edits', 'files', 'changes', 'patches', 'replacements']);
const ESC_MAP: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '"': '"', "'": "'", '\\': '\\', '/': '/' };

export function isLiveWriteTool(toolName: string): boolean {
  return FULL_WRITE_TOOLS.has(toolName) || PATCH_TOOLS.has(toolName) || MULTI_REPLACE_TOOLS.has(toolName);
}

function decodeEscapedString(raw: string, startIdx: number, quoteChar: string): { value: string; endIdx: number; complete: boolean } {
  let out = '', i = startIdx;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === quoteChar) return { value: out, endIdx: i, complete: true };
    if (ch === '\\') {
      if (i + 1 >= raw.length) return { value: out, endIdx: raw.length, complete: false };
      const esc = raw[i + 1];
      if (esc === 'u') {
        if (i + 5 >= raw.length) return { value: out, endIdx: raw.length, complete: false };
        const hex = raw.slice(i + 2, i + 6);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) { out += String.fromCharCode(parseInt(hex, 16)); i += 6; continue; }
      }
      out += ESC_MAP[esc] ?? esc;
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return { value: out, endIdx: raw.length, complete: false };
}

function scanJsonKeyValues(raw: string, onPair: (key: string, valIdx: number) => boolean | void): void {
  let i = 0;
  while (i < raw.length) {
    if (raw[i] !== '"') { i += 1; continue; }
    const keyRes = decodeEscapedString(raw, i + 1, '"');
    if (!keyRes.complete) break;
    let ws = keyRes.endIdx + 1;
    while (ws < raw.length && /\s/.test(raw[ws])) ws += 1;
    if (raw[ws] !== ':') { i = keyRes.endIdx + 1; continue; }
    let valIdx = ws + 1;
    while (valIdx < raw.length && /\s/.test(raw[valIdx])) valIdx += 1;
    if (onPair(keyRes.value, valIdx)) return;
    i = raw[valIdx] === '"' ? ((r) => (r.complete ? r.endIdx + 1 : raw.length))(decodeEscapedString(raw, valIdx + 1, '"')) : valIdx;
  }
}

function decodeJsonFieldInfo(raw: string, fieldNames: readonly string[]): { value: string; complete: boolean } | undefined {
  if (!raw || fieldNames.length === 0) return undefined;
  const rankMap = new Map(fieldNames.map((f, idx) => [f, idx]));
  let best: { rank: number; value: string; complete: boolean } | undefined;
  scanJsonKeyValues(raw, (key, valIdx) => {
    const rank = rankMap.get(key);
    if (rank === undefined || raw[valIdx] !== '"') return;
    const valRes = decodeEscapedString(raw, valIdx + 1, '"');
    if (!best || rank < best.rank) { best = { rank, ...valRes }; if (rank === 0) return true; }
  });
  return best ? { value: best.value, complete: best.complete } : undefined;
}

/** Incrementally decodes a JSON string field from partial JSON, ignoring trailing incomplete `\` or `\uXX`. */
export function decodePartialJsonStringField(raw: string, fieldNames: readonly string[]): string | undefined {
  return decodeJsonFieldInfo(raw, fieldNames)?.value;
}

function extractJsonIntField(raw: string, fieldNames: readonly string[]): number | undefined {
  const keySet = new Set(fieldNames);
  let found: number | undefined;
  scanJsonKeyValues(raw, (key, valIdx) => {
    if (!keySet.has(key)) return;
    const m = raw.slice(valIdx).match(/^(\d+)(?=[\s,}\]]|$)/);
    if (m) { found = Number(m[1]); return true; }
  });
  return found;
}

function scanJsonStructure(raw: string, start: number, onEvent: (ch: string, idx: number) => boolean | void): void {
  let inString = false, escaped = false;
  for (let i = start; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) { if (escaped) escaped = false; else if (ch === '\\') escaped = true; else if (ch === '"') inString = false; continue; }
    if (ch === '"') inString = true;
    else if (onEvent(ch, i)) return;
  }
}

function extractLastArrayObjectSlice(raw: string): string | undefined {
  let arrStart = -1;
  scanJsonKeyValues(raw, (key, valIdx) => { if (ARRAY_EDIT_KEYS.has(key) && raw[valIdx] === '[') { arrStart = valIdx; return true; } });
  if (arrStart === -1) return undefined;
  let arrDepth = 0, objDepth = 0, lastStart = -1, lastEnd = -1;
  scanJsonStructure(raw, arrStart, (ch, j) => {
    if (ch === '[') arrDepth += 1;
    else if (ch === ']' && --arrDepth === 0) return true;
    else if (ch === '{') { if (arrDepth === 1 && objDepth === 0) { lastStart = j; lastEnd = -1; } objDepth += 1; }
    else if (ch === '}') { objDepth = Math.max(0, objDepth - 1); if (arrDepth === 1 && objDepth === 0 && lastStart !== -1) lastEnd = j; }
  });
  return lastStart === -1 ? undefined : raw.slice(lastStart, lastEnd !== -1 ? lastEnd + 1 : raw.length);
}

function isBalancedJsonComplete(raw: string): boolean {
  const start = raw.indexOf('{');
  if (start === -1) return false;
  let depth = 0, closed = false;
  scanJsonStructure(raw, start, (ch) => {
    if (ch === '{') depth += 1;
    else if (ch === '}' && --depth === 0) { closed = true; return true; }
  });
  return closed;
}

function extractKvTextArgs(raw: string): { fields: Map<string, string>; closed: Set<string>; complete: boolean } {
  const fields = new Map<string, string>(), closed = new Set<string>();
  let i = 0, complete = false;
  while (i < raw.length) {
    while (i < raw.length && /[\s,]/.test(raw[i])) i += 1;
    if (i >= raw.length) break;
    if (raw[i] === ')') { complete = true; break; }
    const km = raw.slice(i).match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*/);
    if (!km) { i += 1; continue; }
    i += km[0].length;
    if (i >= raw.length) break;
    const triple = raw.startsWith('"""', i) ? '"""' : raw.startsWith("'''", i) ? "'''" : '';
    if (triple) {
      const closeIdx = raw.indexOf(triple, i + 3);
      fields.set(km[1], raw.slice(i + 3, closeIdx === -1 ? undefined : closeIdx));
      if (closeIdx === -1) break;
      closed.add(km[1]); i = closeIdx + 3;
    } else if (raw[i] === '"' || raw[i] === "'") {
      const res = decodeEscapedString(raw, i + 1, raw[i]);
      fields.set(km[1], res.value);
      if (!res.complete) break;
      closed.add(km[1]); i = res.endIdx + 1;
    } else {
      const nm = raw.slice(i).match(/^(\d+)/);
      if (nm) { fields.set(km[1], nm[1]); closed.add(km[1]); i += nm[0].length; } else { i += 1; }
    }
  }
  return { fields, closed, complete };
}

function assembleTarget(
  streamToolKey: string, toolName: string, relativePath: string, content: string,
  isComplete: boolean, startLine?: number, endLine?: number, searchBlock?: string,
): LiveWritePreviewTarget {
  const mode: LiveWritePreviewTarget['mode'] = FULL_WRITE_TOOLS.has(toolName) ? 'full' : (startLine !== undefined ? 'lines' : 'patch');
  return {
    streamToolKey, toolName, relativePath: relativePath.trim(), content, mode, isComplete,
    ...(startLine !== undefined && Number.isFinite(startLine) ? { startLine } : {}),
    ...(endLine !== undefined && Number.isFinite(endLine) ? { endLine } : {}),
    ...(searchBlock ? { searchBlock } : {}),
  };
}

function buildTargetFromJson(key: string, toolName: string, rawJson: string, completeOverride?: boolean): LiveWritePreviewTarget | null {
  if (!isLiveWriteTool(toolName)) return null;
  const slice = (toolName === 'multiReplaceFiles' || toolName === 'multi_replace_files') ? (extractLastArrayObjectSlice(rawJson) ?? rawJson) : rawJson;
  const pathInfo = decodeJsonFieldInfo(slice, FILE_PATH_ARG_KEYS);
  if (!pathInfo?.complete || !pathInfo.value.trim()) return null;
  return assembleTarget(key, toolName, pathInfo.value, decodeJsonFieldInfo(slice, CONTENT_KEYS)?.value ?? '', completeOverride ?? isBalancedJsonComplete(rawJson), extractJsonIntField(slice, START_LINE_KEYS), extractJsonIntField(slice, END_LINE_KEYS), decodeJsonFieldInfo(slice, SEARCH_KEYS)?.value);
}

function buildTargetFromKv(key: string, toolName: string, rawKv: string): LiveWritePreviewTarget | null {
  if (!isLiveWriteTool(toolName)) return null;
  if (rawKv.trimStart().startsWith('{')) return buildTargetFromJson(key, toolName, rawKv.trimStart());
  const { fields, closed, complete } = extractKvTextArgs(rawKv);
  const pathKey = FILE_PATH_ARG_KEYS.find((k) => closed.has(k) && fields.get(k)?.trim());
  if (!pathKey) return null;
  const pick = (keys: readonly string[]) => { const k = keys.find((x) => fields.has(x)); return k ? fields.get(k) : undefined; };
  const sLine = pick(START_LINE_KEYS), eLine = pick(END_LINE_KEYS);
  return assembleTarget(key, toolName, fields.get(pathKey)!, pick(CONTENT_KEYS) ?? '', complete, sLine ? Number(sLine) : undefined, eLine ? Number(eLine) : undefined, pick(SEARCH_KEYS));
}

/** Observes streaming structured and text tool calls, emitting `LiveWritePreviewTarget[]` on changes. */
export class StreamingFileWriteObserver {
  private readonly lastSignature = new Map<string, string>();

  public observeStructuredCalls(calls: StructuredToolSnapshot[]): LiveWritePreviewTarget[] {
    return calls.flatMap((c) => {
      if (!c?.name || !isLiveWriteTool(c.name)) return [];
      const t = buildTargetFromJson(c.id || `idx_${c.index}`, c.name, c.arguments || '');
      return t && this.hasChanged(t) ? [t] : [];
    });
  }

  public observeTextStream(accumulatedText: string): LiveWritePreviewTarget[] {
    if (!accumulatedText) return [];
    const updates: LiveWritePreviewTarget[] = [];
    const push = (t: LiveWritePreviewTarget | null) => { if (t && this.hasChanged(t)) updates.push(t); };
    let m: RegExpExecArray | null;
    for (const re = /<\|?(?:call|function_call):([a-zA-Z0-9_]+)[|:]?\s*(\(|\{)/gi; (m = re.exec(accumulatedText)) !== null;) {
      if (isLiveWriteTool(m[1])) push(buildTargetFromKv(`text_${m.index}_${m[1]}`, m[1], accumulatedText.slice(m.index + m[0].length - (m[2] === '{' ? 1 : 0))));
    }
    for (const re = /<tool_call>\s*/gi; (m = re.exec(accumulatedText)) !== null;) {
      const start = m.index + m[0].length, closeIdx = accumulatedText.indexOf('</tool_call>', start);
      const body = accumulatedText.slice(start, closeIdx !== -1 ? closeIdx : undefined);
      const nameInfo = decodeJsonFieldInfo(body, ['name']);
      if (nameInfo?.complete && isLiveWriteTool(nameInfo.value)) push(buildTargetFromJson(`text_${m.index}_${nameInfo.value}`, nameInfo.value, body, closeIdx !== -1));
    }
    for (const re = /<tool_name>\s*([a-zA-Z0-9_]+)\s*<\/tool_name>\s*(?:<tool_args>\s*)?(\{)/gi; (m = re.exec(accumulatedText)) !== null;) {
      if (isLiveWriteTool(m[1])) push(buildTargetFromJson(`text_${m.index}_${m[1]}`, m[1], accumulatedText.slice(m.index + m[0].length - 1)));
    }
    return updates;
  }

  public reset(): void { this.lastSignature.clear(); }

  private hasChanged(target: LiveWritePreviewTarget): boolean {
    const sig = JSON.stringify([target.relativePath, target.mode, target.content, target.startLine, target.endLine, target.searchBlock, target.isComplete]);
    const sigKey = `${target.streamToolKey}::${target.relativePath}`;
    if (this.lastSignature.get(sigKey) === sig) return false;
    this.lastSignature.set(sigKey, sig);
    return true;
  }
}
