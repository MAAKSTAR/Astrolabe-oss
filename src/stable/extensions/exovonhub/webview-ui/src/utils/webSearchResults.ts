export interface WebSearchResultItem {
  title: string;
  url: string;
  host: string;
}

function extractHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, '');
  } catch {
    return rawUrl.replace(/^https?:\/\//i, '').split('/')[0] || rawUrl;
  }
}

function isHttpUrl(url: string): boolean {
  return /^https?:\/\/\S+$/i.test(url.trim());
}

/**
 * Parses web search tool output from Tavily, Firesearch, TinyFish, Exa, DuckDuckGo,
 * JSON arrays, or Markdown links into deduplicated result items.
 */
export function parseWebSearchResults(rawOutput?: string): WebSearchResultItem[] {
  if (!rawOutput || typeof rawOutput !== 'string') return [];
  const trimmed = rawOutput.trim();
  if (!trimmed) return [];

  const seen = new Set<string>();
  const results: WebSearchResultItem[] = [];
  const addResult = (title: string, url: string) => {
    let cleanUrl = url.trim().replace(/[.,;]+$/, '');
    while (cleanUrl.endsWith(')')) {
      const opens = (cleanUrl.match(/\(/g) || []).length;
      const closes = (cleanUrl.match(/\)/g) || []).length;
      if (closes > opens) {
        cleanUrl = cleanUrl.slice(0, -1);
      } else {
        break;
      }
    }
    if (!isHttpUrl(cleanUrl) || seen.has(cleanUrl)) return;
    seen.add(cleanUrl);
    const host = extractHost(cleanUrl);
    const cleanTitle = title.trim() || host;
    results.push({ title: cleanTitle, url: cleanUrl, host });
  };

  // 1. Try JSON payload ({ results | data | result })
  try {
    const parsed = JSON.parse(trimmed);
    const arr = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.results)
        ? parsed.results
        : Array.isArray(parsed?.data)
          ? parsed.data
          : null;
    if (arr) {
      for (const item of arr) {
        if (item && typeof item === 'object' && typeof item.url === 'string') {
          addResult(String(item.title || item.name || ''), item.url);
        }
      }
      if (results.length > 0) return results;
    }
    if (typeof parsed?.result === 'string') {
      return parseWebSearchResults(parsed.result);
    }
  } catch { /* fall through to text parsing */ }

  // 2. Line-by-line text parsing
  const lines = trimmed.split('\n');
  let pendingAbstractTitle = '';
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // DuckDuckGo Abstract (<Source>): ...\nURL: https://...
    const absMatch = line.match(/^Abstract\s*\(([^)]+)\)\s*:/i);
    if (absMatch) {
      pendingAbstractTitle = absMatch[1].trim();
      continue;
    }
    const urlLineMatch = line.match(/^URL:\s*(https?:\/\/\S+)/i);
    if (urlLineMatch) {
      addResult(pendingAbstractTitle || extractHost(urlLineMatch[1]), urlLineMatch[1]);
      pendingAbstractTitle = '';
      continue;
    }

    // Bullet item ending with trailing (https://...) — safely handles parens in title
    const bulletMatch = line.match(/^[-*]\s+(.+)\s+\((https?:\/\/[^()\s]+)\)\s*$/);
    if (bulletMatch) {
      addResult(bulletMatch[1], bulletMatch[2]);
      continue;
    }

    // Markdown [Title](https://...)
    const mdRegex = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g;
    let mdMatch: RegExpExecArray | null;
    while ((mdMatch = mdRegex.exec(line)) !== null) {
      addResult(mdMatch[1], mdMatch[2]);
    }
  }

  return results;
}
