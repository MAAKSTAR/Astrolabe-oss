import * as fs from 'fs';
import * as path from 'path';
import { parseLenientJsonArgs } from './toolArgUtils';

export type TaskItemStatus = 'pending' | 'in_progress' | 'done' | 'failed';

export interface TaskChecklistItem {
  title: string;
  status: TaskItemStatus;
}

export interface TaskChecklistSnapshot {
  tasks: TaskChecklistItem[];
  filePath: string;
  relativePath: string;
  rawMarkdown: string;
}

const MAX_CONTEXT_CHARS = 1500;
const MAX_TASKS = 40;
const CHECKBOX_RE = /^\s*[-*]\s*\[([ xX\/!~\-])\]\s*(.+?)\s*$/;

/**
 * Resolves the active task checklist file path inside a workspace.
 * Keeps new checklists under `.exovon/task.md` to avoid repo clutter, while
 * transparently adopting an existing root `task.md` if `.exovon/task.md` does not exist.
 */
export function resolveTaskFilePath(workspaceRoot: string): { fullPath: string; relativePath: string } {
  const exovonRel = path.posix.join('.exovon', 'task.md');
  const exovonFull = path.join(workspaceRoot, '.exovon', 'task.md');
  if (fs.existsSync(exovonFull)) {
    return { fullPath: exovonFull, relativePath: exovonRel };
  }
  const rootFull = path.join(workspaceRoot, 'task.md');
  if (fs.existsSync(rootFull)) {
    return { fullPath: rootFull, relativePath: 'task.md' };
  }
  return { fullPath: exovonFull, relativePath: exovonRel };
}

