import React from 'react';

export interface AtMentionCandidate {
  label: string;
  relativePath: string;
  fullPath: string;
  isDirectory: boolean;
  source: 'workspace' | 'computer';
}

export interface AtMentionPopoverProps {
  open: boolean;
  items: AtMentionCandidate[];
  activeIndex: number;
  loading?: boolean;
  query: string;
  onSelect: (item: AtMentionCandidate) => void;
  onBrowseComputer: () => void;
  onHoverIndex: (idx: number) => void;
}

export const AtMentionPopover: React.FC<AtMentionPopoverProps> = ({
  open,
  items,
  activeIndex,
  loading = false,
  query,
  onSelect,
  onBrowseComputer,
  onHoverIndex,
}) => {
  const activeRef = React.useRef<HTMLButtonElement | null>(null);

  React.useEffect(() => {
    if (open) {
      activeRef.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [open, activeIndex]);

  if (!open) return null;

  return (
    <div
      className="absolute left-0 right-0 bottom-full mb-2 bg-[#141416]/95 backdrop-blur-md border border-white/[0.08] rounded-xl shadow-2xl z-50 overflow-hidden select-none animate-in fade-in slide-in-from-bottom-2 duration-150"
      role="listbox"
      aria-label="File Mention Suggestions"
    >
      <div className="max-h-64 overflow-y-auto py-1 scrollbar-thin">
        {loading && items.length === 0 ? (
          <div className="px-3 py-2 text-xs text-zinc-500 font-sans">Searching files…</div>
        ) : items.length === 0 ? (
          <div className="px-3 py-2 text-xs text-zinc-500 font-sans">
            {query ? (
              <>
                No matching file for <span className="font-mono text-zinc-300">@{query}</span>
              </>
            ) : (
              'Type to search workspace or /path for computer'
            )}
          </div>
        ) : (
          items.map((item, idx) => {
            const isSelected = idx === activeIndex;
            return (
              <button
                key={`${item.source}:${item.fullPath}`}
                ref={isSelected ? activeRef : undefined}
                type="button"
                role="option"
                aria-selected={isSelected}
                onMouseEnter={() => onHoverIndex(idx)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  onSelect(item);
                }}
                className={`w-full px-3 py-1.5 text-left flex items-center gap-2.5 transition-colors cursor-pointer ${
                  isSelected
                    ? 'bg-white/[0.08] text-white'
                    : 'text-zinc-200 hover:bg-white/[0.05]'
                }`}
              >
                {item.isDirectory ? (
                  <svg className="w-3.5 h-3.5 text-zinc-400 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7z" />
                  </svg>
                ) : (
                  <svg className="w-3.5 h-3.5 text-zinc-400 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" />
                    <polyline points="14 2 14 8 20 8" />
                  </svg>
                )}
                <span className="text-[12.5px] font-medium text-zinc-100 shrink-0 max-w-[38%] truncate">
                  {item.isDirectory ? `${item.label}/` : item.label}
                </span>
                <span className="text-[12px] text-zinc-500 truncate min-w-0 flex-1">
                  {item.relativePath}
                </span>
                {item.source === 'computer' && (
                  <span className="text-[11px] text-zinc-500 shrink-0 ml-1">host</span>
                )}
              </button>
            );
          })
        )}

        <button
          type="button"
          onMouseDown={(e) => {
            e.preventDefault();
            onBrowseComputer();
          }}
          className="w-full px-3 py-1.5 text-left flex items-center gap-2.5 border-t border-white/[0.06] mt-1 pt-1.5 text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.05] transition-colors cursor-pointer"
        >
          <svg className="w-3.5 h-3.5 text-zinc-400 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
          </svg>
          <span className="text-[12.5px] font-medium shrink-0">Browse computer…</span>
          <span className="text-[12px] text-zinc-500 truncate min-w-0 flex-1">Select any local file</span>
          <span className="text-[11px] font-mono text-zinc-500 shrink-0 ml-1">/ or ~/</span>
        </button>
      </div>
    </div>
  );
};
