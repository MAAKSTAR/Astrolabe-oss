import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('vscode', () => ({
  workspace: {
    workspaceFolders: [],
  },
}));

import { executeMultiReplaceFiles, normalizeMultiReplaceInput } from '../tools/MultiFileTools';
import { parseLenientJsonArgs } from '../tools/toolArgUtils';

describe('multiReplace edge cases', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exovon-multireplace-edge-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function writeWsFile(rel: string, content: string): string {
    const abs = path.join(tmpDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf-8');
    return abs;
  }

  function makeCtx() {
    return {
      workspaceRoot: tmpDir,
      ensureShadowFile: vi.fn(async () => {}),
      modifiedFiles: new Set<string>(),
    };
  }

  it('inherits outer relativePath when model passes { relativePath, edits: [{ startLine, endLine, ... }] }', async () => {
    const abs = writeWsFile('src/noise.rs', 'fn a() {}\nfn b() {\n  let x = 1;\n}\nfn c() {}');
    const normalized = normalizeMultiReplaceInput({
      relativePath: 'src/noise.rs',
      edits: [{ startLine: 2, endLine: 4, replacementContent: 'fn b() {\n  let x = 42;\n}' }],
    });
    expect(normalized).toEqual([
      {
        relativePath: 'src/noise.rs',
        chunks: [{ startLine: 2, endLine: 4, targetContent: undefined, replacementContent: 'fn b() {\n  let x = 42;\n}' }],
      },
    ]);

    const res = await executeMultiReplaceFiles(makeCtx(), {
      relativePath: 'src/noise.rs',
      edits: [{ startLine: 2, endLine: 4, replacementContent: 'fn b() {\n  let x = 42;\n}' }],
    });
    expect(res).toContain('[OK] "src/noise.rs"');
    expect(fs.readFileSync(abs, 'utf-8')).toContain('let x = 42;');
  });

  it('supports old_str/new_str, lines range strings, and JSON-stringified chunks', async () => {
    const abs = writeWsFile('src/app.ts', 'const a = 1;\nconst b = 2;\nconst c = 3;\nconst d = 4;');
    const res = await executeMultiReplaceFiles(makeCtx(), {
      file: 'src/app.ts',
      chunks: JSON.stringify([
        { lines: '2-3', old_str: 'const b = 2;\nconst c = 3;', new_str: 'const b = 20;\nconst c = 30;' },
      ]),
    });

    expect(res).toContain('[OK] "src/app.ts"');
    expect(fs.readFileSync(abs, 'utf-8')).toBe('const a = 1;\nconst b = 20;\nconst c = 30;\nconst d = 4;');
  });

  it('matches LF targetContent against CRLF files', async () => {
    const abs = writeWsFile('src/win.ts', 'line1\r\nconst target = true;\r\nline3\r\n');
    const res = await executeMultiReplaceFiles(makeCtx(), {
      relativePath: 'src/win.ts',
      chunks: [{ targetContent: 'line1\nconst target = true;', replacementContent: 'line1\nconst target = false;' }],
    });

    expect(res).toContain('[OK] "src/win.ts"');
    expect(fs.readFileSync(abs, 'utf-8')).toContain('const target = false;');
  });

  it('disambiguates repeated blocks using drifted startLine and matches boundary-anchored ranges', async () => {
    const abs = writeWsFile(
      'src/repeat.rs',
      [
        'fn dup() {',
        '    value = 0;',
        '}',
        '// spacer 1',
        '// spacer 2',
        '// spacer 3',
        '// spacer 4',
        '// spacer 5',
        'fn dup() {',
        '    value = 0;',
        '}',
        'fn anchor_test() {',
        '    let alpha =   1;',
        '    let beta = 2;',
        '}',
      ].join('\n'),
    );

    const res = await executeMultiReplaceFiles(makeCtx(), {
      relativePath: 'src/repeat.rs',
      chunks: [
        // Exact line is 9-11; drifted startLine=10 still prefers the second dup() over the first at line 1.
        { startLine: 10, targetContent: 'fn dup() {\n    value = 0;\n}', replacementContent: 'fn dup() {\n    value = 99;\n}' },
        // Middle line slightly differs in whitespace/value, while first and last lines of [12..15] match.
        { startLine: 12, endLine: 15, targetContent: 'fn anchor_test() {\n    let alpha = 999;\n    let beta = 2;\n}', replacementContent: 'fn anchor_test() {\n    let alpha = 10;\n    let beta = 20;\n}' },
      ],
    });

    expect(res).toContain('[OK] "src/repeat.rs"');
    const content = fs.readFileSync(abs, 'utf-8');
    expect(content).toContain('fn dup() {\n    value = 0;\n}');
    expect(content).toContain('fn dup() {\n    value = 99;\n}');
    expect(content).toContain('let alpha = 10;');
  });

  it('repairs truncated JSON containing nested chunks arrays via parseLenientJsonArgs', () => {
    const truncated = '{"relativePath":"src/main.rs","chunks":[{"startLine":10,"endLine":12,"targetContent":"let a = 1;","replacementContent":"let a = 2;"';
    const parsed = parseLenientJsonArgs(truncated);
    expect(parsed.relativePath).toBe('src/main.rs');
    expect(Array.isArray(parsed.chunks)).toBe(true);
    expect(parsed.chunks[0]).toEqual({
      startLine: 10,
      endLine: 12,
      targetContent: 'let a = 1;',
      replacementContent: 'let a = 2;',
    });
  });

  it('accepts searchBlock/replaceBlock aliases in multiReplace chunks and rejects missing replacementContent', async () => {
    const abs = writeWsFile('src/main.rs', 'fn main() {\n    let speed = 1;\n}\n');
    const missing = await executeMultiReplaceFiles(makeCtx(), {
      relativePath: 'src/main.rs',
      chunks: [{ targetContent: 'let speed = 1;' }],
    });
    expect(missing).toContain('missing replacementContent');

    const ok = await executeMultiReplaceFiles(makeCtx(), {
      relativePath: 'src/main.rs',
      chunks: [{ searchBlock: 'let speed = 1;', replaceBlock: 'let speed = 5;' }],
    });
    expect(ok).toContain('[OK] "src/main.rs"');
    expect(fs.readFileSync(abs, 'utf-8')).toContain('let speed = 5;');
  });
});