export function isTaskChecklistPath(relPath: string): boolean {
  const norm = (relPath || '').replace(/\\/g, '/').replace(/^\.?\//, '').toLowerCase();
  return norm === '.exovon/task.md';
}

function statusToMarker(status: TaskItemStatus): string {
  switch (status) {
    case 'done':
      return 'x';
    case 'in_progress':
      return '/';
    case 'failed':
      return '!';
    default:
      return ' ';
  }
}

function markerToStatus(marker: string): TaskItemStatus {
  const m = marker.toLowerCase();
  if (m === 'x') return 'done';
  if (m === '/' || m === '~' || m === '-') return 'in_progress';
  if (m === '!') return 'failed';
  return 'pending';
}

function normalizeStatus(raw: unknown): TaskItemStatus {
  if (typeof raw !== 'string') return 'pending';
  const s = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (s === 'done' || s === 'completed' || s === 'complete' || s === 'checked' || s === 'x' || s === 'success') {
    return 'done';
  }
  if (s === 'in_progress' || s === 'inprogress' || s === 'active' || s === 'running' || s === 'working' || s === '/') {
    return 'in_progress';
  }
  if (s === 'failed' || s === 'error' || s === 'blocked' || s === 'skipped' || s === '!') {
    return 'failed';
  }
  return 'pending';
}

export function serializeTaskMarkdown(tasks: TaskChecklistItem[], heading?: string): string {
  const lines: string[] = [];
  if (heading && heading.trim()) {
    lines.push(`# ${heading.trim()}`, '');
  } else {
    lines.push('# Tasks', '');
  }
  for (const item of tasks) {
    lines.push(`- [${statusToMarker(item.status)}] ${item.title.replace(/\r?\n/g, ' ').trim()}`);
  }
  return `${lines.join('\n')}\n`;
}

export function parseTaskMarkdown(markdown: string): TaskChecklistItem[] {
  if (!markdown) return [];
  const items: TaskChecklistItem[] = [];
  for (const line of markdown.split(/\r?\n/)) {
    const match = line.match(CHECKBOX_RE);
    if (!match) continue;
    const title = match[2].trim();
    if (!title) continue;
    items.push({ status: markerToStatus(match[1]), title });
    if (items.length >= MAX_TASKS) break;
  }
  return items;
}

export function normalizeUpdateTasksArgs(rawArgs: Record<string, unknown> | string | undefined): {
  title?: string;
  tasks: TaskChecklistItem[];
} {
  let obj: Record<string, unknown> = {};
  if (typeof rawArgs === 'string') {
    obj = parseLenientJsonArgs(rawArgs);
  } else if (rawArgs && typeof rawArgs === 'object') {
    obj = rawArgs;
  }

  let rawList: unknown = obj.tasks ?? obj.items ?? obj.checklist ?? obj.steps ?? obj.todo;
  if (typeof rawList === 'string') {
    const trimmed = rawList.trim();
    if (trimmed.startsWith('[')) {
      try {
        rawList = JSON.parse(trimmed);
      } catch {
        const repaired = parseLenientJsonArgs(`{"tasks":${trimmed}}`);
        if (Array.isArray(repaired.tasks)) rawList = repaired.tasks;
      }
    } else {
      // Allow plain markdown checkbox lines passed directly as a string
      const parsedMd = parseTaskMarkdown(trimmed);
      if (parsedMd.length > 0) {
        return {
          title: typeof obj.title === 'string' ? obj.title : undefined,
          tasks: parsedMd,
        };
      }
    }
  }

  const arr = Array.isArray(rawList) ? rawList : [];
  const tasks: TaskChecklistItem[] = [];
  for (const entry of arr) {
    if (typeof entry === 'string') {
      const md = parseTaskMarkdown(entry);
      if (md.length > 0) {
        tasks.push(...md);
      } else if (entry.trim()) {
        tasks.push({ title: entry.trim(), status: 'pending' });
      }
    } else if (entry && typeof entry === 'object') {
      const rec = entry as Record<string, unknown>;
      const title = String(rec.title ?? rec.task ?? rec.label ?? rec.text ?? rec.name ?? '').trim();
      if (!title) continue;
      const doneFlag = rec.done === true || rec.completed === true || rec.checked === true;
      const status = rec.status !== undefined ? normalizeStatus(rec.status) : doneFlag ? 'done' : 'pending';
      tasks.push({ title, status });
    }
    if (tasks.length >= MAX_TASKS) break;
  }

  return {
    title: typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : undefined,
    tasks,
  };
}

export function readActiveTaskChecklist(workspaceRoot: string): TaskChecklistSnapshot | null {
  if (!workspaceRoot) return null;
  const { fullPath, relativePath } = resolveTaskFilePath(workspaceRoot);
  if (!fs.existsSync(fullPath)) return null;
  try {
    const rawMarkdown = fs.readFileSync(fullPath, 'utf8');
    const tasks = parseTaskMarkdown(rawMarkdown);
    if (tasks.length === 0) return null;
    return { tasks, filePath: fullPath, relativePath, rawMarkdown };
  } catch {
    return null;
  }
}

export function writeTaskChecklist(
  workspaceRoot: string,
  tasks: TaskChecklistItem[],
  heading?: string,
): TaskChecklistSnapshot {
  const { fullPath, relativePath } = resolveTaskFilePath(workspaceRoot);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  const rawMarkdown = serializeTaskMarkdown(tasks, heading);
  fs.writeFileSync(fullPath, rawMarkdown, 'utf8');
  return { tasks, filePath: fullPath, relativePath, rawMarkdown };
}

export function buildActiveTasksContext(workspaceRoot: string): string {
  const snapshot = readActiveTaskChecklist(workspaceRoot);
  if (!snapshot) return '';
  const body =
    snapshot.rawMarkdown.length > MAX_CONTEXT_CHARS
      ? `${snapshot.rawMarkdown.slice(0, MAX_CONTEXT_CHARS)}\n...(truncated)`
      : snapshot.rawMarkdown.trim();
  const doneCount = snapshot.tasks.filter((t) => t.status === 'done').length;
  return `\n\n<|ACTIVE_TASKS path="${snapshot.relativePath}" progress="${doneCount}/${snapshot.tasks.length}"|>\n${body}\nContinue from the remaining unchecked/in-progress items using \`updateTasks\` as you make progress.\n</|ACTIVE_TASKS|>\n`;
}
