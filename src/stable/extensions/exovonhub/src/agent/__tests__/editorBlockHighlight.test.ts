import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const createdDecorations: Array<{ opts: any; ranges: any[] }> = [];

vi.mock('vscode', () => {
  class MockRange {
    constructor(
      public startLine: number,
      public startChar: number,
      public endLine: number,
      public endChar: number,
    ) {}
  }

  return {
    Range: MockRange,
    ViewColumn: { One: 1 },
    TextEditorRevealType: { InCenter: 2 },
    Uri: { file: (fsPath: string) => ({ fsPath }) },
    workspace: {
      workspaceFolders: [{ uri: { fsPath: os.tmpdir() } }],
      openTextDocument: async (uri: { fsPath: string }) => {
        const lines = fs.readFileSync(uri.fsPath, 'utf8').split('\n');
        return {
          lineCount: lines.length,
          lineAt: (idx: number) => ({ text: lines[idx] ?? '' }),
        };
      },
    },
    window: {
      createTextEditorDecorationType: (opts: any) => {
        const record = { opts, ranges: [] as any[] };
        createdDecorations.push(record);
        return {
          _record: record,
          dispose: vi.fn(),
        };
      },
      onDidChangeTextEditorSelection: () => ({ dispose: vi.fn() }),
      showTextDocument: async (doc: any) => ({
        document: doc,
        revealRange: vi.fn(),
        setDecorations: (decType: any, ranges: any[]) => {
          decType._record.ranges = ranges;
        },
      }),
    },
  };
});

import {
  clearEditorBlockHighlight,
  openAndHighlightEditorBlock,
  parseLineRange,
} from '../editorBlockHighlight';

describe('editorBlockHighlight', () => {
  const tempFiles: string[] = [];

  afterEach(() => {
    clearEditorBlockHighlight();
    createdDecorations.length = 0;
    for (const f of tempFiles.splice(0, tempFiles.length)) {
      fs.rmSync(f, { force: true });
    }
  });

  it('parses span strings, single lines, and reversed bounds cleanly', () => {
    expect(parseLineRange('12-48')).toEqual({ startLine: 12, endLine: 48 });
    expect(parseLineRange('line 7')).toEqual({ startLine: 7, endLine: 7 });
    expect(parseLineRange(undefined, 20, 10)).toEqual({ startLine: 10, endLine: 20 });
    expect(parseLineRange(undefined)).toEqual({ startLine: undefined, endLine: undefined });
  });

  it('draws a single cohesive frame across multi-line blocks instead of per-line boxes', async () => {
    const tmpFile = path.join(os.tmpdir(), `astrolabe-block-${Date.now()}.ts`);
    tempFiles.push(tmpFile);
    fs.writeFileSync(tmpFile, 'line1\nline2\nline3\nline4\nline5\n');

    const ok = await openAndHighlightEditorBlock({
      filePath: tmpFile,
      lineInfo: '2-5',
      isEdit: true,
    });
    expect(ok).toBe(true);
    expect(createdDecorations).toHaveLength(3);

    const [topDec, bottomDec, midDec] = createdDecorations;
    expect(topDec.opts.borderWidth).toBe('1px 0 0 3px');
    expect(midDec.opts.borderWidth).toBe('0 0 0 3px');
    expect(midDec.ranges).toHaveLength(2);
    expect(bottomDec.opts.borderWidth).toBe('0 0 1px 3px');
  });
});
