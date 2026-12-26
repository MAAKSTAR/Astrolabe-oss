import React from 'react';
import type { TurnDiffSummary, TurnFileDiffEntry } from '../types';

export interface ChangedFilesCardProps {
  turnDiff: TurnDiffSummary;
  onOpenDiff: (file: TurnFileDiffEntry) => void;
  onReviewAll: (files: TurnFileDiffEntry[]) => void;
}

const EXT_BADGE_MAP: Record<string, { label: string; colorClass: string }> = {
  ts: { label: 'TS', colorClass: 'text-sky-400' },
  tsx: { label: 'TSX', colorClass: 'text-sky-400' },
  js: { label: 'JS', colorClass: 'text-amber-300' },
  jsx: { label: 'JSX', colorClass: 'text-amber-300' },
  rs: { label: 'RS', colorClass: 'text-orange-400' },
  py: { label: 'PY', colorClass: 'text-yellow-300' },
  go: { label: 'GO', colorClass: 'text-cyan-300' },
  css: { label: 'CSS', colorClass: 'text-indigo-300' },
  html: { label: 'HTML', colorClass: 'text-orange-300' },
  json: { label: '{}', colorClass: 'text-amber-200' },
  md: { label: 'MD', colorClass: 'text-zinc-300' },
  toml: { label: 'CFG', colorClass: 'text-zinc-400' },
  yaml: { label: 'YML', colorClass: 'text-rose-300' },
  yml: { label: 'YML', colorClass: 'text-rose-300' },
  sh: { label: 'SH', colorClass: 'text-emerald-300' },
};

function getFileBadge(baseName: string): { label: string; colorClass: string } {
  const dotIdx = baseName.lastIndexOf('.');
  const ext = dotIdx !== -1 ? baseName.slice(dotIdx + 1).toLowerCase() : '';
  return EXT_BADGE_MAP[ext] ?? { label: '•', colorClass: 'text-zinc-400' };
}

function truncateMiddleDir(dirLabel: string, maxChars = 42): string {
  if (!dirLabel) return '';
  if (dirLabel.length <= maxChars) return dirLabel;
  return `…${dirLabel.slice(-(maxChars - 1))}`;
}

export function ChangedFilesCard({ turnDiff, onOpenDiff, onReviewAll }: ChangedFilesCardProps) {
  const [expanded, setExpanded] = React.useState(false);

  if (!turnDiff || !Array.isArray(turnDiff.files) || turnDiff.files.length === 0) {
    return null;
  }

  const fileWord = turnDiff.totalFiles === 1 ? 'file' : 'files';

  return (
    <div className="mt-2.5 w-full rounded-xl border border-white/[0.08] bg-white/[0.025] overflow-hidden select-none">
      <div className="flex items-center justify-between gap-2 px-3 py-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer group"
        >
          <span className="text-[12.5px] font-medium text-zinc-200 group-hover:text-white transition-colors whitespace-nowrap">
            {turnDiff.totalFiles} {fileWord} changed
          </span>
          <span className="inline-flex items-center gap-1.5 text-[12px] font-mono tabular-nums shrink-0">
            <span className="text-emerald-400">+{turnDiff.totalAdded}</span>
            <span className="text-rose-400">-{turnDiff.totalDeleted}</span>
          </span>
          <svg
            className={`w-3.5 h-3.5 text-zinc-500 group-hover:text-zinc-300 shrink-0 transition-transform duration-150 ${expanded ? 'rotate-90' : 'rotate-0'}`}
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
          </svg>
        </button>

        <button
          type="button"
          onClick={() => onReviewAll(turnDiff.files)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.09] px-2.5 py-1 text-[11.5px] font-medium text-zinc-200 hover:text-white transition-colors shrink-0 cursor-pointer"
        >
          <svg className="w-3.5 h-3.5 text-zinc-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
            <polyline points="14 2 14 8 20 8" />
            <line x1="9" y1="15" x2="15" y2="15" />
            <line x1="12" y1="12" x2="12" y2="18" />
          </svg>
          <span>Review</span>
        </button>
      </div>

      {expanded && (
        <div className="border-t border-white/[0.06] py-1 max-h-60 overflow-y-auto scrollbar-thin">
          {turnDiff.files.map((file) => {
            const badge = getFileBadge(file.baseName);
            const dirText = truncateMiddleDir(file.dirLabel);
            return (
              <button
                key={file.relativePath}
                type="button"
                onClick={() => onOpenDiff(file)}
                title={`Open diff for ${file.relativePath} (+${file.addedLines} -${file.deletedLines})`}
                className="w-full flex items-center gap-2 px-3 py-1.5 text-left hover:bg-white/[0.05] transition-colors cursor-pointer"
              >
                <span className={`w-6 text-[10px] font-mono font-bold tracking-tight shrink-0 ${badge.colorClass}`}>
                  {badge.label}
                </span>
                <span className="text-[12.5px] text-zinc-100 font-medium shrink-0 max-w-[48%] truncate">
                  {file.baseName}
                </span>
                {dirText && (
                  <span className="text-[11.5px] font-mono text-zinc-500 truncate min-w-0 flex-1">
                    {dirText}
                  </span>
                )}
                <span className="ml-auto inline-flex items-center gap-1.5 text-[11.5px] font-mono tabular-nums shrink-0 pl-2">
                  <span className="text-emerald-400">+{file.addedLines}</span>
                  <span className="text-rose-400">-{file.deletedLines}</span>
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
