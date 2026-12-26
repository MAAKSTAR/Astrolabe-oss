import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockWorkspaceState = vi.hoisted(() => ({ root: '' }));

vi.mock('vscode', () => {
  class MockRelativePattern {
    constructor(public base: unknown, public pattern: string) {}
  }

  return {
    RelativePattern: MockRelativePattern,
    FileType: { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 },
    Uri: { file: (fsPath: string) => ({ fsPath }) },
    workspace: {
      get workspaceFolders() {
        return mockWorkspaceState.root ? [{ uri: { fsPath: mockWorkspaceState.root } }] : [];
      },
      createFileSystemWatcher: () => ({
        onDidChange: vi.fn(),
        onDidCreate: vi.fn(),
        onDidDelete: vi.fn(),
        dispose: vi.fn(),
      }),
      fs: {
        readFile: async (uri: { fsPath: string }) => new Uint8Array(await fs.promises.readFile(uri.fsPath)),
        writeFile: async (uri: { fsPath: string }, content: Uint8Array) => {
          await fs.promises.writeFile(uri.fsPath, content);
        },
      },
    },
  };
});

import { FileSystemTools } from '../tools/FileSystemTools';
import {
  executeMultiReadFiles,
  executeMultiReplaceFiles,
  normalizeMultiReplaceInput,
} from '../tools/MultiFileTools';

