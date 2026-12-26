import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => ({
  workspaceRoot: '',
  docs: new Map<string, any>(),
  editors: [] as any[],
  showCalls: [] as Array<{ fsPath: string; options: any }>,
  decorations: [] as Array<{ opts: any; ranges: any[]; disposed: boolean }>,
  appliedEdits: [] as Array<{ fsPath: string; startLine: number; startChar: number; text: string }>,
  activeTextEditor: undefined as any,
  visibleTextEditors: [] as any[],
  tabGroupsAll: [] as any[],
}));

function offsetAt(text: string, line: number, char: number): number {
  const lines = text.split('\n');
  let offset = 0;
  for (let i = 0; i < line && i < lines.length; i++) {
    offset += lines[i].length + 1;
  }
  return offset + Math.min(char, (lines[line] ?? '').length);
}

vi.mock('vscode', () => {
  class MockRange {
    constructor(
      public startLine: number,
      public startChar: number,
      public endLine: number,
      public endChar: number,
    ) {}
  }

  class MockWorkspaceEdit {
    public ops: Array<{ uri: { fsPath: string }; range: MockRange; text: string }> = [];
    replace(uri: { fsPath: string }, range: MockRange, text: string) {
      this.ops.push({ uri, range, text });
    }
  }

  return {
    Range: MockRange,
    WorkspaceEdit: MockWorkspaceEdit,
    ViewColumn: { One: 1, Two: 2, Three: 3 },
    TextEditorRevealType: { InCenter: 2, InCenterIfOutsideViewport: 3 },
    Uri: { file: (fsPath: string) => ({ fsPath }) },
    workspace: {
      get workspaceFolders() {
        return mockState.workspaceRoot ? [{ uri: { fsPath: mockState.workspaceRoot } }] : [];
      },
      get textDocuments() {
        return Array.from(mockState.docs.values());
      },
      openTextDocument: async (uri: { fsPath: string }) => {
        let doc = mockState.docs.get(uri.fsPath);
        if (!doc) {
          let content = fs.existsSync(uri.fsPath) ? fs.readFileSync(uri.fsPath, 'utf8') : '';
          doc = {
            uri,
            isDirty: false,
            getText: () => content,
            _setText: (next: string) => { content = next; },
            get lineCount() { return content.split('\n').length; },
            lineAt: (idx: number) => ({ text: content.split('\n')[idx] ?? '' }),
            save: async () => {
              fs.writeFileSync(uri.fsPath, content, 'utf8');
              doc.isDirty = false;
              return true;
            },
          };
          mockState.docs.set(uri.fsPath, doc);
        }
        return doc;
      },
      applyEdit: async (edit: MockWorkspaceEdit) => {
        for (const op of edit.ops) {
          const doc = mockState.docs.get(op.uri.fsPath);
          if (!doc) return false;
          mockState.appliedEdits.push({
            fsPath: op.uri.fsPath,
            startLine: op.range.startLine,
            startChar: op.range.startChar,
            text: op.text,
          });
          const prev = doc.getText();
          const start = offsetAt(prev, op.range.startLine, op.range.startChar);
          const end = offsetAt(prev, op.range.endLine, op.range.endChar);
          doc._setText(prev.slice(0, start) + op.text + prev.slice(end));
          doc.isDirty = true;
        }
        return true;
      },
    },
    window: {
      get activeTextEditor() { return mockState.activeTextEditor; },
      get visibleTextEditors() { return mockState.visibleTextEditors; },
      get tabGroups() { return { all: mockState.tabGroupsAll }; },
      createTextEditorDecorationType: (opts: any) => {
        const rec = { opts, ranges: [] as any[], disposed: false };
        mockState.decorations.push(rec);
        return {
          _record: rec,
          dispose: () => { rec.disposed = true; },
        };
      },
      showTextDocument: async (doc: any, options: any) => {
        mockState.showCalls.push({ fsPath: doc.uri.fsPath, options });
        const editor = {
          document: doc,
          viewColumn: options?.viewColumn ?? 1,
          revealRange: vi.fn(),
          setDecorations: (dec: any, ranges: any[]) => {
            dec._record.ranges = ranges;
          },
        };
        mockState.editors.push(editor);
        if (!mockState.visibleTextEditors.includes(editor)) {
          mockState.visibleTextEditors.push(editor);
        }
        return editor;
      },
    },
  };
});

