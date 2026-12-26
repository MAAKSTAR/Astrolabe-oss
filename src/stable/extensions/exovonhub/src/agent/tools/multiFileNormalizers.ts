import { extractToolPathArg, parseLenientJsonArgs } from './toolArgUtils';
import { normalizeWorkspaceAgentPath } from './workspacePath';

export interface MultiReadFileItem {
  relativePath: string;
  startLine?: number;
  endLine?: number;
}

export type MultiReadFilesInput =
  | string
  | Array<string | Record<string, unknown>>
  | Record<string, unknown>;

export interface MultiReadOptions {
  maxLinesPerFile?: number;
  maxBytesPerFile?: number;
}

export interface MultiReadDeps extends MultiReadOptions {
  workspaceRoot: string;
  resolveReadPath?: (relativePath: string) => string;
  readFile?: (fullPath: string) => Promise<string>;
  onFileRead?: (relativePath: string, startLine: number, endLine: number) => void | Promise<void>;
}

export interface MultiReplaceChunk {
  startLine?: number;
  endLine?: number;
  targetContent?: string;
  replacementContent: string;
  invalidReason?: string;
}

export interface MultiReplaceFileEdit {
  relativePath: string;
  chunks: MultiReplaceChunk[];
}

export type MultiReplaceChunkInput = Record<string, unknown>;
export type MultiReplaceFilesInput =
  | MultiReplaceFileEdit[]
  | Array<Record<string, unknown>>
  | Record<string, unknown>
  | string;

export interface MultiReplaceDeps {
  workspaceRoot: string;
  resolveReadPath?: (relativePath: string) => string;
  resolveWritePath?: (relativePath: string) => string;
  ensureShadowFile?: (relativePath: string) => Promise<void>;
  readFile?: (fullPath: string) => Promise<string>;
  writeFile?: (fullPath: string, content: string) => Promise<void>;
  modifiedFiles?: Set<string>;
  diagnosticsService?: { getDiagnosticsForFile(relativePath: string): string };
  onFileEdited?: (relativePath: string, startLine: number, endLine: number) => void | Promise<void>;
}

function toPositiveInt(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const n = Math.trunc(value);
    return n >= 1 ? n : undefined;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value.trim());
    if (Number.isFinite(n)) {
      const t = Math.trunc(n);
      return t >= 1 ? t : undefined;
    }
  }
  return undefined;
}

function tryParseStructuredInput(raw: string): unknown {
  const trimmed = raw.trim();
  if ((trimmed.startsWith('[') && trimmed.endsWith(']')) || (trimmed.startsWith('{') && trimmed.endsWith('}'))) {
    try {
      return JSON.parse(trimmed);
    } catch {
      const repaired = parseLenientJsonArgs(trimmed);
      if (Object.keys(repaired).length > 0) return repaired;
    }
  }
  return raw;
}

function extractRawPathLabel(obj: Record<string, unknown>): string {
  for (const key of ['relativePath', 'path', 'file', 'filePath', 'file_path', 'TargetFile', 'filename']) {
    if (typeof obj[key] === 'string' && obj[key].trim()) {
      return obj[key].trim();
    }
  }
  return '';
}

function firstDefinedString(obj: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const val = obj[key];
    if (val !== undefined && val !== null) return String(val);
  }
  return undefined;
}

export function normalizeReadItems(
  rawInput: MultiReadFilesInput,
  workspaceRoot: string,
): Array<MultiReadFileItem & { rawLabel: string }> {
  const parsed = typeof rawInput === 'string' ? tryParseStructuredInput(rawInput) : rawInput;
  let entries: unknown[] = [];

  if (typeof parsed === 'string') {
    entries = parsed.trim() ? [parsed.trim()] : [];
  } else if (Array.isArray(parsed)) {
    entries = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    const list = obj.files ?? obj.paths ?? obj.items ?? obj.targets ?? obj.requests;
    entries = Array.isArray(list) ? list : [obj];
  }

  return entries.map((entry) => {
    if (typeof entry === 'string') {
      const raw = entry.trim();
      return {
        rawLabel: raw,
        relativePath: raw ? normalizeWorkspaceAgentPath(raw, workspaceRoot) : '',
      };
    }
    if (entry && typeof entry === 'object') {
      const obj = entry as Record<string, unknown>;
      const rawLabel = extractRawPathLabel(obj);
      const relativePath = extractToolPathArg(obj, { workspaceRoot });
      return {
        rawLabel,
        relativePath,
        startLine: toPositiveInt(obj.startLine ?? obj.start_line ?? obj.StartLine ?? obj.fromLine),
        endLine: toPositiveInt(obj.endLine ?? obj.end_line ?? obj.EndLine ?? obj.toLine),
      };
    }
    return { rawLabel: '', relativePath: '' };
  });
}

