/**
 * Keeps StateGraphCheckpointer snapshots lightweight by excluding read-only
 * tools, stripping base64 image payloads, and capping oversized tool outputs.
 */

export const FILE_MUTATING_TOOL_NAMES = new Set<string>([
  'createFile',
  'applyPatch',
  'multiReplaceFileContent',
  'multiReplaceFiles',
  'deleteFile',
]);

const DATA_URI_IMAGE_RE = /^data:image\/[a-zA-Z0-9.+-]+;base64,/;
const DEFAULT_MAX_STRING_CHARS = 4000;

export function shouldCreateCheckpointForTool(toolName: string, isFailure: boolean): boolean {
  return !isFailure && FILE_MUTATING_TOOL_NAMES.has(toolName);
}

export function sanitizeMessagesForCheckpoint(
  messages: unknown,
  maxStringChars: number = DEFAULT_MAX_STRING_CHARS,
): any[] {
  if (!Array.isArray(messages)) return [];

  const clone = (value: unknown, key?: string): any => {
    if (value === null || value === undefined) return value;
    if (typeof value === 'string') {
      if (key === 'data' && value.length > 1024) {
        return '[binary/image omitted from checkpoint]';
      }
      if (DATA_URI_IMAGE_RE.test(value)) {
        return '[image data URI omitted from checkpoint]';
      }
      if (value.length > maxStringChars) {
        return `${value.slice(0, maxStringChars)}\n...[trimmed ${value.length - maxStringChars} chars for checkpoint]`;
      }
      return value;
    }
    if (typeof value !== 'object') return value;
    if (Array.isArray(value)) {
      return value.map((item) => clone(item));
    }
    const obj = value as Record<string, unknown>;
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (k === 'inlineData' && v && typeof v === 'object') {
        const inline = v as Record<string, unknown>;
        out[k] = {
          mimeType: inline.mimeType || 'image/png',
          data: '[image omitted from checkpoint]',
        };
        continue;
      }
      out[k] = clone(v, k);
    }
    return out;
  };

  return messages.map((m) => clone(m));
}
