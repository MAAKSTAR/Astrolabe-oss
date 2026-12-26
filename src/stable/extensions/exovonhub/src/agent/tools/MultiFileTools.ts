import * as fs from 'fs';
import {
  type MultiReadDeps,
  type MultiReadFileItem,
  type MultiReadFilesInput,
  type MultiReadOptions,
  type MultiReplaceChunk,
  type MultiReplaceChunkInput,
  type MultiReplaceDeps,
  type MultiReplaceFileEdit,
  type MultiReplaceFilesInput,
  normalizeMultiReplaceInput,
  normalizeReadItems,
} from './multiFileNormalizers';
import { resolveAndApplyChunksInMemory } from './multiReplaceResolver';
import { normalizeWorkspaceAgentPath, resolveSafeWorkspacePath } from './workspacePath';

export {
  type MultiReadDeps,
  type MultiReadFileItem,
  type MultiReadFilesInput,
  type MultiReadOptions,
  type MultiReplaceChunk,
  type MultiReplaceChunkInput,
  type MultiReplaceDeps,
  type MultiReplaceFileEdit,
  type MultiReplaceFilesInput,
  normalizeMultiReplaceInput,
};

const DEFAULT_MAX_LINES_PER_FILE = 250;
const DEFAULT_MAX_BYTES_PER_FILE = 18 * 1024;
const DIAGNOSTIC_EXT_RE = /\.(tsx?|jsx?)$/i;

/**
 * Reads multiple workspace files (with optional per-file line ranges and
 * default bounded caps) without aborting the batch on individual file errors.
 */
export async function executeMultiReadFiles(
  deps: MultiReadDeps,
  rawInput: MultiReadFilesInput,
  options?: MultiReadOptions,
): Promise<string> {
  if (!deps.workspaceRoot) {
    return 'Error: No open workspace folder found. Please open a workspace folder before reading files.';
  }
  const items = normalizeReadItems(rawInput, deps.workspaceRoot);
  if (items.length === 0) {
    return 'Error: No files specified for multiReadFiles.';
  }

  const readFile = deps.readFile ?? ((fullPath: string) => fs.promises.readFile(fullPath, 'utf8'));
  const maxLines = options?.maxLinesPerFile ?? deps.maxLinesPerFile ?? DEFAULT_MAX_LINES_PER_FILE;
  const maxBytes = options?.maxBytesPerFile ?? deps.maxBytesPerFile ?? DEFAULT_MAX_BYTES_PER_FILE;
  const sections: string[] = [];

  for (const item of items) {
    const label = item.relativePath || item.rawLabel || '<missing path>';
    if (!item.relativePath || item.relativePath === '.') {
      sections.push(`=== ${label} (ERROR) ===\nError: Missing or invalid file path.`);
      continue;
    }
    try {
      const fullPath = deps.resolveReadPath
        ? deps.resolveReadPath(item.relativePath)
        : resolveSafeWorkspacePath(deps.workspaceRoot, item.relativePath, deps.workspaceRoot);

      if (fs.existsSync(fullPath) && fs.statSync(fullPath).isDirectory()) {
        sections.push(`=== ${item.relativePath} (ERROR) ===\nError: "${item.relativePath}" is a directory. Use listDir instead.`);
        continue;
      }

      const content = await readFile(fullPath);
      const lines = content.split('\n');
      const totalLines = lines.length;
      const start = item.startLine ?? 1;
      if (start > totalLines) {
        sections.push(`=== ${item.relativePath} (ERROR) ===\nError: Requested startLine ${start} exceeds file length (${totalLines} lines).`);
        continue;
      }

      const hasExplicitEnd = item.endLine !== undefined;
      const endLimit = hasExplicitEnd
        ? Math.min(totalLines, Math.max(start, item.endLine!))
        : Math.min(totalLines, start + maxLines - 1);

      const selected: string[] = [];
      let totalBytes = 0;
      let truncatedByBytes = false;
      for (let lineNum = start; lineNum <= endLimit; lineNum++) {
        const lineText = lines[lineNum - 1].replace(/\r$/, '');
        const lineBytes = Buffer.byteLength(lineText, 'utf8') + (selected.length > 0 ? 1 : 0);
        if (!hasExplicitEnd && selected.length > 0 && totalBytes + lineBytes > maxBytes) {
          truncatedByBytes = true;
          break;
        }
        if (!hasExplicitEnd && selected.length === 0 && lineBytes > maxBytes) {
          selected.push(lineText.slice(0, maxBytes));
          truncatedByBytes = true;
          break;
        }
        selected.push(lineText);
        totalBytes += lineBytes;
      }

      const actualEnd = start + selected.length - 1;
      const padWidth = Math.max(4, String(actualEnd).length);
      const body = selected.map((line, idx) => `${String(start + idx).padStart(padWidth, ' ')} | ${line}`).join('\n');
      const truncated = truncatedByBytes || (!hasExplicitEnd && actualEnd < totalLines);
      const hint = truncated
        ? `\n... [truncated: showing lines ${start}-${actualEnd} of ${totalLines}. Pass startLine=${actualEnd + 1} to read more.]`
        : '';

      await deps.onFileRead?.(item.relativePath, start, actualEnd);
      sections.push(`=== ${item.relativePath} (lines ${start}-${actualEnd} of ${totalLines}) ===\n${body}${hint}`);
    } catch (error: any) {
      const msg = String(error?.message || error || 'Unknown read error');
      const formatted = msg.includes('ENOENT') || msg.includes('EntryNotFound')
        ? `File not found: "${item.relativePath}".`
        : msg;
      sections.push(`=== ${label} (ERROR) ===\n${formatted}`);
    }
  }

  return sections.join('\n\n');
}