describe('MultiFileTools & FileSystemTools', () => {
  let tmpDir = '';
  const instances: FileSystemTools[] = [];

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'astrolabe-multifile-'));
    mockWorkspaceState.root = tmpDir;
  });

  afterEach(() => {
    for (const inst of instances.splice(0, instances.length)) {
      inst.dispose();
    }
    mockWorkspaceState.root = '';
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      tmpDir = '';
    }
  });

  function writeWsFile(relPath: string, content: string): string {
    const abs = path.join(tmpDir, relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
    return abs;
  }

  function readWsFile(relPath: string): string {
    return fs.readFileSync(path.join(tmpDir, relPath), 'utf8');
  }

  describe('executeMultiReadFiles', () => {
    it('reads string arrays and ranged objects with 1-indexed line numbers', async () => {
      writeWsFile('src/a.ts', 'const a1 = 1;\nconst a2 = 2;\nconst a3 = 3;');
      writeWsFile('src/b.ts', 'line1\nline2\nline3\nline4\nline5');
      const onFileRead = vi.fn();

      const out1 = await executeMultiReadFiles({ workspaceRoot: tmpDir, onFileRead }, ['src/a.ts', 'src/b.ts']);
      expect(out1).toContain('=== src/a.ts (lines 1-3 of 3) ===');
      expect(out1).toContain('   1 | const a1 = 1;');
      expect(out1).toContain('=== src/b.ts (lines 1-5 of 5) ===');
      expect(onFileRead).toHaveBeenCalledTimes(2);
      expect(onFileRead).toHaveBeenNthCalledWith(1, 'src/a.ts', 1, 3);

      const out2 = await executeMultiReadFiles(
        { workspaceRoot: tmpDir },
        { files: [{ relativePath: 'src/b.ts', startLine: 2, endLine: 4 }] },
      );
      expect(out2).toContain('=== src/b.ts (lines 2-4 of 5) ===');
      expect(out2).toContain('   2 | line2');
      expect(out2).toContain('   4 | line4');
      expect(out2).not.toContain('   1 | line1');
      expect(out2).not.toContain('   5 | line5');
    });

    it('isolates missing, directory, and outside-workspace errors without aborting remaining reads', async () => {
      writeWsFile('ok.ts', 'export const ok = true;');
      fs.mkdirSync(path.join(tmpDir, 'subdir'));
      const onFileRead = vi.fn();

      const out = await executeMultiReadFiles(
        { workspaceRoot: tmpDir, onFileRead },
        [
          { path: 'missing.ts' },
          { file: '../outside.txt' },
          { relativePath: 'subdir' },
          { relativePath: 'ok.ts' },
        ],
      );

      expect(out).toContain('=== missing.ts (ERROR) ===');
      expect(out).toContain('File not found: "missing.ts".');
      expect(out).toContain('=== ../outside.txt (ERROR) ===');
      expect(out).toContain('Access Denied');
      expect(out).toContain('=== subdir (ERROR) ===');
      expect(out).toContain('is a directory');
      expect(out).toContain('=== ok.ts (lines 1-1 of 1) ===');
      expect(out).toContain('   1 | export const ok = true;');
      expect(onFileRead).toHaveBeenCalledTimes(1);
      expect(onFileRead).toHaveBeenCalledWith('ok.ts', 1, 1);
    });

    it('caps large unbounded reads by line count and byte limit with truncation hint', async () => {
      const manyLines = Array.from({ length: 300 }, (_, i) => `const line${i + 1} = ${i + 1};`).join('\n');
      writeWsFile('big.ts', manyLines);

      const outDefault = await executeMultiReadFiles({ workspaceRoot: tmpDir }, ['big.ts']);
      expect(outDefault).toContain('=== big.ts (lines 1-250 of 300) ===');
      expect(outDefault).toContain('Pass startLine=251 to read more.');
      expect(outDefault).not.toContain('line251');

      writeWsFile('dense.txt', Array.from({ length: 40 }, () => 'x'.repeat(120)).join('\n'));
      const outBytes = await executeMultiReadFiles(
        { workspaceRoot: tmpDir },
        ['dense.txt'],
        { maxLinesPerFile: 100, maxBytesPerFile: 500 },
      );
      expect(outBytes).toContain('=== dense.txt (lines 1-4 of 40) ===');
      expect(outBytes).toContain('Pass startLine=5 to read more.');
    });
  });

  describe('normalizeMultiReplaceInput & executeMultiReplaceFiles', () => {
    it('normalizes lenient LLM argument shapes', () => {
      expect(
        normalizeMultiReplaceInput('a.ts', [{ startLine: 1, endLine: 2, replacementContent: 'x' }]),
      ).toEqual([{ relativePath: 'a.ts', chunks: [{ startLine: 1, endLine: 2, targetContent: undefined, replacementContent: 'x' }] }]);

      const fromReplacementChunks = normalizeMultiReplaceInput({
        file: 'b.ts',
        replacementChunks: [{ searchBlock: 'old', replaceBlock: 'new' }],
      });
      expect(fromReplacementChunks).toEqual([
        { relativePath: 'b.ts', chunks: [{ startLine: undefined, endLine: undefined, targetContent: 'old', replacementContent: 'new' }] },
      ]);

      const fromChanges = normalizeMultiReplaceInput({
        changes: [{ path: 'c.ts', start_line: 3, end_line: 4, newContent: 'updated' }],
      });
      expect(fromChanges).toHaveLength(1);
      expect(fromChanges[0].relativePath).toBe('c.ts');
      expect(fromChanges[0].chunks[0]).toMatchObject({ startLine: 3, endLine: 4, replacementContent: 'updated' });
    });

    it('edits 3 files and preserves bottom-to-top offsets for non-adjacent chunks in the same file', async () => {
      writeWsFile('f1.ts', ['l1', 'l2', 'l3', 'l4', 'l5', 'l6', 'l7', 'l8'].join('\n'));
      writeWsFile('f2.ts', 'function greet() {\n  const msg = "hi";\n  return msg;\n}');
      writeWsFile('f3.ts', 'export const v = 1;');

      const modifiedFiles = new Set<string>();
      const ensureShadowFile = vi.fn(async () => {});
      const onFileEdited = vi.fn();
      const diagnosticsService = {
        getDiagnosticsForFile: vi.fn((rel: string) => `\n[IDE Diagnostics: Clean for ${rel}]`),
      };

      const res = await executeMultiReplaceFiles(
        {
          workspaceRoot: tmpDir,
          ensureShadowFile,
          modifiedFiles,
          diagnosticsService,
          onFileEdited,
        },
        {
          edits: [
            {
              relativePath: 'f1.ts',
              chunks: [
                // Top chunk expands 1 line -> 3 lines; bottom chunk at line 7 must still hit original l7!
                { startLine: 2, endLine: 2, replacementContent: 'l2a\nl2b\nl2c' },
                { startLine: 7, endLine: 7, replacementContent: 'l7-updated' },
              ],
            },
            {
              path: 'f2.ts',
              searchBlock: 'const msg = "hi";\nreturn msg;',
              replaceBlock: '  const msg = "hello";\n  return msg.toUpperCase();',
            },
            {
              file: 'f3.ts',
              startLine: 1,
              endLine: 1,
              replacementContent: 'export const v = 2;',
            },
          ],
        },
      );

      expect(res).toContain('Successfully updated 3 file(s)');
      expect(res).toContain('[IDE Diagnostics: Clean for f1.ts]');
      expect(readWsFile('f1.ts')).toBe(['l1', 'l2a', 'l2b', 'l2c', 'l3', 'l4', 'l5', 'l6', 'l7-updated', 'l8'].join('\n'));
      expect(readWsFile('f2.ts')).toBe('function greet() {\n  const msg = "hello";\n  return msg.toUpperCase();\n}');
      expect(readWsFile('f3.ts')).toBe('export const v = 2;');
      expect(ensureShadowFile).toHaveBeenCalledTimes(3);
      expect(Array.from(modifiedFiles).sort()).toEqual(['f1.ts', 'f2.ts', 'f3.ts']);
      expect(onFileEdited).toHaveBeenCalledTimes(3);
    });

    it('rolls back atomically per file on overlapping, out-of-bounds, or non-unique chunks', async () => {
      const origA = 'a1\na2\na3\na4\na5';
      const origB = 'dup\nmid\ndup';
      const origC = 'c1\nc2';
      writeWsFile('overlap.ts', origA);
      writeWsFile('nonunique.ts', origB);
      writeWsFile('valid.ts', origC);

      const ensureShadowFile = vi.fn(async () => {});
      const res = await executeMultiReplaceFiles(
        { workspaceRoot: tmpDir, ensureShadowFile },
        [
          {
            relativePath: 'overlap.ts',
            chunks: [
              { startLine: 1, endLine: 3, replacementContent: 'x' },
              { startLine: 3, endLine: 4, replacementContent: 'y' },
            ],
          },
          {
            relativePath: 'nonunique.ts',
            targetContent: 'dup',
            replacementContent: 'unique',
          },
          {
            relativePath: 'valid.ts',
            startLine: 2,
            endLine: 2,
            replacementContent: 'c2-new',
          },
        ],
      );

      expect(res).toContain('Partial success in multiReplaceFiles (1 succeeded, 2 failed)');
      expect(res).toContain('Overlapping edits detected');
      expect(res).toContain('Target content is not unique');
      expect(readWsFile('overlap.ts')).toBe(origA);
      expect(readWsFile('nonunique.ts')).toBe(origB);
      expect(readWsFile('valid.ts')).toBe('c1\nc2-new');
      expect(ensureShadowFile).toHaveBeenCalledTimes(1);
      expect(ensureShadowFile).toHaveBeenCalledWith('valid.ts');
    });
  });

  describe('FileSystemTools integration & backwards compatibility', () => {
    it('supports multiReadFiles, multiReplaceFiles, and both positional & multi-chunk multiReplaceFileContent', async () => {
      writeWsFile('one.ts', '1\n2\n3\n4\n5');
      writeWsFile('two.ts', 'alpha\nbeta\ngamma');

      const fsTools = new FileSystemTools();
      instances.push(fsTools);

      const readRes = await fsTools.multiReadFiles(['one.ts', { relativePath: 'two.ts', startLine: 2, endLine: 3 }]);
      expect(readRes).toContain('=== one.ts (lines 1-5 of 5) ===');
      expect(readRes).toContain('=== two.ts (lines 2-3 of 3) ===');

      // Positional 4-arg backwards compatibility
      const singleRes = await fsTools.multiReplaceFileContent('two.ts', 2, 2, 'BETA');
      expect(singleRes).toContain('Successfully modified lines 2-2 of file: "two.ts"');
      expect(readWsFile('two.ts')).toBe('alpha\nBETA\ngamma');

      // Multi-chunk overload via multiReplaceFileContent(relativePath, chunks)
      const chunkRes = await fsTools.multiReplaceFileContent('one.ts', [
        { startLine: 1, endLine: 1, replacementContent: 'ONE-A\nONE-B' },
        { startLine: 4, endLine: 5, replacementContent: 'FOUR-FIVE' },
      ]);
      expect(chunkRes).toContain('Successfully updated 1 file(s)');
      expect(readWsFile('one.ts')).toBe('ONE-A\nONE-B\n2\n3\nFOUR-FIVE');

      // Batch multiReplaceFiles
      const batchRes = await fsTools.multiReplaceFiles([
        { relativePath: 'one.ts', startLine: 3, endLine: 3, replacementContent: 'TWO' },
        { relativePath: 'two.ts', targetContent: 'gamma', replacementContent: 'GAMMA' },
      ]);
      expect(batchRes).toContain('Successfully updated 2 file(s)');
      expect(readWsFile('one.ts')).toBe('ONE-A\nONE-B\nTWO\n3\nFOUR-FIVE');
      expect(readWsFile('two.ts')).toBe('alpha\nBETA\nGAMMA');
      expect(fsTools.getTouchedFiles().modified.sort()).toEqual(['one.ts', 'two.ts']);
    });
  });
});
