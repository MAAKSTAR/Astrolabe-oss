/**
 * Splits streaming Markdown into stable blocks/line-units and buffers incoming
 * tokens so live streaming renders in calm, relaxed line-group fades.
 */

const FENCE_OPEN_RE = /^\s*(```|~~~)/;
const HEADING_RE = /^\s{0,3}#{1,6}\s/;
const HR_RE = /^\s{0,3}([-*_])\s*(\1\s*){2,}$/;
const TABLE_ROW_RE = /^\s*\|/;
const BLOCKQUOTE_RE = /^\s*>/;
const LIST_ITEM_RE = /^\s{0,1}(?:[-*+]|\d+\.)\s/;
const INDENTED_CONTINUATION_RE = /^(?:\s{2,}|\t)\S/;

export type StreamingUnitKind = 'heading' | 'hr' | 'fence' | 'table' | 'blockquote' | 'list-item' | 'prose';

export interface StreamingRevealUnit {
  text: string;
  kind: StreamingUnitKind;
  /** True when continuing the previous paragraph or list without a blank-line gap. */
  isProseContinuation: boolean;
}

export interface BufferedRevealOptions {
  elapsedMs?: number; // Milliseconds elapsed since the last reveal step
  isDraining?: boolean; // True when generation ended and remaining lines drain calmly
  idleFlushMs?: number; // Idle flush threshold while waiting on a slow token (default 210ms)
  wrapWidth?: number; // Target line wrap width for unwrapped prose (default 80)
}

export function splitStreamingMarkdownBlocks(markdown: string): string[] {
  if (!markdown) return [];
  const blocks: string[] = [];
  let buffer: string[] = [];
  let fenceChar = '';
  const flush = () => {
    const joined = buffer.join('\n').trim();
    if (joined) blocks.push(joined);
    buffer = [];
  };
  for (const line of markdown.split('\n')) {
    const fenceMatch = line.match(FENCE_OPEN_RE);
    if (fenceChar) {
      buffer.push(line);
      if (fenceMatch && fenceMatch[1][0] === fenceChar) { fenceChar = ''; flush(); }
      continue;
    }
    if (fenceMatch) { flush(); fenceChar = fenceMatch[1][0]; buffer.push(line); }
    else if (line.trim() === '') flush();
    else if (HEADING_RE.test(line) || HR_RE.test(line)) { flush(); blocks.push(line.trim()); }
    else buffer.push(line);
  }
  flush();
  return blocks;
}

/**
 * Finds a prefix-invariant word-wrap split index <= maxWidth + 1, preferring
 * spaces outside inline code, bold spans, and markdown link brackets.
 */
export function findProseWrapPoint(line: string, maxWidth = 80): number {
  if (line.length <= maxWidth) return line.length;

  let inBacktick = false;
  let inBold = false;
  let bracketDepth = 0;
  let bestBalancedSpace = -1;
  let bestAnySpace = -1;

  const limit = Math.min(maxWidth, line.length - 1);
  for (let i = 0; i <= limit; i++) {
    const ch = line[i];
    if (ch === '`') inBacktick = !inBacktick;
    else if (!inBacktick && ch === '*' && line[i + 1] === '*') {
      inBold = !inBold;
      i++;
      continue;
    } else if (!inBacktick) {
      if (ch === '[') bracketDepth++;
      else if (ch === ']' && bracketDepth > 0) bracketDepth--;
    }
    if (ch === ' ') {
      bestAnySpace = i;
      if (!inBacktick && !inBold && bracketDepth === 0) bestBalancedSpace = i;
    }
  }

  const minSplit = Math.floor(maxWidth * 0.35);
  if (bestBalancedSpace >= minSplit) return bestBalancedSpace + 1;
  if (bestAnySpace >= minSplit) return bestAnySpace + 1;
  return maxWidth;
}

function wrapProseLine(line: string, wrapWidth = 80): string[] {
  const trimmed = line.trim();
  if (!trimmed) return [];
  if (line.length <= wrapWidth) return [trimmed];

  const chunks: string[] = [];
  let offset = 0;
  while (offset < line.length) {
    const remaining = line.slice(offset);
    if (remaining.length <= wrapWidth) {
      const tail = remaining.trim();
      if (tail) chunks.push(tail);
      break;
    }
    const splitAt = findProseWrapPoint(remaining, wrapWidth);
    const piece = remaining.slice(0, splitAt).trim();
    if (piece) chunks.push(piece);
    offset += splitAt;
  }
  return chunks;
}

/**
 * Splits Markdown into reveal units: code fences, tables, blockquotes, headings,
 * and rules stay intact, while prose paragraphs split into ~80-char line units
 * so every newly committed line mounts once and fades in smoothly.
 */
