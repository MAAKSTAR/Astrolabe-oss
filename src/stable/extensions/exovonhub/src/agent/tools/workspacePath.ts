import * as fs from 'fs';
import * as path from 'path';

const OS_ROOT_PREFIXES = new Set([
  'etc',
  'tmp',
  'var',
  'usr',
  'bin',
  'sbin',
  'opt',
  'proc',
  'sys',
  'dev',
  'run',
  'mnt',
  'media',
  'root',
  'boot',
  'lib',
  'lib64',
  'srv',
  'home',
  'users',
  'windows',
  'program files',
  'program files (x86)',
  'system',
  'library',
  'applications',
]);

function trimTrailingSlashes(p: string): string {
  return p.length > 1 ? p.replace(/\/+$/, '') : p;
}

/**
 * Checks safely (without prefix-substring bugs like `/ws` matching `/ws_other`)
 * whether `candidateAbs` resides inside `rootAbs`.
 */
export function isPathInsideRoot(rootAbs: string, candidateAbs: string): boolean {
  const rel = path.relative(path.resolve(rootAbs), path.resolve(candidateAbs));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Normalizes agent-supplied paths so workspace-relative paths, real absolute
 * paths inside `workspaceRoot`, and hallucinated `/workspace/...` sandbox
 * container prefixes resolve inside the active workspace, while real outside OS
 * paths (`/tmp/...`, `/etc/...`, `/home/...`) remain blocked by boundary checks.
 */
export function normalizeWorkspaceAgentPath(
  rawPath: string,
  workspaceRoot: string,
  opts?: { existsOnDisk?: (p: string) => boolean },
): string {
  const existsOnDisk = opts?.existsOnDisk ?? ((p: string) => fs.existsSync(p));
  let cleaned = String(rawPath ?? '').trim();
  if (cleaned.startsWith('file://')) {
    cleaned = cleaned.replace(/^file:\/\//i, '');
    try {
      cleaned = decodeURIComponent(cleaned);
    } catch {
      // keep raw on malformed escapes
    }
    if (/^\/[a-zA-Z]:[/\\]/.test(cleaned)) {
      cleaned = cleaned.slice(1);
    }
  }

  let normalized = cleaned.replace(/\\/g, '/');
  if (normalized === '' || normalized === '.' || normalized === './' || normalized === '/') {
    return '.';
  }
  while (normalized.startsWith('./')) {
    normalized = normalized.slice(2);
  }
  if (normalized === '.exovon-shadow' || normalized === '.exovon-shadow/') {
    return '.';
  }
  if (normalized.startsWith('.exovon-shadow/')) {
    normalized = normalized.slice('.exovon-shadow/'.length);
  }

  const rootResolved = workspaceRoot ? trimTrailingSlashes(path.resolve(workspaceRoot).replace(/\\/g, '/')) : '';
  if (rootResolved) {
    const posixNorm = trimTrailingSlashes(path.posix.normalize(normalized));
    if (posixNorm === rootResolved) {
      return '.';
    }
    if (posixNorm.startsWith(`${rootResolved}/`)) {
      return posixNorm.slice(rootResolved.length + 1) || '.';
    }
  }

  // Remap virtual container `/workspace` paths when the real workspace is elsewhere
  if (rootResolved && rootResolved !== '/workspace') {
    const hasLiteralWorkspaceSubdir = existsOnDisk(path.join(workspaceRoot, 'workspace'));
    if (!hasLiteralWorkspaceSubdir) {
      if (normalized === '/workspace' || normalized === '/workspace/') {
        return '.';
      }
      if (normalized.startsWith('/workspace/')) {
        return normalized.slice('/workspace/'.length).replace(/^\/+/, '') || '.';
      }
    }
  }

  // Treat bare leading `/` (e.g. `/docs/chart.py`, `/script.py`) as workspace-relative
  // ONLY when the first segment is NOT an OS root directory and doesn't exist at `/...`.
  if (normalized.startsWith('/')) {
    const firstSeg = (normalized.slice(1).split('/')[0] || '').toLowerCase();
    if (firstSeg && !OS_ROOT_PREFIXES.has(firstSeg) && !existsOnDisk(normalized)) {
      return normalized.slice(1) || '.';
    }
  }

  return normalized || '.';
}

export function resolveSafeWorkspacePath(
  baseRoot: string,
  normalizedOrRawPath: string,
  workspaceRootForHint: string,
): string {
  const target = path.resolve(baseRoot, normalizedOrRawPath);
  if (!isPathInsideRoot(baseRoot, target)) {
    const hint = workspaceRootForHint
      ? ` Always use a workspace-relative path (e.g. "file.ts") or an absolute path inside "${workspaceRootForHint}".`
      : '';
    throw new Error(`Access Denied: Path "${normalizedOrRawPath}" escapes the workspace root.${hint}`);
  }
  return target;
}

function normalizeSingleGlobToken(rawToken: string, workspaceRoot: string): string {
  const token = rawToken.trim();
  if (!token || token === '.' || token === './' || token === '**/*') return '**/*';
  if (/[*?[{]/.test(token)) {
    const rootNorm = workspaceRoot ? trimTrailingSlashes(path.resolve(workspaceRoot).replace(/\\/g, '/')) : '';
    let glob = token.replace(/\\/g, '/');
    if (rootNorm && glob.startsWith(`${rootNorm}/`)) {
      glob = glob.slice(rootNorm.length + 1);
    } else if (glob.startsWith('/workspace/')) {
      glob = glob.slice('/workspace/'.length);
    }
    glob = glob.replace(/^\.\//, '').replace(/^\/+/, '');
    return glob || '**/*';
  }
  const cleanRel = normalizeWorkspaceAgentPath(token, workspaceRoot);
  if (!cleanRel || cleanRel === '.') return '**/*';
  if (cleanRel.startsWith('/')) return '**/*';
  if (cleanRel.endsWith('/')) return `${cleanRel}**/*`;

  if (workspaceRoot) {
    try {
      const candidate = path.resolve(workspaceRoot, cleanRel);
      if (isPathInsideRoot(workspaceRoot, candidate) && fs.existsSync(candidate)) {
        const stat = fs.statSync(candidate);
        if (stat.isDirectory()) return `${cleanRel}/**/*`;
        if (stat.isFile()) return cleanRel;
      }
    } catch {
      // Ignore stat errors and fall back to filename heuristic
    }
  }

  const base = path.posix.basename(cleanRel);
  const hasExtension = /^[^/]+\.[A-Za-z0-9_-]+$/.test(base) && !base.startsWith('.');
  return hasExtension ? cleanRel : `${cleanRel}/**/*`;
}

export function splitGlobListOutsideBraces(input: string): string[] {
  const parts: string[] = [];
  let current = '';
  let braceDepth = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === '{') braceDepth++;
    else if (ch === '}' && braceDepth > 0) braceDepth--;
    if (ch === ',' && braceDepth === 0) {
      if (current.trim()) parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

export function normalizeSearchIncludePattern(
  includePattern: string | undefined,
  workspaceRoot: string,
): string {
  const raw = String(includePattern || '**/*').trim();
  if (!raw || raw === '.' || raw === './' || raw === '**/*') return '**/*';
  const parts = splitGlobListOutsideBraces(raw);
  if (parts.length <= 1) {
    return normalizeSingleGlobToken(raw, workspaceRoot);
  }
  const normalized = parts.map((p) => normalizeSingleGlobToken(p, workspaceRoot)).filter(Boolean);
  return normalized.length > 0 ? normalized.join(',') : '**/*';
}
