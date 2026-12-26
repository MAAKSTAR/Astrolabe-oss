import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => ({
  workspace: {
    workspaceFolders: [{ uri: { fsPath: '/ws/proj-a' } }],
    asRelativePath: (p: string) => p.replace(/^\/ws\/proj-a\//, ''),
  },
  Uri: {
    file: (fsPath: string) => ({ fsPath }),
    joinPath: (base: { fsPath: string }, rel: string) => ({ fsPath: `${base.fsPath}/${rel}` }),
  },
}));

import {
  extractCandidateSymbols,
  formatBrainContextCard,
  normalizeWorkspaceRelPath,
  resolveEdgeTargetId,
  toScopedSymbolId,
} from '../brainGraphHelpers';
import { fallbackParseFile } from '../GraphIndexer';
import { BrainCoordinator } from '../BrainCoordinator';

function createMemoryBrain(workspaceRoot: string) {
  // Reuse Node's built-in DatabaseSync or better-sqlite3 via a minimal in-memory DB
  const Database = require('better-sqlite3');
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE indexed_files (
      relative_path TEXT PRIMARY KEY,
      mtime INTEGER,
      size INTEGER,
      workspace_path TEXT
    );
    CREATE TABLE symbols (
      id TEXT PRIMARY KEY,
      hash_id INTEGER,
      file_path TEXT,
      name TEXT,
      kind TEXT,
      line_start INTEGER,
      line_end INTEGER,
      content TEXT,
      workspace_path TEXT
    );
    CREATE TABLE edges (
      source_id TEXT,
      target_id TEXT,
      relation_type TEXT,
      file_path TEXT,
      workspace_path TEXT,
      PRIMARY KEY(source_id, target_id, relation_type)
    );
    CREATE TABLE commits (
      hash TEXT,
      branch_name TEXT,
      timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
      symbol_ids JSON
    );
  `);

  const brain = Object.create(BrainCoordinator.prototype) as BrainCoordinator;
  (brain as any).db = db;
  (brain as any).hasVecTable = false;
  (brain as any).dirtyFiles = new Map();
  (brain as any).contextCache = new Map();
  (brain as any).worldVersion = 1;
  (brain as any).currentBranch = 'main';
  (brain as any).getActiveWorkspaceRoot = (explicit?: string) =>
    explicit !== undefined ? explicit : workspaceRoot;
  return { brain, db };
}

describe('brainGraphHelpers', () => {
  it('normalizes workspace-relative POSIX paths cleanly', () => {
    expect(normalizeWorkspaceRelPath('/ws/proj-a/src/app.ts', '/ws/proj-a')).toBe('src/app.ts');
    expect(normalizeWorkspaceRelPath('src\\app.ts', '/ws/proj-a')).toBe('src/app.ts');
    expect(normalizeWorkspaceRelPath('./src/utils.ts', '/ws/proj-a')).toBe('src/utils.ts');
  });

  it('produces identical canonical IDs for symbols.id and edges endpoints', () => {
    const ws = '/ws/proj-a';
    const symId = toScopedSymbolId('/ws/proj-a/src/app.ts:alpha:3', ws);
    const alreadyScoped = toScopedSymbolId('/ws/proj-a::/ws/proj-a/src/app.ts:alpha:3', ws);
    const relId = toScopedSymbolId('src/app.ts:alpha:3', ws);

    expect(symId).toBe('/ws/proj-a::src/app.ts:alpha:3');
    expect(alreadyScoped).toBe(symId);
    expect(relId).toBe(symId);
    expect(toScopedSymbolId('unresolved:helper', ws)).toBe('unresolved:helper');

    const nameMap = new Map([['helper', '/ws/proj-a::src/helper.ts:helper:1']]);
    expect(resolveEdgeTargetId('unresolved:helper', nameMap, ws)).toBe('/ws/proj-a::src/helper.ts:helper:1');
    expect(resolveEdgeTargetId('unresolved:externalFn', nameMap, ws)).toBe('unresolved:externalFn');
  });

  it('extracts candidate symbols from natural-language prompts', () => {
    const syms = extractCandidateSymbols('fix the broken BrainCoordinator impactAnalysis query please');
    expect(syms).toContain('BrainCoordinator');
    expect(syms).toContain('impactAnalysis');
    expect(syms).not.toContain('please');
  });

  it('returns empty string when contextCard payload is empty and caps large payloads', () => {
    expect(
      formatBrainContextCard({ query: 'hello', semanticMatches: [], impactAnalysis: [], recentCommits: [] }),
    ).toBe('');

    const formatted = formatBrainContextCard(
      {
        query: 'auth',
        semanticMatches: [{ symbol: 'refreshToken', file: 'src/auth.ts', contentSnippet: 'x'.repeat(800) }],
        impactAnalysis: [{ name: 'login', file: 'src/auth.ts', relation: 'caller' }],
        recentCommits: [],
      },
      260,
    );
    expect(formatted).toContain('<|BRAIN_CONTEXT|>');
    expect(formatted).toContain('refreshToken');
    expect(formatted).toContain('</|BRAIN_CONTEXT|>');
    expect(formatted.length).toBeLessThan(400);
  });
});

describe('fallbackParseFile', () => {
  it('emits imports and calls edges when exovon-core is unavailable', () => {
    const src = [
      `import { helper } from './helper';`,
      `export function alpha() {`,
      `  const v = helper();`,
      `  return beta(v);`,
      `}`,
      `export function beta(x: number) {`,
      `  return x + 1;`,
      `}`,
    ].join('\n');

    const { symbols, edges } = fallbackParseFile('/ws/proj-a/src/app.ts', src);
    expect(symbols.map((s) => s.name)).toEqual(['alpha', 'beta']);

    expect(edges.some((e) => e.relationType === 'imports' && e.targetId === './helper')).toBe(true);
    expect(
      edges.some(
        (e) =>
          e.relationType === 'calls' &&
          e.sourceId === '/ws/proj-a/src/app.ts:alpha:2' &&
          e.targetId === 'unresolved:helper',
      ),
    ).toBe(true);
    expect(
      edges.some(
        (e) =>
          e.relationType === 'calls' &&
          e.sourceId === '/ws/proj-a/src/app.ts:alpha:2' &&
          e.targetId === 'unresolved:beta',
      ),
    ).toBe(true);
  });
});

describe('BrainCoordinator graph queries & file lifecycle', () => {
  it('traverses both callers and dependencies and isolates by workspace_path', async () => {
    const { brain, db } = createMemoryBrain('/ws/proj-a');

    // Workspace A: callerFn -> targetFn -> depFn
    db.prepare('INSERT INTO symbols VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      '/ws/proj-a::src/a.ts:callerFn:1', 1, 'src/a.ts', 'callerFn', 'function', 1, 5, 'function callerFn() { targetFn(); }', '/ws/proj-a',
    );
    db.prepare('INSERT INTO symbols VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      '/ws/proj-a::src/b.ts:targetFn:1', 2, 'src/b.ts', 'targetFn', 'function', 1, 5, 'function targetFn() { depFn(); }', '/ws/proj-a',
    );
    db.prepare('INSERT INTO symbols VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      '/ws/proj-a::src/c.ts:depFn:1', 3, 'src/c.ts', 'depFn', 'function', 1, 3, 'function depFn() {}', '/ws/proj-a',
    );
    db.prepare('INSERT INTO edges VALUES (?, ?, ?, ?, ?)').run(
      '/ws/proj-a::src/a.ts:callerFn:1', '/ws/proj-a::src/b.ts:targetFn:1', 'calls', 'src/a.ts', '/ws/proj-a',
    );
    db.prepare('INSERT INTO edges VALUES (?, ?, ?, ?, ?)').run(
      '/ws/proj-a::src/b.ts:targetFn:1', 'unresolved:depFn', 'calls', 'src/b.ts', '/ws/proj-a',
    );

    // Workspace B: should NEVER leak into Workspace A queries
    db.prepare('INSERT INTO symbols VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      '/ws/proj-b::src/other.ts:targetFn:1', 4, 'src/other.ts', 'targetFn', 'function', 1, 3, 'function targetFn() {}', '/ws/proj-b',
    );
    db.prepare('INSERT INTO symbols VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      '/ws/proj-b::src/other.ts:leakCaller:5', 5, 'src/other.ts', 'leakCaller', 'function', 5, 7, 'function leakCaller() {}', '/ws/proj-b',
    );
    db.prepare('INSERT INTO edges VALUES (?, ?, ?, ?, ?)').run(
      '/ws/proj-b::src/other.ts:leakCaller:5', '/ws/proj-b::src/other.ts:targetFn:1', 'calls', 'src/other.ts', '/ws/proj-b',
    );

    const impact = await brain.impactAnalysis('targetFn');
    const byName = new Map(impact.map((i) => [i.name, i.relation]));
    expect(byName.get('targetFn')).toBe('root');
    expect(byName.get('callerFn')).toBe('caller');
    expect(byName.get('depFn')).toBe('dependency');
    expect(byName.has('leakCaller')).toBe(false);

    const searchHits = await brain.smartSearch('targetFn');
    expect(searchHits.length).toBe(1);
    expect(searchHits[0].file_path).toBe('src/b.ts');
  });

  it('renames and removes files using indexed_files and edges tables (not dead file_hashes/symbol_links)', () => {
    const { brain, db } = createMemoryBrain('/ws/proj-a');
    db.prepare('INSERT INTO indexed_files VALUES (?, ?, ?, ?)').run('src/old.ts', 100, 50, '/ws/proj-a');
    db.prepare('INSERT INTO symbols VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      '/ws/proj-a::src/old.ts:fn:1', 10, 'src/old.ts', 'fn', 'function', 1, 3, 'function fn() {}', '/ws/proj-a',
    );
    db.prepare('INSERT INTO edges VALUES (?, ?, ?, ?, ?)').run(
      '/ws/proj-a::src/old.ts:fn:1', 'unresolved:x', 'calls', 'src/old.ts', '/ws/proj-a',
    );

    brain.renameFile('/ws/proj-a/src/old.ts', '/ws/proj-a/src/new.ts');
    expect((db.prepare('SELECT relative_path FROM indexed_files').get() as any).relative_path).toBe('src/new.ts');
    expect((db.prepare('SELECT file_path FROM symbols').get() as any).file_path).toBe('src/new.ts');
    expect((db.prepare('SELECT file_path FROM edges').get() as any).file_path).toBe('src/new.ts');

    brain.removeFile('src/new.ts');
    expect((db.prepare('SELECT COUNT(*) as c FROM indexed_files').get() as any).c).toBe(0);
    expect((db.prepare('SELECT COUNT(*) as c FROM symbols').get() as any).c).toBe(0);
    expect((db.prepare('SELECT COUNT(*) as c FROM edges').get() as any).c).toBe(0);
  });

  it('findR3FCanvasFiles works without nonexistent docstring column', () => {
    const { brain, db } = createMemoryBrain('/ws/proj-a');
    db.prepare('INSERT INTO symbols VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      '/ws/proj-a::src/Scene.tsx:Scene:1', 20, 'src/Scene.tsx', 'Scene', 'function', 1, 5, "import { Canvas } from '@react-three/fiber';", '/ws/proj-a',
    );
    db.prepare('INSERT INTO symbols VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      '/ws/proj-b::src/Other.tsx:Other:1', 21, 'src/Other.tsx', 'Other', 'function', 1, 5, "import { Canvas } from '@react-three/fiber';", '/ws/proj-b',
    );
    expect(brain.findR3FCanvasFiles()).toEqual(['src/Scene.tsx']);
  });
});