import { LiveEditorWriter, resolveRightPaneViewColumn } from '../LiveEditorWriter';

describe('resolveRightPaneViewColumn', () => {
  beforeEach(() => {
    mockState.activeTextEditor = undefined;
    mockState.visibleTextEditors = [];
    mockState.tabGroupsAll = [];
    mockState.appliedEdits = [];
  });

  it('respects preferredColumn, active/visible text editors, webview conflicts, and defaults', () => {
    expect(resolveRightPaneViewColumn(3)).toBe(3);
    expect(resolveRightPaneViewColumn()).toBe(1);

    mockState.tabGroupsAll = [
      { viewColumn: 1, tabs: [{ label: 'Simple Browser', input: { viewType: 'simpleBrowser.view' } }] },
    ];
    expect(resolveRightPaneViewColumn()).toBe(2);

    mockState.tabGroupsAll = [
      { viewColumn: 1, tabs: [{ label: 'Simple Browser', input: { viewType: 'simpleBrowser.view' } }] },
      { viewColumn: 3, tabs: [{ label: 'app.ts', input: { uri: { fsPath: '/app.ts' } } }] },
    ];
    expect(resolveRightPaneViewColumn()).toBe(3);

    mockState.visibleTextEditors = [{ viewColumn: 2 }];
    expect(resolveRightPaneViewColumn()).toBe(2);

    mockState.activeTextEditor = { viewColumn: 1 };
    expect(resolveRightPaneViewColumn()).toBe(1);
  });
});

