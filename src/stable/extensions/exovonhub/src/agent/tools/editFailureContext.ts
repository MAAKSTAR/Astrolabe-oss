/**
 * Builds compact, 1-indexed file snippets when an edit tool fails so the agent
 * can immediately see what is actually at the target lines without burning an
 * extra viewFile roundtrip — while keeping context-window cost strictly capped.
 */

const MAX_SNIPPET_LINES = 16;
const MAX_SNIPPET_CHARS = 1100;
const MAX_LINE_WIDTH = 180;

export function formatLineSnippet(
  lines: string[],
  start1: number,
  end1: number,
  maxLines: number = MAX_SNIPPET_LINES,
  maxChars: number = MAX_SNIPPET_CHARS,
): string {
  if (lines.length === 0) return '(empty file)';
  const clampedStart = Math.max(1, Math.min(lines.length, start1));
  const clampedEnd = Math.max(clampedStart, Math.min(lines.length, end1, clampedStart + maxLines - 1));
  const padWidth = Math.max(3, String(clampedEnd).length);

  const out: string[] = [];
  let charCount = 0;
  for (let ln = clampedStart; ln <= clampedEnd; ln++) {
    let raw = (lines[ln - 1] ?? '').replace(/\r/g, '');
    if (raw.length > MAX_LINE_WIDTH) {
      raw = `${raw.slice(0, MAX_LINE_WIDTH - 1)}…`;
    }
    const formatted = `${String(ln).padStart(padWidth, ' ')} | ${raw}`;
    if (charCount + formatted.length + 1 > maxChars && out.length > 0) {
      out.push('... (snippet clipped for context budget)');
      break;
    }
    out.push(formatted);
    charCount += formatted.length + 1;
  }
  return out.join('\n');
}

function findAnchorCandidateLines1(lines: string[], searchText: string): number[] {
  const candidates = searchText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim().replace(/\s+/g, ' '))
    .filter((l) => l.length >= 6)
    .sort((a, b) => b.length - a.length);

  const fallbackFirst = searchText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim().replace(/\s+/g, ' '))
    .find((l) => l.length > 0);

  const anchors = candidates.length > 0 ? candidates.slice(0, 3) : fallbackFirst ? [fallbackFirst] : [];
  for (const anchor of anchors) {
    const hits: number[] = [];
    for (let i = 0; i < lines.length; i++) {
      const normLine = lines[i].replace(/\r/g, '').trim().replace(/\s+/g, ' ');
      if (normLine === anchor || (anchor.length >= 12 && normLine.includes(anchor))) {
        hits.push(i + 1);
        if (hits.length >= 4) break;
      }
    }
    if (hits.length > 0) return hits;
  }
  return [];
}

export interface EditFailureContextOptions {
  relativePath: string;
  searchText?: string;
  startLine?: number;
  endLine?: number;
  duplicateStarts1?: number[];
}

export function buildEditFailureSnippet(lines: string[], opts: EditFailureContextOptions): string {
  const total = lines.length;
  if (total === 0) {
    return `\n[File "${opts.relativePath}" is currently empty (0 lines).]`;
  }

  if (opts.duplicateStarts1 && opts.duplicateStarts1.length > 1) {
    const listed = opts.duplicateStarts1.slice(0, 6).join(', ');
    const more = opts.duplicateStarts1.length > 6 ? `, +${opts.duplicateStarts1.length - 6} more` : '';
    const first = opts.duplicateStarts1[0];
    const searchLen = Math.max(1, (opts.searchText || '').split('\n').length);
    const preview = formatLineSnippet(lines, Math.max(1, first - 1), first + Math.min(8, searchLen) + 1, 10, 650);
    return `\nMatching occurrences start at line(s): ${listed}${more} (file has ${total} lines).\nFirst match preview:\n${preview}\nPass startLine/endLine or include surrounding lines to disambiguate.`;
  }

  if (typeof opts.startLine === 'number' && Number.isFinite(opts.startLine) && opts.startLine >= 1 && opts.startLine <= total) {
    const s = Math.max(1, Math.floor(opts.startLine) - 3);
    const spanEnd = typeof opts.endLine === 'number' && Number.isFinite(opts.endLine)
      ? Math.max(opts.startLine, Math.floor(opts.endLine))
      : opts.startLine;
    const e = Math.min(total, spanEnd + 3);
    const snippet = formatLineSnippet(lines, s, e, MAX_SNIPPET_LINES, MAX_SNIPPET_CHARS);
    return `\nCurrent content in "${opts.relativePath}" (${total} lines total, showing lines ${s}-${Math.min(e, s + MAX_SNIPPET_LINES - 1)}):\n${snippet}\nRetry using these exact lines/numbers without re-reading the file.`;
  }

  if (opts.searchText && opts.searchText.trim()) {
    const anchorHits = findAnchorCandidateLines1(lines, opts.searchText);
    if (anchorHits.length > 0) {
      const blocks = anchorHits.slice(0, 2).map((hit) => {
        const s = Math.max(1, hit - 3);
        const e = Math.min(total, hit + 6);
        return `Lines ${s}-${e}:\n${formatLineSnippet(lines, s, e, 10, 500)}`;
      });
      return `\nNearest matching section(s) in "${opts.relativePath}" (${total} lines total):\n${blocks.join('\n---\n')}\nRetry directly using those exact lines.`;
    }
  }

  if (total <= 24) {
    const snippet = formatLineSnippet(lines, 1, total, 24, MAX_SNIPPET_CHARS);
    return `\nCurrent file "${opts.relativePath}" (${total} lines total):\n${snippet}`;
  }

  const head = formatLineSnippet(lines, 1, 10, 10, 550);
  return `\nFile "${opts.relativePath}" has ${total} lines (first 10 lines shown):\n${head}\nUse viewFile on the target range if the block moved elsewhere.`;
}
