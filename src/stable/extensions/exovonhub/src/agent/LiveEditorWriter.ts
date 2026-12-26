import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { resolveRightPaneViewColumn } from './editorBlockHighlight';
import type { LiveWritePreviewTarget } from './tools/streamingFileArgs';
import { normalizeWorkspaceAgentPath, resolveSafeWorkspacePath } from './tools/workspacePath';

export { resolveRightPaneViewColumn };

export interface LiveEditorWriterOptions {
  workspaceRoot?: string;
  preferredColumn?: vscode.ViewColumn;
  throttleMs?: number;
}

interface ActiveSpan {
  toolKey: string;
  startLine: number;
  endLine: number;
  endChar: number;
}

interface FileStreamState {
  absPath: string;
  createdOnStream: boolean;
  hadOriginal: boolean;
  originalText: string;
  openedInEditor: boolean;
  aborted: boolean;
  generation: number;
  latestTarget: LiveWritePreviewTarget | null;
  pendingResolvers: Array<() => void>;
  throttleTimer: NodeJS.Timeout | null;
  lastApplyMs: number;
  lastRevealedLine: number;
  queue: Promise<void>;
  activeSpan: ActiveSpan | null;
  lastEditor: vscode.TextEditor | null;
}

const LIVE_LINE_STYLE: vscode.DecorationRenderOptions = {
  isWholeLine: true, backgroundColor: 'rgba(16, 185, 129, 0.08)',
  borderColor: 'rgba(52, 211, 153, 0.75)', borderStyle: 'solid', borderWidth: '0 0 0 3px',
};

function findSearchBlockLineRange(baseText: string, searchBlock: string): { startLine: number; endLine: number } | null {
  if (!searchBlock) return null;
  const exactIdx = baseText.indexOf(searchBlock);
  if (exactIdx !== -1) {
    const startLine = baseText.slice(0, exactIdx).split('\n').length - 1;
    const trimmed = searchBlock.endsWith('\n') ? searchBlock.slice(0, -1) : searchBlock;
    return { startLine, endLine: startLine + Math.max(1, trimmed.split('\n').length) - 1 };
  }
  const fileLines = baseText.split('\n');
  const rawSearch = searchBlock.replace(/\r/g, '').split('\n');
  if (rawSearch.length > 1 && rawSearch[rawSearch.length - 1] === '') rawSearch.pop();
  const normSearch = rawSearch.map((l) => l.trim());
  if (!normSearch.length || (normSearch.length === 1 && !normSearch[0])) return null;
  for (let i = 0; i <= fileLines.length - normSearch.length; i++) {
    if (normSearch.every((line, j) => fileLines[i + j].trim() === line)) {
      return { startLine: i, endLine: i + normSearch.length - 1 };
    }
  }
  return null;
}

/**
 * Streams in-flight LLM file writes and patches directly into right-side VS Code
 * editor tabs with serialized per-file queues, coalescing, and live line highlights.
 */
export class LiveEditorWriter {
  private workspaceRoot: string;
  private readonly preferredColumn?: vscode.ViewColumn;
  private readonly throttleMs: number;
  private readonly files = new Map<string, FileStreamState>();
  private liveLineDecoration: vscode.TextEditorDecorationType | null = null;
  private liveBlockDecoration: vscode.TextEditorDecorationType | null = null;

  constructor(rootOrOpts: string | LiveEditorWriterOptions = {}) {
    const opts = typeof rootOrOpts === 'string' ? { workspaceRoot: rootOrOpts } : rootOrOpts;
    this.workspaceRoot = opts.workspaceRoot ?? '';
    this.preferredColumn = opts.preferredColumn;
    this.throttleMs = opts.throttleMs ?? 75;
  }

  public setWorkspaceRoot(root: string): void {
    this.workspaceRoot = root;
  }

