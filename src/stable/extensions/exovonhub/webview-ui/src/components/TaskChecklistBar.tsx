import { useState } from 'react';
import type { TaskChecklistItem } from '../types';

export interface TaskChecklistBarProps {
  tasks: TaskChecklistItem[];
  taskFilePath?: string;
  onOpenTaskFile?: () => void;
  /** 'composer' sits cleanly inside the input card above the textarea; 'compact' minimizes to a 1-line strip when queued messages are visible. */
  variant?: 'attached' | 'composer' | 'compact';
}

function StatusGlyph({ status }: { status: TaskChecklistItem['status'] }) {
  if (status === 'done') {
    return (
      <svg className="w-3.5 h-3.5 text-emerald-400/90 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round">
        <polyline points="20 6 9 17 4 12" />
      </svg>
    );
  }
  if (status === 'in_progress') {
    return (
      <span className="w-3.5 h-3.5 flex items-center justify-center shrink-0" aria-label="In progress">
        <span className="w-1.5 h-1.5 rounded-full bg-zinc-200 animate-pulse" />
      </span>
    );
  }
  if (status === 'failed') {
    return (
      <svg className="w-3.5 h-3.5 text-rose-400/90 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round">
        <line x1="18" y1="6" x2="6" y2="18" />
        <line x1="6" y1="6" x2="18" y2="18" />
      </svg>
    );
  }
  return (
    <span className="w-3.5 h-3.5 flex items-center justify-center shrink-0" aria-hidden="true">
      <span className="w-1.5 h-1.5 rounded-full border border-zinc-500/80" />
    </span>
  );
}

/**
 * Compact collapsible/expandable task.md checklist bar matching Astrolabe's neutral monochrome UI.
 */
export function TaskChecklistBar({
  tasks,
  taskFilePath,
  onOpenTaskFile,
  variant = 'attached',
}: TaskChecklistBarProps) {
  const [expanded, setExpanded] = useState(false);

  if (!tasks || tasks.length === 0) return null;

  const doneCount = tasks.filter((t) => t.status === 'done').length;
  const activeTask = tasks.find((t) => t.status === 'in_progress');
  const nextPending = tasks.find((t) => t.status === 'pending');
  const summaryLabel = expanded
    ? 'Tasks'
    : doneCount === tasks.length
      ? 'All tasks completed'
      : activeTask?.title || nextPending?.title || 'Tasks';
  const fileLabel = taskFilePath ? taskFilePath.split(/[\\/]/).pop() || 'task.md' : 'task.md';
  const isCompact = variant === 'compact';
  const wrapperClass =
    variant === 'composer'
      ? 'mb-1.5 pb-1 border-b border-white/[0.06]'
      : isCompact
        ? 'mb-1 border-b border-white/[0.05]'
        : 'border-t border-white/[0.06]';

  return (
    <div className={wrapperClass}>
      <div className={`flex items-center justify-between gap-2 ${isCompact ? 'px-1.5 py-1' : 'px-1.5 py-1.5'}`}>
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer group"
        >
          {!expanded && (
            <StatusGlyph status={doneCount === tasks.length ? 'done' : activeTask ? 'in_progress' : 'pending'} />
          )}
          <span
            className={`${isCompact ? 'text-[10.5px] text-zinc-400 group-hover:text-zinc-200' : 'text-[11.5px] font-medium'} truncate transition-colors ${
              !isCompact && (expanded ? 'text-zinc-400 group-hover:text-zinc-200' : 'text-zinc-200 group-hover:text-white')
            }`}
          >
            {summaryLabel}
          </span>
        </button>

        <div className="flex items-center gap-2 shrink-0">
          <span className="text-[10.5px] font-mono text-zinc-500 tabular-nums">
            {doneCount}/{tasks.length}
          </span>
          {onOpenTaskFile && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenTaskFile();
              }}
              title={`Open ${taskFilePath || fileLabel}`}
              className="text-[10.5px] font-mono text-zinc-500 hover:text-zinc-200 transition-colors cursor-pointer px-1 py-0.5 rounded hover:bg-white/[0.06]"
            >
              {fileLabel}
            </button>
          )}
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            aria-label={expanded ? 'Collapse tasks' : 'Expand tasks'}
            className="text-zinc-500 hover:text-zinc-200 transition-colors cursor-pointer p-0.5"
          >
            <svg
              className={`w-3.5 h-3.5 transition-transform duration-150 ${expanded ? 'rotate-180' : ''}`}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <polyline points="6 9 12 15 18 9" />
            </svg>
          </button>
        </div>
      </div>

      {expanded && (
        <div className="max-h-44 overflow-y-auto astrolabe-card-scroll border-t border-white/[0.05] divide-y divide-white/[0.04] px-3">
          {tasks.map((task, idx) => (
            <div key={`${idx}-${task.title}`} className="flex items-start gap-2 py-1.5 text-[11.5px] leading-snug">
              <div className="mt-0.5">
                <StatusGlyph status={task.status} />
              </div>
              <span
                className={
                  task.status === 'done'
                    ? 'text-zinc-500 line-through'
                    : task.status === 'in_progress'
                      ? 'text-zinc-100 font-medium'
                      : task.status === 'failed'
                        ? 'text-rose-300'
                        : 'text-zinc-400'
                }
              >
                {task.title}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
