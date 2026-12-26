import * as childProcess from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { normalizeSearchIncludePattern, splitGlobListOutsideBraces } from './workspacePath';

export interface GrepMatch {
  file: string;
  line: number;
  content: string;
}

const SKIPPED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'out',
  '.exovon-shadow',
  '.next',
  'target',
]);

const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.tiff',
  '.pdf', '.zip', '.tar', '.gz', '.bz2', '.xz', '.7z', '.rar',
  '.woff', '.woff2', '.ttf', '.otf', '.eot',
  '.mp3', '.mp4', '.wav', '.ogg', '.webm', '.avi', '.mov',
  '.exe', '.dll', '.so', '.dylib', '.bin', '.dat', '.node', '.wasm', '.asar',
  '.pyc', '.class', '.jar', '.o', '.a', '.lib', '.pdb', '.sqlite', '.db',
]);

const MAX_FALLBACK_FILE_BYTES = 2 * 1024 * 1024;
const MAX_LINE_PREVIEW_CHARS = 500;
const RG_MAX_BUFFER_BYTES = 8 * 1024 * 1024;

function truncateLine(line: string): string {
  const trimmed = line.trim();
  return trimmed.length > MAX_LINE_PREVIEW_CHARS
    ? `${trimmed.slice(0, MAX_LINE_PREVIEW_CHARS)}...`
    : trimmed;
}

/**
 * Resolves the bundled VS Code / Astrolabe ripgrep binary path, falling back
 * to `rg` on PATH when running outside Electron/IDE host.
 */
export function resolveRipgrepBinary(appRoot?: string): string {
  const exeName = process.platform === 'win32' ? 'rg.exe' : 'rg';
  const archFolder =
    process.platform === 'win32'
      ? `win-${process.arch}`
      : process.platform === 'darwin'
        ? `darwin-${process.arch}`
        : `linux-${process.arch}`;

  const resourcesPath = (process as { resourcesPath?: string }).resourcesPath;
  const execDir = process.execPath ? path.dirname(process.execPath) : undefined;
  const homeDir = process.env.HOME || process.env.USERPROFILE;
  const roots = Array.from(
    new Set(
      [
        appRoot,
        resourcesPath ? path.join(resourcesPath, 'app') : undefined,
        resourcesPath,
        execDir ? path.join(execDir, 'resources', 'app') : undefined,
        execDir,
        homeDir ? path.join(homeDir, '.local', 'share', 'astrolabe', 'resources', 'app') : undefined,
      ].filter((r): r is string => Boolean(r && r.trim())),
    ),
  );

  for (const root of roots) {
    const candidates = [
      path.join(root, 'node_modules.asar.unpacked', '@vscode', 'ripgrep-universal', 'bin', archFolder, exeName),
      path.join(root, 'node_modules', '@vscode', 'ripgrep-universal', 'bin', archFolder, exeName),
      path.join(root, 'node_modules.asar.unpacked', '@vscode', 'ripgrep', 'bin', exeName),
      path.join(root, 'node_modules', '@vscode', 'ripgrep', 'bin', exeName),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
  }

  const pathEnv = process.env.PATH || '';
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, exeName);
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // Ignore inaccessible PATH entry
    }
  }

  try {
    const locator = process.platform === 'win32' ? 'where' : 'which';
    const res = childProcess.spawnSync(locator, [exeName], { encoding: 'utf-8', timeout: 2000 });
    const firstLine = (res.stdout || '').split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    if (res.status === 0 && firstLine && fs.existsSync(firstLine)) {
      return firstLine;
    }
  } catch {
    // Ignore PATH lookup errors
  }

  return 'rg';
}

export function buildRgGlobs(includePattern: string | undefined, workspaceRoot: string): string[] {
  const raw = String(includePattern || '').trim();
  if (!raw || raw === '.' || raw === './' || raw === '**/*') {
    return [];
  }
  const normalized = normalizeSearchIncludePattern(raw, workspaceRoot);
  if (!normalized || normalized === '**/*') {
    return [];
  }
  const parts = splitGlobListOutsideBraces(normalized)
    .map((p) => p.trim())
    .filter((p) => Boolean(p) && p !== '**/*');
  return Array.from(new Set(parts));
}

function globPatternToRegexBody(pattern: string): string {
  let out = '';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') {
          out += '(?:.+/)?';
          i += 2;
        } else {
          out += '.*';
          i += 1;
        }
      } else {
        out += '[^/]*';
      }
    } else if (ch === '?') {
      out += '[^/]';
    } else if (ch === '{') {
      const closeIdx = pattern.indexOf('}', i + 1);
      if (closeIdx !== -1) {
        const inner = pattern.slice(i + 1, closeIdx);
        const branches = splitGlobListOutsideBraces(inner).map((b) => globPatternToRegexBody(b));
        out += `(?:${branches.join('|')})`;
        i = closeIdx;
      } else {
        out += '\\{';
      }
    } else if (ch === '[') {
      const closeIdx = pattern.indexOf(']', i + 1);
      if (closeIdx !== -1) {
        let inner = pattern.slice(i + 1, closeIdx);
        if (inner.startsWith('!')) inner = `^${inner.slice(1)}`;
        out += `[${inner}]`;
        i = closeIdx;
      } else {
        out += '\\[';
      }
    } else if ('.+^$()|\\'.includes(ch)) {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
  }
  return out;
}

