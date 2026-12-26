import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { normalizeWorkspaceAgentPath } from './tools/workspacePath';

export interface LineRangeSelection {
  startLine?: number;
  endLine?: number;
}

interface DecorationState {
  types: vscode.TextEditorDecorationType[];
  timer?: NodeJS.Timeout;
  disposable?: vscode.Disposable;
}

let activeBlockHighlight: DecorationState | null = null;

/**
 * Extracts numeric 1-based line bounds from tool metadata (`"12-45"`, `"line 15"`, or explicit numbers).
 */
export function parseLineRange(
  lineInfo?: unknown,
  explicitStart?: unknown,
  explicitEnd?: unknown,
): LineRangeSelection {
  const toPositiveInt = (val: unknown): number | undefined => {
    if (val === undefined || val === null || val === '') return undefined;
    const n = Number(val);
    return Number.isFinite(n) && n >= 1 ? Math.floor(n) : undefined;
  };

  let startLine = toPositiveInt(explicitStart);
  let endLine = toPositiveInt(explicitEnd);

  if (typeof lineInfo === 'string' && lineInfo.trim()) {
    const clean = lineInfo.trim();
    const span = clean.match(/(\d+)\s*[-–:]\s*(\d+)/);
    if (span) {
      startLine = startLine ?? toPositiveInt(span[1]);
      endLine = endLine ?? toPositiveInt(span[2]);
    } else {
      const single = clean.match(/(\d+)/);
      if (single) {
        startLine = startLine ?? toPositiveInt(single[1]);
        endLine = endLine ?? startLine;
      }
    }
  }

  if (startLine !== undefined && endLine === undefined) {
    endLine = startLine;
  }
  if (startLine !== undefined && endLine !== undefined && endLine < startLine) {
    [startLine, endLine] = [endLine, startLine];
  }
  return { startLine, endLine };
}

/**
 * Disposes any active whole-block editor decoration cleanly.
 */
export function clearEditorBlockHighlight(): void {
  if (!activeBlockHighlight) return;
  if (activeBlockHighlight.timer) clearTimeout(activeBlockHighlight.timer);
  activeBlockHighlight.disposable?.dispose();
  for (const dec of activeBlockHighlight.types) {
    try {
      dec.dispose();
    } catch {
      // Ignore disposal errors when editor already closed
    }
  }
  activeBlockHighlight = null;
}

function applyWholeBlockDecoration(
  editor: vscode.TextEditor,
  safeStart: number,
  safeEnd: number,
  isEdit: boolean,
  autoClearMs: number,
): void {
  clearEditorBlockHighlight();

  const backgroundColor = isEdit ? 'rgba(16, 185, 129, 0.11)' : 'rgba(148, 163, 184, 0.10)';
  const borderColor = isEdit ? 'rgba(52, 211, 153, 0.55)' : 'rgba(161, 161, 170, 0.50)';

  const makeDec = (borderWidth: string, borderRadius?: string) =>
    vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      backgroundColor,
      borderColor,
      borderStyle: 'solid',
      borderWidth,
      ...(borderRadius ? { borderRadius } : {}),
    });

  const types: vscode.TextEditorDecorationType[] = [];

  if (safeStart === safeEnd) {
    const single = makeDec('1px 0 1px 3px', '3px');
    const lineLen = editor.document.lineAt(safeStart).text.length;
    editor.setDecorations(single, [new vscode.Range(safeStart, 0, safeStart, lineLen)]);
    types.push(single);
  } else {
    const topDec = makeDec('1px 0 0 3px');
    const bottomDec = makeDec('0 0 1px 3px');
    editor.setDecorations(topDec, [
      new vscode.Range(safeStart, 0, safeStart, editor.document.lineAt(safeStart).text.length),
    ]);
    editor.setDecorations(bottomDec, [
      new vscode.Range(safeEnd, 0, safeEnd, editor.document.lineAt(safeEnd).text.length),
    ]);
    types.push(topDec, bottomDec);

    if (safeEnd - safeStart > 1) {
      const midDec = makeDec('0 0 0 3px');
      const midRanges: vscode.Range[] = [];
      for (let line = safeStart + 1; line < safeEnd; line++) {
        midRanges.push(new vscode.Range(line, 0, line, editor.document.lineAt(line).text.length));
      }
      editor.setDecorations(midDec, midRanges);
      types.push(midDec);
    }
  }

  const disposable = vscode.window.onDidChangeTextEditorSelection((ev) => {
    if (ev.textEditor === editor && ev.kind !== undefined) {
      clearEditorBlockHighlight();
    }
  });

  const timer = setTimeout(() => clearEditorBlockHighlight(), autoClearMs);
  activeBlockHighlight = { types, timer, disposable };
}

