function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatUtcOffset(now: Date): string {
  const totalMinutes = -now.getTimezoneOffset();
  const sign = totalMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(totalMinutes);
  const hh = pad2(Math.floor(abs / 60));
  const mm = pad2(abs % 60);
  return `UTC${sign}${hh}:${mm}`;
}

function getTimezoneLabel(now: Date): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz) return `${tz} (${formatUtcOffset(now)})`;
  } catch {
    // fallback below
  }
  return formatUtcOffset(now);
}

/**
 * Daily-stable date block for the system prompt so models know the current
 * year/date without invalidating the KV cache every minute.
 */
export function buildSystemDateContext(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = pad2(now.getMonth() + 1);
  const day = pad2(now.getDate());
  const weekday = now.toLocaleDateString('en-US', { weekday: 'long' });
  const tz = getTimezoneLabel(now);
  return `\n\n<|CURRENT_DATE|>\nCurrent Local Date: ${year}-${month}-${day} (${weekday})\nTimezone: ${tz}\nTreat this as the authoritative current date rather than your training cutoff.\n</|CURRENT_DATE|>\n`;
}

/**
 * Exact live local timestamp attached to the active user turn.
 */
export function buildLiveDateTimeLine(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = pad2(now.getMonth() + 1);
  const day = pad2(now.getDate());
  const hh = pad2(now.getHours());
  const mm = pad2(now.getMinutes());
  const ss = pad2(now.getSeconds());
  return `Current Local Date & Time: ${year}-${month}-${day} ${hh}:${mm}:${ss} (${getTimezoneLabel(now)})`;
}
