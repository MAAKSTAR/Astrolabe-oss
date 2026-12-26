import { normalizeWorkspaceAgentPath } from './workspacePath';

export const FILE_PATH_ARG_KEYS = [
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
  'file',
  'filename',
  'fileName',
  'file_name',
  'destination',
  'dest',
  'uri',
  'outputPath',
  'name',
] as const;

export const FILE_CONTENT_ARG_KEYS = [
  'content',
  'contents',
  'CodeContent',
  'codeContent',
  'code_content',
  'text',
  'code',
  'replacementContent',
  'new_content',
  'newContent',
  'body',
  'data',
] as const;

function asNonEmptyString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Escapes raw unescaped control characters (`\n`, `\r`, `\t`) inside JSON
 * string literals, which open-weight LLMs commonly emit inside large file bodies.
 */
function escapeRawControlCharsInJsonStrings(raw: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) {
      if (escaped) {
        escaped = false;
        out += ch;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        out += ch;
        continue;
      }
      if (ch === '"') {
        inString = false;
        out += ch;
        continue;
      }
      if (ch === '\n') {
        out += '\\n';
        continue;
      }
      if (ch === '\r') {
        out += '\\r';
        continue;
      }
      if (ch === '\t') {
        out += '\\t';
        continue;
      }
      out += ch;
      continue;
    }
    if (ch === '"') {
      inString = true;
    }
    out += ch;
  }
  return out;
}

function closeTruncatedJsonObject(raw: string): string {
  let out = raw.trim();
  let inString = false;
  let escaped = false;
  const stack: string[] = [];
  for (let i = 0; i < out.length; i++) {
    const ch = out[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') stack.push('}');
    else if (ch === '[') stack.push(']');
    else if ((ch === '}' || ch === ']') && stack.length > 0 && stack[stack.length - 1] === ch) {
      stack.pop();
    }
  }
  if (inString) {
    if (out.endsWith('\\')) out = out.slice(0, -1);
    out += '"';
  }
  out = out.replace(/,\s*$/, '');
  while (stack.length > 0) {
    out += stack.pop();
  }
  return out;
}

/**
 * Parses OpenAI or text-streamed JSON tool arguments leniently so minor LLM JSON
 * formatting glitches (raw newlines in code strings, truncated closing braces,
 * unquoted keys) don't discard valid path/content arguments into `{}`.
 */
export function parseLenientJsonArgs(raw: string): Record<string, any> {
  const trimmed = (raw || '').trim();
  if (!trimmed) return {};

  const candidates = [
    trimmed,
    escapeRawControlCharsInJsonStrings(trimmed),
    closeTruncatedJsonObject(escapeRawControlCharsInJsonStrings(trimmed)),
  ];

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
      // try next repair stage
    }
  }

  try {
    const withQuotedKeys = closeTruncatedJsonObject(
      escapeRawControlCharsInJsonStrings(trimmed),
    ).replace(/([{,]\s*)([a-zA-Z_][a-zA-Z0-9_]*)\s*:/g, '$1"$2":');
    const parsed = JSON.parse(withQuotedKeys);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
    // final fallback below
  }

  return {};
}

/**
 * Extracts a normalized workspace file/directory path from tool arguments across
 * common LLM naming conventions (`relativePath`, `file_path`, `path`, `filename`,
 * `TargetFile`, or `directory` + `filename`).
 *
 * When `allowDirectoryDot` is false (default for file reads/writes/edits/deletes),
 * returns `''` instead of `'.'` so callers never attempt to read/write the workspace
 * directory itself (`EISDIR`).
 */
export function extractToolPathArg(
  args: Record<string, any> | undefined,
  opts: { workspaceRoot?: string; allowDirectoryDot?: boolean } = {},
): string {
  if (!args || typeof args !== 'object') {
    return opts.allowDirectoryDot ? '.' : '';
  }

  const wsRoot = opts.workspaceRoot || '';
  const dirPartRaw = asNonEmptyString(args.directory ?? args.dir ?? args.folder ?? args.DirectoryPath);
  const dirPartNorm = dirPartRaw ? (wsRoot ? normalizeWorkspaceAgentPath(dirPartRaw, wsRoot) : dirPartRaw) : '';
  const fileLeafPart = asNonEmptyString(args.filename ?? args.fileName ?? args.file_name ?? args.name);

  if (dirPartNorm && dirPartNorm !== '.' && fileLeafPart && !fileLeafPart.includes('/') && !fileLeafPart.includes('\\')) {
    const combined = `${dirPartNorm.replace(/\/+$/, '')}/${fileLeafPart.replace(/^\/+/, '')}`;
    return wsRoot ? normalizeWorkspaceAgentPath(combined, wsRoot) : combined;
  }

  for (const key of FILE_PATH_ARG_KEYS) {
    const rawVal = asNonEmptyString(args[key]);
    if (!rawVal) continue;
    const normalized = wsRoot ? normalizeWorkspaceAgentPath(rawVal, wsRoot) : rawVal;
    if (normalized === '.' || normalized === './') {
      if (fileLeafPart && key !== 'filename' && key !== 'fileName' && key !== 'file_name' && key !== 'name') {
        const cleanLeaf = wsRoot ? normalizeWorkspaceAgentPath(fileLeafPart, wsRoot) : fileLeafPart;
        if (cleanLeaf && cleanLeaf !== '.') return cleanLeaf;
      }
      if (opts.allowDirectoryDot) return '.';
      continue;
    }
    return normalized;
  }

  if (dirPartNorm && fileLeafPart) {
    const combined = dirPartNorm === '.'
      ? fileLeafPart
      : `${dirPartNorm.replace(/\/+$/, '')}/${fileLeafPart.replace(/^\/+/, '')}`;
    const normalized = wsRoot ? normalizeWorkspaceAgentPath(combined, wsRoot) : combined;
    if (normalized && (normalized !== '.' || opts.allowDirectoryDot)) return normalized;
  }

  if (opts.allowDirectoryDot) {
    if (dirPartNorm) {
      return dirPartNorm;
    }
    return '.';
  }

  return '';
}

/**
 * Extracts file body content across common LLM parameter names.
 */
export function extractToolContentArg(args: Record<string, any> | undefined): string {
  if (!args || typeof args !== 'object') return '';
  for (const key of FILE_CONTENT_ARG_KEYS) {
    const val = args[key];
    if (val !== undefined && val !== null) {
      return String(val);
    }
  }
  return '';
}
