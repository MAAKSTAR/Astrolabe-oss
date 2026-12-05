import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export interface AtMentionCandidate {
  label: string;
  relativePath: string;
  fullPath: string;
  isDirectory: boolean;
  source: 'workspace' | 'computer';
}

const WORKSPACE_CACHE_TTL_MS = 5000;
const workspaceFilesCache = new Map<string, { files: string[]; fetchedAt: number }>();

export function clearWorkspaceFileSearchCache(): void {
  workspaceFilesCache.clear();
}

/**
 * Scores a candidate path against a fuzzy query (higher is better, 0 = no match).
 * Rewards basename prefix matches, path segment boundaries, and contiguous runs.
 */
export function fuzzyScoreFile(query: string, candidateText: string): number {
  const q = String(query || '').trim().toLowerCase();
  const target = String(candidateText || '').replace(/\\/g, '/');
  const targetLower = target.toLowerCase();
  if (!q) {
    return 1;
  }

  const baseName = path.posix.basename(targetLower);
  let score = 0;

  if (baseName === q) {
    score += 500;
  } else if (baseName.startsWith(q)) {
    score += 300;
  } else if (baseName.includes(q)) {
    score += 180;
  } else if (targetLower.includes(q)) {
    score += 120;
  }

  let qi = 0;
  let consecutive = 0;
  let matched = false;
  for (let ti = 0; ti < targetLower.length && qi < q.length; ti++) {
    if (targetLower[ti] === q[qi]) {
      consecutive += 1;
      const prev = ti > 0 ? targetLower[ti - 1] : '/';
      const isBoundary = ti === 0 || prev === '/' || prev === '_' || prev === '-' || prev === '.';
      const isCamel = ti > 0 && target[ti] >= 'A' && target[ti] <= 'Z' && target[ti - 1] >= 'a' && target[ti - 1] <= 'z';
      score += 10 + consecutive * 6 + (isBoundary ? 18 : 0) + (isCamel ? 14 : 0);
      if (++qi === q.length) {
        matched = true;
      }
    } else {
      consecutive = 0;
    }
  }

  if (!matched) {
    return 0;
  }
  return Math.max(1, score - Math.min(40, Math.floor(target.length / 4)));
}

function isExplicitComputerPath(query: string): boolean {
  return query.startsWith('/') || query.startsWith('~/') || query === '~' || /^[a-zA-Z]:[/\\]/.test(query);
}

async function listComputerDirectoryCandidates(rawQuery: string): Promise<AtMentionCandidate[]> {
  const expanded = rawQuery === '~' || rawQuery.startsWith('~/')
    ? path.join(os.homedir(), rawQuery.slice(1))
    : rawQuery;

  const endsWithSep = expanded.endsWith('/') || expanded.endsWith('\\') || rawQuery === '~';
  const dirPath = endsWithSep ? expanded : path.dirname(expanded);
  const prefix = endsWithSep ? '' : path.basename(expanded).toLowerCase();

  try {
    const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
    const showHidden = prefix.startsWith('.');
    const filtered = entries
      .filter((entry) => (showHidden || !entry.name.startsWith('.')))
      .filter((entry) => !prefix || entry.name.toLowerCase().startsWith(prefix))
      .sort((a, b) => {
        if (a.isDirectory() !== b.isDirectory()) {
          return a.isDirectory() ? -1 : 1;
        }
        return a.name.localeCompare(b.name);
      })
      .slice(0, 25);

    return filtered.map((entry) => {
      const full = path.join(dirPath, entry.name);
      const displayPath = entry.isDirectory() ? `${full}${path.sep}` : full;
      return {
        label: entry.isDirectory() ? `${entry.name}/` : entry.name,
        relativePath: displayPath,
        fullPath: full,
        isDirectory: entry.isDirectory(),
        source: 'computer' as const,
      };
    });
  } catch {
    return [];
  }
}

export async function searchAtMentionCandidates(
  query: string,
  workspaceRoot: string,
  listWorkspaceFiles: () => Promise<string[]>,
): Promise<AtMentionCandidate[]> {
  const trimmed = String(query || '').trim();
  if (isExplicitComputerPath(trimmed)) {
    return listComputerDirectoryCandidates(trimmed);
  }

  const cacheKey = workspaceRoot || '__default__';
  const now = Date.now();
  const cached = workspaceFilesCache.get(cacheKey);
  let files: string[];
  if (cached && now - cached.fetchedAt < WORKSPACE_CACHE_TTL_MS) {
    files = cached.files;
  } else {
    files = await listWorkspaceFiles();
    workspaceFilesCache.set(cacheKey, { files, fetchedAt: now });
  }

  const scored = files
    .map((rel) => {
      const normalizedRel = rel.replace(/\\/g, '/');
      return {
        rel: normalizedRel,
        score: fuzzyScoreFile(trimmed, normalizedRel),
      };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => {
      if (b.score !== a.score) {
        return b.score - a.score;
      }
      if (a.rel.length !== b.rel.length) {
        return a.rel.length - b.rel.length;
      }
      return a.rel.localeCompare(b.rel);
    })
    .slice(0, 25);

  return scored.map(({ rel }) => ({
    label: path.posix.basename(rel),
    relativePath: rel,
    fullPath: workspaceRoot ? path.join(workspaceRoot, rel) : rel,
    isDirectory: false,
    source: 'workspace' as const,
  }));
}
