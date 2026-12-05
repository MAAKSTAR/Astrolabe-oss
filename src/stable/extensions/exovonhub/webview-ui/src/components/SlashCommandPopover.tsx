import React from 'react';
import type { SlashCommandOption } from '../utils/slashCommandMatch';

export interface SlashCommandPopoverProps {
  open: boolean;
  options: SlashCommandOption[];
  activeIndex: number;
  query: string;
  onSelect: (option: SlashCommandOption) => void;
  onHoverIndex: (index: number) => void;
}

export const SlashCommandPopover: React.FC<SlashCommandPopoverProps> = ({
  open,
  options,
  activeIndex,
  query,
  onSelect,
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
      role="listbox"
      aria-label="Slash skills and commands"
      className="absolute left-0 right-0 bottom-full mb-2 bg-[#141416]/95 backdrop-blur-md border border-white/[0.08] rounded-xl shadow-2xl z-50 overflow-hidden select-none animate-in fade-in slide-in-from-bottom-2 duration-150"
    >
      <div className="max-h-64 overflow-y-auto py-1 scrollbar-thin">
        {options.length === 0 ? (
          <div className="px-3 py-2 text-xs text-zinc-500 font-sans">
            No matching skill for <span className="font-mono text-zinc-300">/{query}</span>
          </div>
        ) : (
          options.map((opt, idx) => {
            const isSelected = idx === activeIndex;
            return (
              <button
                key={opt.key}
                ref={isSelected ? activeRef : undefined}
                type="button"
                role="option"
                aria-selected={isSelected}
                onMouseEnter={() => onHoverIndex(idx)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  onSelect(opt);
                }}
                className={`w-full px-3 py-1.5 text-left flex items-center gap-2.5 transition-colors cursor-pointer ${
                  isSelected
                    ? 'bg-white/[0.08] text-white'
                    : 'text-zinc-200 hover:bg-white/[0.05]'
                }`}
              >
                {opt.kind === 'skill' ? (
                  <svg className="w-3.5 h-3.5 text-zinc-400 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8}>
                    <rect x="4" y="4" width="16" height="16" rx="2" />
                    <path d="m10 9-3 3 3 3" />
                    <path d="m14 9 3 3-3 3" />
                  </svg>
                ) : (
                  <svg className="w-3.5 h-3.5 text-zinc-400 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8}>
                    <polyline points="4 17 10 11 4 5" />
                    <line x1="12" y1="19" x2="20" y2="19" />
                  </svg>
                )}
                <span className="text-[12.5px] font-medium text-zinc-100 shrink-0 max-w-[38%] truncate">
                  {opt.label}
                </span>
                <span className="text-[12px] text-zinc-500 truncate min-w-0 flex-1">
                  {opt.description}
                </span>
                {opt.badge && (
                  <span className="text-[11px] text-zinc-500 shrink-0 ml-1">
                    {opt.badge}
                  </span>
                )}
              </button>
            );
          })
        )}
      </div>
    </div>
  );
};