function compileGlobMatcher(glob: string): (relPosix: string, baseName: string) => boolean {
  const clean = glob.replace(/^\.\//, '').replace(/^\/+/, '');
  const matchFullPath = clean.includes('/');
  const regex = new RegExp(`^${globPatternToRegexBody(clean)}$`, 'i');
  return (relPosix, baseName) => regex.test(matchFullPath ? relPosix : baseName);
}

/**
 * Runs ripgrep JSON search cleanly, treating exit status 1 ("no matches")
 * as an empty array rather than throwing an exception into fallback.
 */
export function runRipgrepSearch(params: {
  query: string;
  workspaceRoot: string;
  includePattern?: string;
  appRoot?: string;
  maxResults?: number;
}): GrepMatch[] {
  const maxResults = params.maxResults ?? 50;
  const rgBin = resolveRipgrepBinary(params.appRoot);
  const baseArgs = [
    '--json',
    '--line-number',
    '--ignore-case',
    '--max-count',
    String(maxResults),
    '--max-columns',
    '500',
    '--max-columns-preview',
    '--glob',
    '!node_modules',
    '--glob',
    '!.git',
    '--glob',
    '!dist',
    '--glob',
    '!out',
    '--glob',
    '!.exovon-shadow',
    '--glob',
    '!.next',
    '--glob',
    '!target',
  ];

  for (const glob of buildRgGlobs(params.includePattern, params.workspaceRoot)) {
    baseArgs.push('--glob', glob);
  }

  const spawnOpts: childProcess.SpawnSyncOptionsWithStringEncoding = {
    cwd: params.workspaceRoot,
    timeout: 12000,
    maxBuffer: RG_MAX_BUFFER_BYTES,
    encoding: 'utf-8',
  };

  let proc = childProcess.spawnSync(rgBin, [...baseArgs, '--', params.query, '.'], spawnOpts);
  if (proc.error) {
    throw proc.error;
  }

  if (proc.status === 2 && /regex parse error/i.test(proc.stderr || '')) {
    proc = childProcess.spawnSync(
      rgBin,
      [...baseArgs, '--fixed-strings', '--', params.query, '.'],
      spawnOpts,
    );
    if (proc.error) {
      throw proc.error;
    }
  }

  // ripgrep exits 0 on matches, 1 on zero matches, 2 on error
  if (proc.status === 1) {
    return [];
  }
  if (proc.status !== 0 && !proc.stdout) {
    throw new Error(proc.stderr?.trim() || `ripgrep failed with exit code ${proc.status}`);
  }

  const results: GrepMatch[] = [];
  for (const line of (proc.stdout || '').split('\n')) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed.type === 'match' && parsed.data) {
        const rawPath = String(parsed.data.path?.text || '');
        const absPath = path.resolve(params.workspaceRoot, rawPath);
        const filePath = path.relative(params.workspaceRoot, absPath).replace(/\\/g, '/');
        results.push({
          file: filePath,
          line: parsed.data.line_number,
          content: truncateLine(String(parsed.data.lines?.text || '')),
        });
        if (results.length >= maxResults) break;
      }
    } catch {
      // Ignore malformed JSON event line
    }
  }

  return results;
}

/**
 * Regex-aware line matcher used when ripgrep binary is unavailable.
 */
export function matchLinesFallback(
  content: string,
  query: string,
  relativeFile: string,
  limit = 50,
): GrepMatch[] {
  if (!content || !query) return [];
  let regex: RegExp | null = null;
  try {
    regex = new RegExp(query, 'i');
  } catch {
    regex = null;
  }
  const needleLower = query.toLowerCase();
  const lines = content.split('\n');
  const matches: GrepMatch[] = [];

  for (let i = 0; i < lines.length; i++) {
    const lineText = lines[i];
    const hit = regex ? regex.test(lineText) : lineText.toLowerCase().includes(needleLower);
    if (hit) {
      matches.push({
        file: relativeFile,
        line: i + 1,
        content: truncateLine(lineText),
      });
      if (matches.length >= limit) break;
    }
  }
  return matches;
}

/**
 * Fast Node recursive filesystem search fallback when ripgrep cannot run.
 * Skips heavy build/vendor dirs, binary/media files, and files > 2MB.
 */
export function fallbackNodeGrepSearch(params: {
  query: string;
  workspaceRoot: string;
  includePattern?: string;
  maxResults?: number;
}): GrepMatch[] {
  const maxResults = params.maxResults ?? 50;
  if (!params.workspaceRoot || !params.query || maxResults <= 0) {
    return [];
  }

  const globs = buildRgGlobs(params.includePattern, params.workspaceRoot);
  const matchers = globs.map(compileGlobMatcher);
  const results: GrepMatch[] = [];
  const stack: string[] = [params.workspaceRoot];

  while (stack.length > 0 && results.length < maxResults) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (results.length >= maxResults) break;
      const fullPath = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.has(entry.name)) {
          stack.push(fullPath);
        }
        continue;
      }
      if (!entry.isFile()) continue;

      const ext = path.extname(entry.name).toLowerCase();
      if (BINARY_EXTENSIONS.has(ext)) continue;

      const relPosix = path.relative(params.workspaceRoot, fullPath).replace(/\\/g, '/');
      if (matchers.length > 0 && !matchers.some((m) => m(relPosix, entry.name))) {
        continue;
      }

      try {
        const stat = fs.statSync(fullPath);
        if (stat.size > MAX_FALLBACK_FILE_BYTES) continue;
        const buf = fs.readFileSync(fullPath);
        const sampleLen = Math.min(buf.length, 8192);
        if (buf.subarray(0, sampleLen).includes(0)) continue;
        const text = buf.toString('utf-8');
        const remaining = maxResults - results.length;
        results.push(...matchLinesFallback(text, params.query, relPosix, remaining));
      } catch {
        // Ignore unreadable files
      }
    }
  }

  return results;
}
