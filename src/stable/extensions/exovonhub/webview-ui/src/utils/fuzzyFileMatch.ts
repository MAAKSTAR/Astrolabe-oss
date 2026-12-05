export interface AtMentionRange {
  start: number;
  end: number;
  query: string;
}

const AT_MENTION_RE = /(?:^|\s)(@[^\s@]*)$/;

export function detectAtMentionQuery(value: string, cursorPos: number): AtMentionRange | null {
  const safeCursor = Math.max(0, Math.min(cursorPos, value.length));
  const beforeCursor = value.slice(0, safeCursor);
  const match = beforeCursor.match(AT_MENTION_RE);
  if (!match) return null;
  const token = match[1];
  const start = safeCursor - token.length;
  return { start, end: safeCursor, query: token.slice(1) };
}

export function applyAtMentionReplacement(
  value: string,
  range: { start: number; end: number },
  insertText = '',
): { nextValue: string; nextCursor: number } {
  const before = value.slice(0, range.start);
  const after = value.slice(range.end);
  if (!insertText) {
    // Strip trailing space if @query was preceded by whitespace and followed by whitespace/EOL
    const trimmedAfter = before.endsWith(' ') && after.startsWith(' ') ? after.slice(1) : after;
    const nextValue = `${before}${trimmedAfter}`;
    return { nextValue, nextCursor: before.length };
  }
  const nextValue = `${before}${insertText}${after}`;
  return { nextValue, nextCursor: before.length + insertText.length };
}

export function scoreWorkspaceFuzzy(query: string, text: string): number {
  const q = query.trim().toLowerCase();
  const target = text.toLowerCase();
  if (!q) return 1;
  if (!target) return 0;

  const base = target.split(/[\\/]/).pop() || target;
  if (base === q) return 1000;
  if (base.startsWith(q)) return 800 - (base.length - q.length);
  const baseIdx = base.indexOf(q);
  if (baseIdx >= 0) return 600 - baseIdx;
  if (target.includes(q)) return 400 - target.indexOf(q);

  let qi = 0;
  let score = 0;
  let prevMatch = -2;
  for (let ti = 0; ti < target.length && qi < q.length; ti++) {
    if (target[ti] === q[qi]) {
      score += prevMatch === ti - 1 ? 12 : 4;
      if (ti === 0 || '/\\._-'.includes(target[ti - 1])) score += 8;
      prevMatch = ti;
      qi++;
    }
  }
  return qi === q.length ? score : 0;
}