export function splitStreamingRevealUnits(markdown: string, wrapWidth = 80): StreamingRevealUnit[] {
  if (!markdown) return [];

  const units: StreamingRevealUnit[] = [];
  let buffer: string[] = [];
  let mode: 'none' | 'fence' | 'table' | 'blockquote' | 'list' = 'none';
  let fenceChar = '';
  let inParagraph = false;
  let hadBlankLine = true;

  const flushGrouped = (keepListMode = false) => {
    const joined = buffer.join('\n').trim();
    if (joined && mode !== 'none') {
      const kind: StreamingUnitKind = mode === 'list' ? 'list-item' : mode;
      units.push({ text: joined, kind, isProseContinuation: mode === 'list' && !hadBlankLine });
      if (mode === 'list') hadBlankLine = false;
    }
    buffer = [];
    if (!keepListMode) mode = 'none';
  };

  for (const line of markdown.split('\n')) {
    const fenceMatch = line.match(FENCE_OPEN_RE);
    if (mode === 'fence') {
      buffer.push(line);
      if (fenceMatch && fenceMatch[1][0] === fenceChar) {
        fenceChar = '';
        flushGrouped();
        inParagraph = false;
        hadBlankLine = true;
      }
      continue;
    }
    if (fenceMatch) {
      flushGrouped();
      mode = 'fence';
      fenceChar = fenceMatch[1][0];
      buffer.push(line);
      inParagraph = false;
      continue;
    }
    if (line.trim() === '') {
      flushGrouped();
      inParagraph = false;
      hadBlankLine = true;
      continue;
    }
    if (mode === 'table' || mode === 'blockquote') {
      if ((mode === 'table' && TABLE_ROW_RE.test(line)) || (mode === 'blockquote' && BLOCKQUOTE_RE.test(line))) {
        buffer.push(line);
        continue;
      }
      flushGrouped();
      hadBlankLine = true;
    } else if (mode === 'list') {
      if (LIST_ITEM_RE.test(line)) {
        flushGrouped(true);
        buffer.push(line);
        continue;
      }
      if (INDENTED_CONTINUATION_RE.test(line)) {
        buffer.push(line);
        continue;
      }
      flushGrouped();
      hadBlankLine = true;
    }

    if (HEADING_RE.test(line) || HR_RE.test(line)) {
      units.push({ text: line.trim(), kind: HEADING_RE.test(line) ? 'heading' : 'hr', isProseContinuation: false });
      inParagraph = false;
      hadBlankLine = true;
    } else if (TABLE_ROW_RE.test(line) || BLOCKQUOTE_RE.test(line) || LIST_ITEM_RE.test(line)) {
      mode = TABLE_ROW_RE.test(line) ? 'table' : BLOCKQUOTE_RE.test(line) ? 'blockquote' : 'list';
      buffer.push(line);
      inParagraph = false;
    } else {
      for (const chunk of wrapProseLine(line, wrapWidth)) {
        units.push({ text: chunk, kind: 'prose', isProseContinuation: inParagraph });
        inParagraph = true;
      }
      hadBlankLine = false;
    }
  }

  flushGrouped();
  return units;
}

/** Legacy word-snap cursor helper kept for backwards-compatible callers. */
export function computeRelaxedRevealEnd(currentLen: number, targetLen: number, fullText: string): number {
  if (currentLen >= targetLen) return targetLen;
  const remaining = targetLen - currentLen;
  const rawStep = remaining > 240 ? Math.ceil(remaining / 5) : Math.max(12, Math.ceil(remaining / 3));
  const nextCap = Math.min(targetLen, currentLen + rawStep);
  if (nextCap >= targetLen) return targetLen;

  const nextNl = fullText.indexOf('\n', currentLen);
  if (nextNl !== -1 && nextNl <= nextCap + 18) return Math.min(targetLen, nextNl + 1);

  const lastSpace = fullText.lastIndexOf(' ', nextCap);
  return lastSpace > currentLen + 4 ? lastSpace + 1 : nextCap;
}

/**
 * Buffers incoming tokens and advances along complete newlines or ~80-char
 * wrapped phrase boundaries, with an idle flush (~210-220ms) and calm drain.
 */
export function computeBufferedRevealEnd(
  currentLen: number,
  targetLen: number,
  fullText: string,
  options?: BufferedRevealOptions,
): number {
  if (currentLen >= targetLen) return targetLen;

  const elapsedMs = options?.elapsedMs ?? 0;
  const isDraining = Boolean(options?.isDraining);
  const idleFlushMs = options?.idleFlushMs ?? 210;
  const wrapWidth = options?.wrapWidth ?? 80;
  const remaining = targetLen - currentLen;
  const unitsToAdvance = isDraining
    ? (remaining > 600 ? 3 : remaining > 260 ? 2 : 1)
    : (remaining > 320 ? 3 : remaining > 160 ? 2 : 1);

  let cursor = currentLen;
  let scan = currentLen;
  let advanced = 0;

  while (scan < targetLen && advanced < unitsToAdvance) {
    const nl = fullText.indexOf('\n', scan);
    const lineEnd = nl !== -1 && nl < targetLen ? nl : targetLen;

    if (nl !== -1 && nl < targetLen && fullText.slice(scan, nl).trim() === '') {
      scan = nl + 1;
      continue;
    }

    const lineStart = scan > 0 ? fullText.lastIndexOf('\n', scan - 1) + 1 : 0;
    const lineSlice = fullText.slice(lineStart, lineEnd);
    let offset = 0;
    let wrappedWithinLine = false;

    while (lineSlice.length - offset > wrapWidth) {
      const splitAt = findProseWrapPoint(lineSlice.slice(offset), wrapWidth);
      const absBoundary = lineStart + offset + splitAt;
      offset += splitAt;
      if (absBoundary > cursor) {
        cursor = absBoundary;
        scan = absBoundary;
        advanced++;
        wrappedWithinLine = true;
        break;
      }
    }
    if (wrappedWithinLine) continue;

    if (nl !== -1 && nl < targetLen) {
      cursor = nl + 1;
      scan = nl + 1;
      advanced++;
      continue;
    }
    break;
  }

  if (cursor > currentLen) return cursor;
  return isDraining || elapsedMs >= idleFlushMs ? targetLen : currentLen;
}