  public async onStreamingWrite(target: LiveWritePreviewTarget): Promise<void> {
    const absPath = this.resolveWorkspaceTarget(target.relativePath);
    if (!absPath) return;

    let state = this.files.get(absPath);
    if (!state) {
      state = this.initFileState(absPath, target.mode) ?? undefined;
      if (!state) return;
      this.files.set(absPath, state);
    }

    state.aborted = false;
    state.latestTarget = target;
    const elapsed = Date.now() - state.lastApplyMs;
    if (!state.openedInEditor || target.isComplete || this.throttleMs <= 0 || elapsed >= this.throttleMs) {
      if (state.throttleTimer) { clearTimeout(state.throttleTimer); state.throttleTimer = null; }
      return this.enqueueFlush(state);
    }

    return new Promise<void>((resolve) => {
      state!.pendingResolvers.push(resolve);
      if (!state!.throttleTimer) {
        state!.throttleTimer = setTimeout(() => {
          if (state) state.throttleTimer = null;
          void this.enqueueFlush(state!);
        }, Math.max(1, this.throttleMs - elapsed));
      }
    });
  }

  public async onToolExecuted(filePath: string): Promise<void> {
    const absPath = this.resolveWorkspaceTarget(filePath);
    const state = absPath ? this.files.get(absPath) : undefined;
    if (!absPath || !state) return;

    this.abortPendingState(state);
    this.clearEditorDecorations(state.lastEditor);
    this.files.delete(absPath);
    await state.queue.catch(() => {});

    if (fs.existsSync(absPath)) {
      const diskText = fs.readFileSync(absPath, 'utf8');
      const openDoc = vscode.workspace?.textDocuments?.find((d) => d.uri?.fsPath === absPath);
      if (openDoc?.isDirty && typeof openDoc.getText === 'function') {
        if (openDoc.getText() !== diskText) {
          const last = Math.max(0, openDoc.lineCount - 1);
          await this.replaceDocumentSpan(openDoc, 0, 0, last, openDoc.lineAt(last).text.length, diskText);
        }
        await openDoc.save?.();
      }
    }
  }

  public async finishOrCancel(cancelled: boolean = false): Promise<void> {
    for (const state of this.files.values()) {
      if (cancelled) {
        this.abortPendingState(state);
        await state.queue.catch(() => {});
        await this.revertCancelledFile(state);
      } else {
        if (state.throttleTimer) { clearTimeout(state.throttleTimer); state.throttleTimer = null; }
        await this.enqueueFlush(state).catch(() => {});
      }
      this.clearEditorDecorations(state.lastEditor);
    }
    this.files.clear();
    for (const dec of [this.liveLineDecoration, this.liveBlockDecoration]) { try { dec?.dispose(); } catch { /* ignore */ } }
    this.liveLineDecoration = null;
    this.liveBlockDecoration = null;
  }

  private abortPendingState(state: FileStreamState): void {
    state.aborted = true;
    state.generation += 1;
    if (state.throttleTimer) { clearTimeout(state.throttleTimer); state.throttleTimer = null; }
    for (const r of state.pendingResolvers.splice(0, state.pendingResolvers.length)) r();
  }

  private resolveWorkspaceTarget(rawPath: string): string | null {
    const wsRoot = this.workspaceRoot || vscode.workspace?.workspaceFolders?.[0]?.uri?.fsPath || '';
    if (!wsRoot || !rawPath?.trim()) return null;
    try {
      const relPath = normalizeWorkspaceAgentPath(rawPath, wsRoot);
      if (!relPath || relPath === '.') return null;
      const absPath = resolveSafeWorkspacePath(wsRoot, relPath, wsRoot);
      return fs.existsSync(absPath) && fs.statSync(absPath).isDirectory() ? null : absPath;
    } catch {
      return null;
    }
  }

  private initFileState(absPath: string, mode: LiveWritePreviewTarget['mode']): FileStreamState | null {
    const exists = fs.existsSync(absPath);
    if (!exists && mode !== 'full') return null;
    const originalText = exists ? fs.readFileSync(absPath, 'utf8') : '';
    if (!exists) { fs.mkdirSync(path.dirname(absPath), { recursive: true }); fs.writeFileSync(absPath, '', 'utf8'); }
    return {
      absPath, createdOnStream: !exists, hadOriginal: exists, originalText,
      openedInEditor: false, aborted: false, generation: 0, latestTarget: null,
      pendingResolvers: [], throttleTimer: null, lastApplyMs: 0, lastRevealedLine: -1, queue: Promise.resolve(), activeSpan: null, lastEditor: null,
    };
  }

