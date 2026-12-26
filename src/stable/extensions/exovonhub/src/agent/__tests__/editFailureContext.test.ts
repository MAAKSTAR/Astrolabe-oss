import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('vscode', () => ({
  workspace: {
    workspaceFolders: [],
  },
}));

import { executeMultiReplaceFiles } from '../tools/MultiFileTools';
import { buildEditFailureSnippet } from '../tools/editFailureContext';

describe('editFailureContext & self-healing failed edits', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exovon-edit-ctx-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('returns compact 1-indexed line snippets when multiReplaceFiles misses targetContent near startLine', async () => {
    const abs = path.join(tmpDir, 'src', 'game.rs');
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(
      abs,
      [
        'fn init() {}',
        'fn spawn_player() {',
        '    let speed = 5.0;',
        '    let jump = 9.2;',
        '    println!("ready");',
        '}',
        'fn tick() {}',
      ].join('\n'),
      'utf-8',
    );

    const out = await executeMultiReplaceFiles(
      { workspaceRoot: tmpDir, modifiedFiles: new Set<string>() },
      {
        relativePath: 'src/game.rs',
        chunks: [
          {
            startLine: 2,
            endLine: 5,
            targetContent: '    let speed = 4.0;\n    let wrong_name = 1;',
            replacementContent: '    let speed = 6.0;',
          },
        ],
      },
    );

    expect(out).toContain('Could not locate targetContent');
    expect(out).toContain('3 |     let speed = 5.0;');
    expect(out).toContain('4 |     let jump = 9.2;');
    expect(out).toContain('without re-reading the file');
  });

  it('lists exact matching start lines when targetContent matches multiple places', async () => {
    const abs = path.join(tmpDir, 'dup.ts');
    fs.writeFileSync(
      abs,
      [
        'function a() {',
        '  return 1;',
        '}',
        'function b() {',
        '  return 1;',
        '}',
      ].join('\n'),
      'utf-8',
    );

    const out = await executeMultiReplaceFiles(
      { workspaceRoot: tmpDir, modifiedFiles: new Set<string>() },
      {
        relativePath: 'dup.ts',
        chunks: [{ targetContent: '  return 1;\n}', replacementContent: '  return 2;\n}' }],
      },
    );

    expect(out).toContain('not unique');
    expect(out).toContain('line(s): 2, 5');
  });

  it('caps snippet character output strictly within context limits', () => {
    const longLines = Array.from({ length: 100 }, (_, i) => `const v${i + 1} = "${'a'.repeat(300)}";`);
    const snippet = buildEditFailureSnippet(longLines, {
      relativePath: 'wide.ts',
      startLine: 10,
      endLine: 30,
    });
    expect(snippet.length).toBeLessThan(1500);
    expect(snippet).toContain('7 |');
  });
});