/**
 * Picks the appropriate right-side editor column: prefers the active or visible
 * text editor's column, reuses an existing text tab group, opens in Column Two
 * if Column One only holds a webview/Simple Browser tab, and defaults to Column One.
 */
export function resolveRightPaneViewColumn(preferredColumn?: vscode.ViewColumn): vscode.ViewColumn {
  if (preferredColumn !== undefined) return preferredColumn;
  const one = vscode.ViewColumn?.One ?? (1 as vscode.ViewColumn);
  const two = vscode.ViewColumn?.Two ?? (2 as vscode.ViewColumn);

  const activeCol = vscode.window?.activeTextEditor?.viewColumn;
  if (activeCol !== undefined) return activeCol;

  const visibleEditor = vscode.window?.visibleTextEditors?.find((ed) => ed?.viewColumn !== undefined);
  if (visibleEditor?.viewColumn !== undefined) return visibleEditor.viewColumn;

  const groups = vscode.window?.tabGroups?.all ?? [];
  const isTextTab = (tab: vscode.Tab): boolean => {
    const input = tab?.input as Record<string, unknown> | undefined;
    return Boolean(input && ('uri' in input || 'original' in input));
  };

  const textGroup = groups.find((g) => g.tabs?.some(isTextTab));
  if (textGroup?.viewColumn !== undefined) return textGroup.viewColumn;

  const colOne = groups.find((g) => g.viewColumn === one);
  if (colOne && colOne.tabs?.length > 0 && !colOne.tabs.some(isTextTab)) {
    return two;
  }

  return one;
}

/**
 * Opens a file in the right-side editor column with native language syntax
 * highlighting and draws a single cohesive whole-block frame around `[startLine..endLine]`.
 */
export async function openAndHighlightEditorBlock(opts: {
  filePath: string;
  startLine?: number;
  endLine?: number;
  lineInfo?: string;
  isEdit?: boolean;
  preserveFocus?: boolean;
  autoClearMs?: number;
  viewColumn?: vscode.ViewColumn;
}): Promise<boolean> {
  const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
  const normalized = workspaceRoot ? normalizeWorkspaceAgentPath(opts.filePath, workspaceRoot) : opts.filePath;
  const fullPath = path.isAbsolute(normalized) ? normalized : path.resolve(workspaceRoot, normalized);
  if (!fullPath || !fs.existsSync(fullPath)) {
    return false;
  }

  const { startLine, endLine } = parseLineRange(opts.lineInfo, opts.startLine, opts.endLine);
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(fullPath));
  const editor = await vscode.window.showTextDocument(doc, {
    viewColumn: resolveRightPaneViewColumn(opts.viewColumn),
    preview: false,
    preserveFocus: opts.preserveFocus ?? false,
  });

  if (startLine !== undefined) {
    const maxIdx = Math.max(0, doc.lineCount - 1);
    const safeStart = Math.min(Math.max(0, startLine - 1), maxIdx);
    const safeEnd = Math.min(Math.max(safeStart, (endLine ?? startLine) - 1), maxIdx);
    const endChar = doc.lineAt(safeEnd).text.length;
    const blockRange = new vscode.Range(safeStart, 0, safeEnd, endChar);

    editor.revealRange(blockRange, vscode.TextEditorRevealType.InCenter);
    applyWholeBlockDecoration(
      editor,
      safeStart,
      safeEnd,
      Boolean(opts.isEdit),
      opts.autoClearMs ?? 9000,
    );
  }

  return true;
}