  private enqueueFlush(state: FileStreamState): Promise<void> {
    const resolvers = state.pendingResolvers.splice(0, state.pendingResolvers.length);
    const run = state.queue.then(async () => {
      if (state.aborted || !state.latestTarget) return;
      state.lastApplyMs = Date.now();
      await this.applyTargetToEditor(state, state.latestTarget, state.generation);
    }).finally(() => { for (const r of resolvers) r(); });
    state.queue = run.catch(() => {});
    return run;
  }

  private async applyTargetToEditor(state: FileStreamState, target: LiveWritePreviewTarget, gen: number): Promise<void> {
    if (state.aborted || state.generation !== gen) return;
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(state.absPath));
    if (state.aborted || state.generation !== gen) return;

    const visible = vscode.window?.visibleTextEditors?.find((e) => e.document === doc || e.document?.uri?.fsPath === state.absPath);
    const editor = visible ?? await vscode.window.showTextDocument(doc, {
      viewColumn: resolveRightPaneViewColumn(this.preferredColumn), preview: false, preserveFocus: true,
    });
    if (state.aborted || state.generation !== gen) return;
    state.openedInEditor = true;
    state.lastEditor = editor;

    let blockStart = 0, tailLine = 0;
    if (target.mode === 'full') {
      await this.applyIncrementalFullWrite(doc, target.content);
      tailLine = Math.min(Math.max(0, (target.content ? target.content.split('\n').length : 1) - 1), Math.max(0, doc.lineCount - 1));
    } else {
      ({ blockStart, tailLine } = await this.applyPartialEdit(state, doc, target));
    }
    if (!state.aborted && state.generation === gen) this.revealAndDecorate(state, editor, doc, blockStart, tailLine, target.mode);
  }

  private async applyIncrementalFullWrite(doc: vscode.TextDocument, nextText: string): Promise<void> {
    const prevText = typeof doc.getText === 'function' ? doc.getText() : '';
    if (prevText === nextText) return;

    const last = Math.max(0, doc.lineCount - 1);
    const lastLen = doc.lineAt(last).text.length;
    if (!prevText) {
      await this.replaceDocumentSpan(doc, 0, 0, last, lastLen, nextText);
      return;
    }

    // Fast pure-append path: avoids re-tokenizing existing lines (prevents syntax-color flicker)
    if (nextText.startsWith(prevText)) {
      await this.replaceDocumentSpan(doc, last, lastLen, last, lastLen, nextText.slice(prevText.length));
      return;
    }

    let i = 0;
    let line = 0;
    let col = 0;
    const maxCommon = Math.min(prevText.length, nextText.length);
    while (i < maxCommon && prevText.charCodeAt(i) === nextText.charCodeAt(i)) {
      if (prevText.charCodeAt(i) === 10) {
        line += 1;
        col = 0;
      } else {
        col += 1;
      }
      i += 1;
    }
    await this.replaceDocumentSpan(doc, line, col, last, lastLen, nextText.slice(i));
  }

  private async applyPartialEdit(state: FileStreamState, doc: vscode.TextDocument, target: LiveWritePreviewTarget): Promise<{ blockStart: number; tailLine: number }> {
    const maxDocLine = Math.max(0, doc.lineCount - 1);
    let span = state.activeSpan?.toolKey === target.streamToolKey ? state.activeSpan : null;
    if (!span) {
      const baseText = typeof doc.getText === 'function' ? doc.getText() : state.originalText;
      let range: { startLine: number; endLine: number } | null = null;
      if (target.mode === 'lines' && target.startLine !== undefined) {
        const s = Math.min(Math.max(0, target.startLine - 1), maxDocLine);
        range = { startLine: s, endLine: Math.min(Math.max(s, (target.endLine ?? target.startLine) - 1), maxDocLine) };
      } else if (target.searchBlock) {
        range = findSearchBlockLineRange(baseText, target.searchBlock);
      }
      if (!range) return { blockStart: 0, tailLine: 0 };
      if (!target.content.length) return { blockStart: range.startLine, tailLine: Math.min(range.endLine, maxDocLine) };
      span = { toolKey: target.streamToolKey, startLine: range.startLine, endLine: range.endLine, endChar: doc.lineAt(range.endLine).text.length };
      state.activeSpan = span;
    }
    if (target.content.length > 0) {
      await this.replaceDocumentSpan(doc, span.startLine, 0, span.endLine, span.endChar, target.content);
      const lines = target.content.split('\n');
      span.endLine = span.startLine + lines.length - 1;
      span.endChar = lines[lines.length - 1].length;
    }
    return { blockStart: span.startLine, tailLine: Math.min(span.endLine, Math.max(0, doc.lineCount - 1)) };
  }

  private async replaceDocumentSpan(doc: vscode.TextDocument, sLine: number, sChar: number, eLine: number, eChar: number, text: string): Promise<void> {
    const edit = new vscode.WorkspaceEdit();
    edit.replace(doc.uri ?? vscode.Uri.file(''), new vscode.Range(sLine, sChar, eLine, eChar), text);
    await vscode.workspace.applyEdit(edit);
  }

  private revealAndDecorate(
    state: FileStreamState,
    editor: vscode.TextEditor,
    doc: vscode.TextDocument,
    blockStart: number,
    tailLine: number,
    mode: LiveWritePreviewTarget['mode'],
  ): void {
    const maxLine = Math.max(0, doc.lineCount - 1);
    const safeStart = Math.min(Math.max(0, blockStart), maxLine);
    const safeTail = Math.min(Math.max(safeStart, tailLine), maxLine);
    const tailLen = doc.lineAt(safeTail).text.length;
    if (safeTail !== state.lastRevealedLine) {
      state.lastRevealedLine = safeTail;
      editor.revealRange(new vscode.Range(safeTail, 0, safeTail, tailLen), vscode.TextEditorRevealType?.InCenterIfOutsideViewport ?? vscode.TextEditorRevealType?.InCenter ?? 2);
    }

    if (typeof vscode.window?.createTextEditorDecorationType !== 'function' || typeof editor.setDecorations !== 'function') return;
    this.liveLineDecoration ??= vscode.window.createTextEditorDecorationType(LIVE_LINE_STYLE);
    if (mode !== 'full') {
      this.liveBlockDecoration ??= vscode.window.createTextEditorDecorationType({ isWholeLine: true, backgroundColor: 'rgba(16, 185, 129, 0.05)' });
      const blockRanges: vscode.Range[] = [];
      for (let l = safeStart; l < safeTail; l++) blockRanges.push(new vscode.Range(l, 0, l, doc.lineAt(l).text.length));
      editor.setDecorations(this.liveBlockDecoration, blockRanges);
    } else if (this.liveBlockDecoration) {
      editor.setDecorations(this.liveBlockDecoration, []);
    }
    editor.setDecorations(this.liveLineDecoration, [new vscode.Range(safeTail, 0, safeTail, tailLen)]);
  }

  private clearEditorDecorations(editor: vscode.TextEditor | null): void {
    if (!editor || typeof editor.setDecorations !== 'function') return;
    if (this.liveLineDecoration) editor.setDecorations(this.liveLineDecoration, []);
    if (this.liveBlockDecoration) editor.setDecorations(this.liveBlockDecoration, []);
  }

  private async revertCancelledFile(state: FileStreamState): Promise<void> {
    try {
      if (state.hadOriginal) {
        const doc = vscode.workspace?.textDocuments?.find((d) => d.uri?.fsPath === state.absPath)
          ?? (state.openedInEditor ? await vscode.workspace.openTextDocument(vscode.Uri.file(state.absPath)) : undefined);
        if (doc && typeof doc.getText === 'function' && doc.getText() !== state.originalText) {
          const last = Math.max(0, doc.lineCount - 1);
          await this.replaceDocumentSpan(doc, 0, 0, last, doc.lineAt(last).text.length, state.originalText);
          await doc.save?.();
        }
      } else if (state.createdOnStream && fs.existsSync(state.absPath)) {
        fs.rmSync(state.absPath, { force: true });
      }
    } catch { /* ignore cleanup errors */ }
  }
}