/**
 * Applies batched multi-file and multi-chunk edits atomically per target file,
 * reporting per-file successes, diagnostics, and errors without aborting peers.
 */
export async function executeMultiReplaceFiles(
  deps: MultiReplaceDeps,
  rawEdits: MultiReplaceFilesInput,
): Promise<string> {
  if (!deps.workspaceRoot) {
    return 'Error: No open workspace folder found. Please open a workspace folder before editing files.';
  }
  const normalizedEdits = normalizeMultiReplaceInput(rawEdits);
  if (normalizedEdits.length === 0) {
    return 'Error: No file edits provided for multiReplaceFiles.';
  }

  const grouped = new Map<string, MultiReplaceChunk[]>();
  const invalidEntries: string[] = [];
  for (const edit of normalizedEdits) {
    const rel = edit.relativePath ? normalizeWorkspaceAgentPath(edit.relativePath, deps.workspaceRoot) : '';
    if (!rel || rel === '.') {
      invalidEntries.push('[ERROR] "<missing path>": Missing or invalid file path.');
      continue;
    }
    const existing = grouped.get(rel) ?? [];
    existing.push(...edit.chunks);
    grouped.set(rel, existing);
  }

  const readFile = deps.readFile ?? ((fullPath: string) => fs.promises.readFile(fullPath, 'utf8'));
  const writeFile = deps.writeFile ?? ((fullPath: string, text: string) => fs.promises.writeFile(fullPath, text, 'utf8'));
  const reports: string[] = [...invalidEntries];
  let okCount = 0;
  let errCount = invalidEntries.length;

  for (const [relativePath, chunks] of grouped.entries()) {
    try {
      const readPath = deps.resolveReadPath
        ? deps.resolveReadPath(relativePath)
        : resolveSafeWorkspacePath(deps.workspaceRoot, relativePath, deps.workspaceRoot);

      if (fs.existsSync(readPath) && fs.statSync(readPath).isDirectory()) {
        errCount++;
        reports.push(`[ERROR] "${relativePath}": Target path is a directory.`);
        continue;
      }

      const originalContent = await readFile(readPath);
      const outcome = resolveAndApplyChunksInMemory(originalContent, chunks, relativePath);
      if ('error' in outcome) {
        errCount++;
        reports.push(`[ERROR] "${relativePath}": ${outcome.error}`);
        continue;
      }

      await deps.ensureShadowFile?.(relativePath);
      const writePath = deps.resolveWritePath
        ? deps.resolveWritePath(relativePath)
        : resolveSafeWorkspacePath(deps.workspaceRoot, relativePath, deps.workspaceRoot);
      await writeFile(writePath, outcome.updatedContent);
      deps.modifiedFiles?.add(relativePath);

      const minStartLine = Math.min(...outcome.resolved.map((r) => r.startLine1));
      const totalLineDelta = outcome.resolved.reduce(
        (sum, r) => sum + r.replacementContent.split('\n').length - (r.endLine1 - r.startLine1 + 1),
        0,
      );
      const maxEndLine = Math.max(minStartLine, Math.max(...outcome.resolved.map((r) => r.endLine1)) + totalLineDelta);
      await deps.onFileEdited?.(relativePath, minStartLine, maxEndLine);

      const diagInfo =
        deps.diagnosticsService && DIAGNOSTIC_EXT_RE.test(relativePath)
          ? deps.diagnosticsService.getDiagnosticsForFile(relativePath)
          : '';
      const spans = [...outcome.resolved]
        .sort((a, b) => a.startLine1 - b.startLine1)
        .map((r) => (r.startLine1 === r.endLine1 ? `${r.startLine1}` : `${r.startLine1}-${r.endLine1}`))
        .join(', ');

      okCount++;
      reports.push(`[OK] "${relativePath}": applied ${outcome.resolved.length} edit(s) (lines ${spans})${diagInfo}`);
    } catch (error: any) {
      errCount++;
      const msg = String(error?.message || error || 'Unknown error');
      const formatted = msg.includes('ENOENT') || msg.includes('EntryNotFound')
        ? `File not found: "${relativePath}".`
        : msg;
      reports.push(`[ERROR] "${relativePath}": ${formatted}`);
    }
  }

  if (okCount === 0) {
    return `Error: multiReplaceFiles failed (${errCount} file(s) failed):\n${reports.join('\n')}`;
  }
  if (errCount > 0) {
    return `Partial success in multiReplaceFiles (${okCount} succeeded, ${errCount} failed):\n${reports.join('\n')}`;
  }
  return `Successfully updated ${okCount} file(s):\n${reports.join('\n')}`;
}
