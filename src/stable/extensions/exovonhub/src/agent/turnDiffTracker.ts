import { diffLines } from 'diff';
import * as fs from 'fs';
import * as path from 'path';
import { normalizeWorkspaceAgentPath, resolveSafeWorkspacePath } from './tools/workspacePath';

export interface TurnFileDiffEntry {
  relativePath: string;
  baseName: string;
  dirLabel: string;
  status: 'modified' | 'added' | 'deleted';
  addedLines: number;
  deletedLines: number;
  beforePath: string;
  afterPath: string;
}

export interface TurnDiffSummary {
  turnId: string;
  totalFiles: number;
  totalAdded: number;
  totalDeleted: number;
  files: TurnFileDiffEntry[];
}

interface CapturedBeforeState {
  existed: boolean;
  content: string;
}

const MAX_DIFF_TEXT_BYTES = 512 * 1024;

function countAddedAndDeleted(beforeText: string, afterText: string): { added: number; deleted: number } {
  if (beforeText === afterText) return { added: 0, deleted: 0 };
  const changes = diffLines(beforeText, afterText);
  let added = 0;
  let deleted = 0;
  for (const part of changes) {
    const count = part.count ?? part.value.replace(/\n$/, '').split('\n').length;
    if (part.added) added += count;
    else if (part.removed) deleted += count;
  }
  return { added, deleted };
}

function safeSnapshotName(relativePath: string): string {
  return relativePath.replace(/[^a-zA-Z0-9._-]/g, '_');
}

function readTextIfSmall(absPath: string): CapturedBeforeState {
  try {
    if (!fs.existsSync(absPath) || fs.statSync(absPath).isDirectory()) {
      return { existed: false, content: '' };
    }
    const stat = fs.statSync(absPath);
    if (stat.size > MAX_DIFF_TEXT_BYTES) {
      return { existed: true, content: '' };
    }
    return { existed: true, content: fs.readFileSync(absPath, 'utf8') };
  } catch {
    return { existed: false, content: '' };
  }
}

/**
 * Tracks pre-turn file contents for every mutating edit within a single agent
 * turn and computes exact line additions/deletions plus persistent snapshot URIs
 * so users can review native VS Code green/red diffs even after later turns.
 */
export class TurnDiffTracker {
  private readonly beforeSnapshots = new Map<string, CapturedBeforeState>();
  private readonly touchedOrder: string[] = [];

  public captureBefore(
    workspaceRoot: string,
    rawRelativePath: string,
    resolveReadPath?: (rel: string) => string,
  ): void {
    if (!workspaceRoot || !rawRelativePath) return;
    let rel: string;
    let absPath: string;
    try {
      rel = normalizeWorkspaceAgentPath(rawRelativePath, workspaceRoot);
      if (!rel || rel === '.') return;
      absPath = resolveReadPath
        ? resolveReadPath(rel)
        : resolveSafeWorkspacePath(workspaceRoot, rel, workspaceRoot);
    } catch {
      return;
    }

    if (this.beforeSnapshots.has(rel)) return;
    this.beforeSnapshots.set(rel, readTextIfSmall(absPath));
    this.touchedOrder.push(rel);
  }

  public getCapturedPaths(): string[] {
    return [...this.touchedOrder];
  }

  public buildSummary(
    turnId: string,
    workspaceRoot: string,
    resolveReadPath?: (rel: string) => string,
  ): TurnDiffSummary | null {
    if (!workspaceRoot || this.touchedOrder.length === 0) return null;

    const safeTurnId = turnId.replace(/[^a-zA-Z0-9._-]/g, '_') || `turn_${Date.now()}`;
    const snapDir = path.join(workspaceRoot, '.exovon', 'turn-diffs', safeTurnId);
    const files: TurnFileDiffEntry[] = [];
    let totalAdded = 0;
    let totalDeleted = 0;

    for (const rel of this.touchedOrder) {
      const before = this.beforeSnapshots.get(rel);
      if (!before) continue;

      let afterAbs: string;
      try {
        afterAbs = resolveReadPath
          ? resolveReadPath(rel)
          : resolveSafeWorkspacePath(workspaceRoot, rel, workspaceRoot);
      } catch {
        continue;
      }

      const after = readTextIfSmall(afterAbs);
      if (!before.existed && !after.existed) continue;
      if (before.existed && after.existed && before.content === after.content) continue;

      const status: 'modified' | 'added' | 'deleted' = !before.existed
        ? 'added'
        : !after.existed
          ? 'deleted'
          : 'modified';
      const { added, deleted } = countAddedAndDeleted(before.content, after.content);
      if (status === 'modified' && added === 0 && deleted === 0) continue;

      fs.mkdirSync(snapDir, { recursive: true });
      const baseSnap = safeSnapshotName(rel);
      const beforeSnapPath = path.join(snapDir, `before__${baseSnap}`);
      const afterSnapPath = path.join(snapDir, `after__${baseSnap}`);
      fs.writeFileSync(beforeSnapPath, before.content, 'utf8');
      fs.writeFileSync(afterSnapPath, after.content, 'utf8');

      const posixRel = rel.replace(/\\/g, '/');
      const dirRaw = path.posix.dirname(posixRel);
      files.push({
        relativePath: posixRel,
        baseName: path.posix.basename(posixRel),
        dirLabel: dirRaw === '.' ? '' : dirRaw,
        status,
        addedLines: added,
        deletedLines: deleted,
        beforePath: beforeSnapPath,
        afterPath: afterSnapPath,
      });
      totalAdded += added;
      totalDeleted += deleted;
    }

    if (files.length === 0) return null;
    return {
      turnId: safeTurnId,
      totalFiles: files.length,
      totalAdded,
      totalDeleted,
      files,
    };
  }
}
