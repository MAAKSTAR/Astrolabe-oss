import type { MultiReplaceChunk } from './multiFileNormalizers';
import { buildEditFailureSnippet } from './editFailureContext';

export interface ResolvedEdit {
  startOffset: number;
  endOffset: number;
  startLine1: number;
  endLine1: number;
  isFullLine: boolean;
  replacementContent: string;
}

function buildLineOffsets(lines: string[]): { starts: number[]; ends: number[] } {
  const starts: number[] = [];
  const ends: number[] = [];
  let offset = 0;
  for (let i = 0; i < lines.length; i++) {
    starts.push(offset);
    const end = offset + lines[i].length;
    ends.push(end);
    offset = end + 1;
  }
  return { starts, ends };
}

function offsetToLine1(starts: number[], offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] <= offset) lo = mid + 1;
    else hi = mid - 1;
  }
  return Math.max(1, hi + 1);
}

function findFuzzyLineMatches(
  lines: string[],
  searchLines: string[],
  normalizer: (line: string) => string,
): number[] {
  const matches: number[] = [];
  if (searchLines.length === 0 || searchLines.length > lines.length) return matches;
  const target = searchLines.map(normalizer);
  for (let i = 0; i <= lines.length - target.length; i++) {
    let ok = true;
    for (let j = 0; j < target.length; j++) {
      if (normalizer(lines[i + j]) !== target[j]) {
        ok = false;
        break;
      }
    }
    if (ok) matches.push(i);
  }
  return matches;
}

function disambiguateByLineHint(
  matches: number[],
  matchLen: number,
  startLine?: number,
  endLine?: number,
): number[] {
  if (matches.length <= 1 || startLine === undefined) return matches;
  const endBound = endLine ?? startLine;
  const overlapping = matches.filter((idx) => {
    const s1 = idx + 1;
    const e1 = idx + matchLen;
    return s1 <= endBound && e1 >= startLine;
  });
  if (overlapping.length === 1) return overlapping;

  // Tolerate small line-number drift (+/- 25 lines) when one candidate is uniquely closest.
  const scored = matches
    .map((idx) => ({ idx, dist: Math.abs(idx + 1 - startLine) }))
    .sort((a, b) => a.dist - b.dist);
  if (scored.length >= 2 && scored[0].dist <= 25 && scored[0].dist < scored[1].dist) {
    return [scored[0].idx];
  }
  return matches;
}

