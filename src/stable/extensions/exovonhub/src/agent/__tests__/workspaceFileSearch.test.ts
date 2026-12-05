import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  clearWorkspaceFileSearchCache,
  fuzzyScoreFile,
  searchAtMentionCandidates,
} from '../workspaceFileSearch';

describe('workspaceFileSearch', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    clearWorkspaceFileSearchCache();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ranks fuzzy workspace filenames accurately (chsc -> ChatScreen.tsx)', async () => {
    expect(fuzzyScoreFile('chsc', 'webview-ui/src/components/ChatScreen.tsx')).toBeGreaterThan(0);

    const results = await searchAtMentionCandidates('chsc', '/ws', async () => [
      'src/App.tsx',
      'webview-ui/src/components/ChatScreen.tsx',
      'src/agent/AgentOrchestrator.ts',
    ]);

    expect(results.length).toBeGreaterThanOrEqual(1);
    expect(results[0]).toMatchObject({
      label: 'ChatScreen.tsx',
      relativePath: 'webview-ui/src/components/ChatScreen.tsx',
      source: 'workspace',
    });
  });

  it('lists computer directories and files for explicit / paths', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exovon-at-'));
    tempDirs.push(dir);
    fs.mkdirSync(path.join(dir, 'subdir'));
    fs.writeFileSync(path.join(dir, 'alpha.ts'), '');
    fs.writeFileSync(path.join(dir, 'beta.ts'), '');

    const all = await searchAtMentionCandidates(`${dir}/`, '/ws', async () => []);
    expect(all.map((i) => i.label)).toEqual(['subdir/', 'alpha.ts', 'beta.ts']);
    expect(all[0].isDirectory).toBe(true);
    expect(all[0].source).toBe('computer');

    const filtered = await searchAtMentionCandidates(`${dir}/al`, '/ws', async () => []);
    expect(filtered.map((i) => i.label)).toEqual(['alpha.ts']);
  });
});