function normalizeChunk(raw: unknown): MultiReplaceChunk {
  if (!raw || typeof raw !== 'object') {
    return { replacementContent: '', invalidReason: 'Invalid replacement chunk (expected object).' };
  }
  const obj = raw as Record<string, unknown>;
  let startLine = toPositiveInt(obj.startLine ?? obj.start_line ?? obj.StartLine ?? obj.fromLine);
  let endLine = toPositiveInt(obj.endLine ?? obj.end_line ?? obj.EndLine ?? obj.toLine);
  const rangeStr = obj.lines ?? obj.lineRange ?? obj.range;
  if (typeof rangeStr === 'string') {
    const m = rangeStr.match(/(\d+)\s*[-:]\s*(\d+)/);
    if (m) {
      if (startLine === undefined) startLine = toPositiveInt(m[1]);
      if (endLine === undefined) endLine = toPositiveInt(m[2]);
    } else if (startLine === undefined) {
      startLine = toPositiveInt(rangeStr);
    }
  }
  const targetContent = firstDefinedString(obj, [
    'targetContent', 'target_content', 'TargetContent',
    'searchBlock', 'search_block', 'search',
    'oldContent', 'old_content', 'oldString', 'old_string', 'old_str', 'oldStr',
    'TargetCode', 'target', 'find', 'before', 'original', 'match',
  ]);
  const replacementContent = firstDefinedString(obj, [
    'replacementContent', 'replacement_content', 'ReplacementContent',
    'replaceBlock', 'replace_block', 'replace', 'replacement',
    'newContent', 'new_content', 'newString', 'new_string', 'new_str', 'newStr',
    'newText', 'after', 'updated', 'content', 'code',
  ]);

  if (replacementContent === undefined) {
    return { startLine, endLine, targetContent, replacementContent: '', invalidReason: 'Chunk is missing replacementContent.' };
  }
  if (startLine === undefined && (targetContent === undefined || targetContent === '')) {
    return { startLine, endLine, targetContent, replacementContent, invalidReason: 'Chunk requires startLine/endLine or non-empty targetContent.' };
  }
  return { startLine, endLine: endLine ?? startLine, targetContent, replacementContent };
}

/**
 * Normalizes lenient LLM argument shapes (`edits`, `files`, `changes`,
 * `replacements`, `chunks`, `replacementChunks`, or `(relativePath, chunks)`)
 * into a uniform array of `MultiReplaceFileEdit` entries.
 */
export function normalizeMultiReplaceInput(rawArgs: unknown, extraChunks?: unknown): MultiReplaceFileEdit[] {
  if (typeof rawArgs === 'string' && extraChunks !== undefined) {
    return normalizeMultiReplaceInput({ relativePath: rawArgs, chunks: extraChunks });
  }
  const parsed = typeof rawArgs === 'string' ? tryParseStructuredInput(rawArgs) : rawArgs;
  if (!parsed || typeof parsed !== 'object') return [];

  const obj = Array.isArray(parsed) ? undefined : (parsed as Record<string, unknown>);
  const outerPath = obj ? extractToolPathArg(obj) || extractRawPathLabel(obj) : '';
  const rawChunkList = obj?.chunks ?? obj?.replacementChunks ?? obj?.replacement_chunks;
  const chunkList = typeof rawChunkList === 'string' ? tryParseStructuredInput(rawChunkList) : rawChunkList;
  if (Array.isArray(chunkList) && outerPath) {
    const hasPerItemPath = chunkList.some(
      (item) => item && typeof item === 'object' && Boolean(extractToolPathArg(item as Record<string, unknown>) || extractRawPathLabel(item as Record<string, unknown>)),
    );
    if (!hasPerItemPath) {
      return [{ relativePath: outerPath, chunks: chunkList.map(normalizeChunk) }];
    }
  }

  const rawList = Array.isArray(parsed)
    ? parsed
    : (obj?.edits ?? obj?.files ?? obj?.changes ?? obj?.replacements ?? chunkList);
  const list = typeof rawList === 'string' ? tryParseStructuredInput(rawList) : rawList;

  if (!Array.isArray(list)) {
    return obj ? [{ relativePath: outerPath, chunks: [normalizeChunk(obj)] }] : [];
  }

  return list.map((item) => {
    if (!item || typeof item !== 'object') {
      return { relativePath: outerPath, chunks: [normalizeChunk(item)] };
    }
    const rec = item as Record<string, unknown>;
    const itemPath = extractToolPathArg(rec) || extractRawPathLabel(rec) || outerPath;
    const rawNested = rec.chunks ?? rec.replacementChunks ?? rec.replacement_chunks ?? rec.edits ?? rec.replacements ?? rec.changes;
    const nested = typeof rawNested === 'string' ? tryParseStructuredInput(rawNested) : rawNested;
    if (Array.isArray(nested)) {
      return { relativePath: itemPath, chunks: nested.map(normalizeChunk) };
    }
    return { relativePath: itemPath, chunks: [normalizeChunk(rec)] };
  });
}