function resolveChunk(
  chunk: MultiReplaceChunk,
  content: string,
  lines: string[],
  offsets: { starts: number[]; ends: number[] },
  relativePath: string,
): ResolvedEdit | string {
  if (chunk.invalidReason) return chunk.invalidReason;

  if (chunk.targetContent !== undefined && chunk.targetContent !== '') {
    const trimNorm = (line: string) => line.replace(/\r/g, '').trim();
    const compactNorm = (line: string) => line.replace(/\r/g, '').trim().replace(/\s+/g, ' ');
    let searchLines = chunk.targetContent.replace(/\r\n/g, '\n').split('\n');
    while (searchLines.length > 1 && trimNorm(searchLines[0]) === '') searchLines.shift();
    while (searchLines.length > 1 && trimNorm(searchLines[searchLines.length - 1]) === '') searchLines.pop();
    if (searchLines.every((l) => trimNorm(l) === '')) {
      return `Empty targetContent in "${relativePath}".`;
    }

    let fuzzyMatches = findFuzzyLineMatches(lines, searchLines, trimNorm);
    if (fuzzyMatches.length === 0) {
      fuzzyMatches = findFuzzyLineMatches(lines, searchLines, compactNorm);
    }
    fuzzyMatches = disambiguateByLineHint(fuzzyMatches, searchLines.length, chunk.startLine, chunk.endLine);

    if (fuzzyMatches.length === 1) {
      const startIdx = fuzzyMatches[0];
      const endIdx = startIdx + searchLines.length - 1;
      return {
        startOffset: offsets.starts[startIdx],
        endOffset: offsets.ends[endIdx],
        startLine1: startIdx + 1,
        endLine1: endIdx + 1,
        isFullLine: true,
        replacementContent: chunk.replacementContent,
      };
    }
    if (fuzzyMatches.length > 1) {
      const ctx = buildEditFailureSnippet(lines, {
        relativePath,
        searchText: chunk.targetContent,
        duplicateStarts1: fuzzyMatches.map((m) => m + 1),
      });
      return `Target content is not unique in "${relativePath}" (found ${fuzzyMatches.length} matches). Provide more context.${ctx}`;
    }

    const eol = content.includes('\r\n') ? '\r\n' : '\n';
    const eolTarget = chunk.targetContent.replace(/\r?\n/g, eol);
    const exactIdx = content.indexOf(eolTarget);
    if (exactIdx !== -1) {
      const secondIdx = content.indexOf(eolTarget, exactIdx + 1);
      if (secondIdx !== -1) {
        const line1 = offsetToLine1(offsets.starts, exactIdx);
        const line2 = offsetToLine1(offsets.starts, secondIdx);
        const ctx = buildEditFailureSnippet(lines, {
          relativePath,
          searchText: chunk.targetContent,
          duplicateStarts1: [line1, line2],
        });
        return `Target content is not unique in "${relativePath}". Provide more context.${ctx}`;
      }
      const endOffset = exactIdx + eolTarget.length;
      return {
        startOffset: exactIdx,
        endOffset,
        startLine1: offsetToLine1(offsets.starts, exactIdx),
        endLine1: offsetToLine1(offsets.starts, Math.max(exactIdx, endOffset - 1)),
        isFullLine: false,
        replacementContent: chunk.replacementContent,
      };
    }

    // If caller pinned a valid [startLine..endLine] AND boundary line(s) match targetContent, trust the line span.
    if (
      chunk.startLine !== undefined &&
      chunk.endLine !== undefined &&
      chunk.startLine >= 1 &&
      chunk.endLine >= chunk.startLine &&
      chunk.endLine <= lines.length
    ) {
      const nonEmptyTarget = searchLines.map(compactNorm).filter(Boolean);
      const firstLineNorm = compactNorm(lines[chunk.startLine - 1]);
      const lastLineNorm = compactNorm(lines[chunk.endLine - 1]);
      const boundaryAnchored =
        nonEmptyTarget.length > 0 &&
        (firstLineNorm === nonEmptyTarget[0] || lastLineNorm === nonEmptyTarget[nonEmptyTarget.length - 1]);
      if (boundaryAnchored) {
        return {
          startOffset: offsets.starts[chunk.startLine - 1],
          endOffset: offsets.ends[chunk.endLine - 1],
          startLine1: chunk.startLine,
          endLine1: chunk.endLine,
          isFullLine: true,
          replacementContent: chunk.replacementContent,
        };
      }
    }

    const ctx = buildEditFailureSnippet(lines, {
      relativePath,
      searchText: chunk.targetContent,
      startLine: chunk.startLine,
      endLine: chunk.endLine,
    });
    return `Could not locate targetContent in "${relativePath}".${ctx}`;
  }

  const startLine = chunk.startLine!;
  const endLine = chunk.endLine ?? startLine;
  if (startLine < 1 || endLine < startLine || endLine > lines.length) {
    const clampedHint = Math.max(1, Math.min(lines.length, startLine || lines.length));
    const ctx = buildEditFailureSnippet(lines, {
      relativePath,
      startLine: clampedHint,
      endLine: Math.min(lines.length, clampedHint + 6),
    });
    return `Invalid line range (${startLine}-${endLine}) for "${relativePath}" (file has ${lines.length} lines).${ctx}`;
  }
  return {
    startOffset: offsets.starts[startLine - 1],
    endOffset: offsets.ends[endLine - 1],
    startLine1: startLine,
    endLine1: endLine,
    isFullLine: true,
    replacementContent: chunk.replacementContent,
  };
}

function findOverlapError(resolved: ResolvedEdit[], relativePath: string): string | null {
  const asc = [...resolved].sort((a, b) => a.startOffset - b.startOffset || a.startLine1 - b.startLine1);
  for (let i = 1; i < asc.length; i++) {
    const prev = asc[i - 1];
    const curr = asc[i];
    const lineOverlap = prev.isFullLine && curr.isFullLine && curr.startLine1 <= prev.endLine1;
    const byteOverlap = curr.startOffset < prev.endOffset;
    if (lineOverlap || byteOverlap) {
      return `Overlapping edits detected in "${relativePath}" (lines ${prev.startLine1}-${prev.endLine1} and ${curr.startLine1}-${curr.endLine1}).`;
    }
  }
  return null;
}

/**
 * Resolves, validates (bounds, uniqueness, non-overlap), and applies all chunks
 * against an in-memory file buffer bottom-to-top before any disk write occurs.
 */
export function resolveAndApplyChunksInMemory(
  originalContent: string,
  chunks: MultiReplaceChunk[],
  relativePath: string,
): { updatedContent: string; resolved: ResolvedEdit[] } | { error: string } {
  if (chunks.length === 0) {
    return { error: `No replacement chunks specified for "${relativePath}".` };
  }
  const lines = originalContent.split('\n');
  const offsets = buildLineOffsets(lines);
  const resolved: ResolvedEdit[] = [];

  for (const chunk of chunks) {
    const res = resolveChunk(chunk, originalContent, lines, offsets, relativePath);
    if (typeof res === 'string') return { error: res };
    resolved.push(res);
  }

  const overlapError = findOverlapError(resolved, relativePath);
  if (overlapError) return { error: overlapError };

  // Apply bottom-to-top so earlier offsets/line numbers remain invariant
  const desc = [...resolved].sort((a, b) => b.startOffset - a.startOffset || b.endOffset - a.endOffset);
  let updatedContent = originalContent;
  for (const r of desc) {
    updatedContent = updatedContent.slice(0, r.startOffset) + r.replacementContent + updatedContent.slice(r.endOffset);
  }
  return { updatedContent, resolved };
}