describe('LiveEditorWriter', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'astrolabe-live-writer-'));
    mockState.workspaceRoot = tmpDir;
    mockState.docs.clear();
    mockState.editors = [];
    mockState.showCalls = [];
    mockState.decorations = [];
    mockState.activeTextEditor = undefined;
    mockState.visibleTextEditors = [];
    mockState.tabGroupsAll = [];
    mockState.appliedEdits = [];
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('auto-opens new file in right pane with preserveFocus and streams chunks incrementally', async () => {
    const writer = new LiveEditorWriter({ workspaceRoot: tmpDir, throttleMs: 25 });

    await writer.onStreamingWrite({
      streamToolKey: 'call_1',
      toolName: 'createFile',
      relativePath: 'src/hello.ts',
      content: 'const a = 1;\n',
      mode: 'full',
      isComplete: false,
    });

    const absPath = path.join(tmpDir, 'src/hello.ts');
    expect(fs.existsSync(absPath)).toBe(true);
    expect(mockState.showCalls).toHaveLength(1);
    expect(mockState.showCalls[0].options).toMatchObject({ preview: false, preserveFocus: true });
    expect(mockState.docs.get(absPath).getText()).toBe('const a = 1;\n');
    expect(mockState.editors[0].revealRange).toHaveBeenCalled();

    // Burst chunks coalesce and final chunk updates document buffer + decorations
    const p1 = writer.onStreamingWrite({
      streamToolKey: 'call_1',
      toolName: 'createFile',
      relativePath: 'src/hello.ts',
      content: 'const a = 1;\nconst b = 2;\n',
      mode: 'full',
      isComplete: false,
    });
    const p2 = writer.onStreamingWrite({
      streamToolKey: 'call_1',
      toolName: 'createFile',
      relativePath: 'src/hello.ts',
      content: 'const a = 1;\nconst b = 2;\nexport { a, b };',
      mode: 'full',
      isComplete: true,
    });
    await Promise.all([p1, p2]);

    expect(mockState.docs.get(absPath).getText()).toBe('const a = 1;\nconst b = 2;\nexport { a, b };');
    expect(mockState.appliedEdits.length).toBeGreaterThanOrEqual(2);
    expect(mockState.appliedEdits[1].startLine).toBeGreaterThanOrEqual(1);
    const fullBlockDec = mockState.decorations.find((d) => d.opts.backgroundColor === 'rgba(16, 185, 129, 0.05)');
    expect(fullBlockDec).toBeUndefined();
    const lineDec = mockState.decorations.find((d) => d.opts.borderWidth === '0 0 0 3px');
    expect(lineDec?.ranges).toHaveLength(1);
    expect(lineDec?.ranges[0].startLine).toBe(2);

    fs.writeFileSync(absPath, 'const a = 1;\nconst b = 2;\nexport { a, b };', 'utf8');
    await writer.onToolExecuted('src/hello.ts');
    expect(lineDec?.ranges).toEqual([]);
    await writer.finishOrCancel(false);
  });

  it('splices applyPatch and line-range replacements without eating adjacent lines', async () => {
    const absPath = path.join(tmpDir, 'app.ts');
    fs.writeFileSync(absPath, 'line1\nconst x = 1;\nconst y = 2;\nline4\nline5', 'utf8');

    const writer = new LiveEditorWriter({ workspaceRoot: tmpDir, throttleMs: 0 });
    await writer.onStreamingWrite({
      streamToolKey: 'patch_1',
      toolName: 'applyPatch',
      relativePath: 'app.ts',
      searchBlock: 'const x = 1;\nconst y = 2;',
      content: 'const x = 10;',
      mode: 'patch',
      isComplete: false,
    });
    expect(mockState.docs.get(absPath).getText()).toBe('line1\nconst x = 10;\nline4\nline5');

    await writer.onStreamingWrite({
      streamToolKey: 'patch_1',
      toolName: 'applyPatch',
      relativePath: 'app.ts',
      searchBlock: 'const x = 1;\nconst y = 2;',
      content: 'const x = 10;\nconst y = 20;\nconst z = 30;',
      mode: 'patch',
      isComplete: true,
    });
    expect(mockState.docs.get(absPath).getText()).toBe('line1\nconst x = 10;\nconst y = 20;\nconst z = 30;\nline4\nline5');

    await writer.onStreamingWrite({
      streamToolKey: 'lines_1',
      toolName: 'multiReplaceFileContent',
      relativePath: 'app.ts',
      startLine: 2,
      endLine: 4,
      content: 'const replaced = true;',
      mode: 'lines',
      isComplete: true,
    });
    expect(mockState.docs.get(absPath).getText()).toBe('line1\nconst replaced = true;\nline4\nline5');
    await writer.finishOrCancel(false);
  });

  it('refuses outside-workspace paths and cleans up created/modified files on cancel', async () => {
    const existing = path.join(tmpDir, 'keep.ts');
    fs.writeFileSync(existing, 'original content', 'utf8');

    const writer = new LiveEditorWriter({ workspaceRoot: tmpDir, throttleMs: 0 });
    await writer.onStreamingWrite({
      streamToolKey: 'bad',
      toolName: 'createFile',
      relativePath: '../../etc/passwd',
      content: 'nope',
      mode: 'full',
      isComplete: false,
    });
    expect(mockState.showCalls).toHaveLength(0);

    await writer.onStreamingWrite({
      streamToolKey: 'new_1',
      toolName: 'createFile',
      relativePath: 'temp-new.ts',
      content: 'partial',
      mode: 'full',
      isComplete: false,
    });
    await writer.onStreamingWrite({
      streamToolKey: 'edit_1',
      toolName: 'createFile',
      relativePath: 'keep.ts',
      content: 'overwritten partial',
      mode: 'full',
      isComplete: false,
    });

    await writer.finishOrCancel(true);
    expect(fs.existsSync(path.join(tmpDir, 'temp-new.ts'))).toBe(false);
    expect(mockState.docs.get(existing).getText()).toBe('original content');
    expect(mockState.decorations.every((d) => d.disposed)).toBe(true);
  });
});
