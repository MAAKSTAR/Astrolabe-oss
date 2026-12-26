import { useState } from 'react';
import { CodeEditIcon, TerminalCommandIcon } from './icons/AnimatedToolIcons';

export interface CommandApprovalCardProps {
  command: string;
  onDecision: (approved: boolean) => void;
}

export function CommandApprovalCard({ command, onDecision }: CommandApprovalCardProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    try {
      navigator.clipboard?.writeText(command);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Ignore clipboard denials inside sandboxed webviews
    }
  };

  return (
    <div className="mt-2 w-full rounded-xl bg-white/[0.025] border border-white/[0.08] overflow-hidden select-none">
      {/* Header */}
      <div className="px-3 py-2 flex items-center justify-between gap-2 border-b border-white/[0.06]">
        <div className="flex items-center gap-2 min-w-0">
          <TerminalCommandIcon status="running" className="w-3.5 h-3.5 text-zinc-300 shrink-0" />
          <span className="text-[12px] font-medium text-zinc-100">Run command</span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleCopy}
            className="text-[10.5px] text-zinc-500 hover:text-zinc-200 transition-colors cursor-pointer"
            title="Copy command"
          >
            {copied ? 'Copied' : 'Copy'}
          </button>
          <span className="w-1 h-1 rounded-full bg-white/15" />
          <span className="inline-flex items-center gap-1.5 text-[10.5px] text-amber-300/90">
            <span className="w-1.5 h-1.5 rounded-full bg-amber-400/90" />
            Needs approval
          </span>
        </div>
      </div>

      {/* Command Body — clean horizontal & vertical scroll instead of mid-word breaking */}
      <div className="px-3 py-2.5">
        <div className="pl-2.5 border-l-2 border-white/20 font-mono text-[11.5px] leading-relaxed text-zinc-100 select-all whitespace-pre overflow-x-auto overflow-y-auto max-h-40 astrolabe-card-scroll pb-1">
          <span className="text-zinc-500 select-none mr-1.5">$</span>
          {command}
        </div>
      </div>

      {/* Action Footer */}
      <div className="px-3 py-2 flex items-center justify-end gap-2 border-t border-white/[0.06] bg-white/[0.015]">
        <button
          type="button"
          aria-label="Reject command execution"
          onClick={() => onDecision(false)}
          className="px-2.5 py-1 rounded-md text-[11.5px] font-medium text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.07] transition-colors cursor-pointer"
        >
          Reject
        </button>
        <button
          type="button"
          aria-label="Approve command execution"
          onClick={() => onDecision(true)}
          className="px-3 py-1 rounded-md text-[11.5px] font-semibold bg-zinc-100 hover:bg-white text-zinc-950 transition-colors inline-flex items-center gap-1.5 cursor-pointer"
        >
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="20 6 9 17 4 12" />
          </svg>
          Approve
        </button>
      </div>
    </div>
  );
}

export interface FileApprovalCardProps {
  changeType?: string;
  filePath: string;
  details?: string;
  onViewDiff: () => void;
  onDecision: (approved: boolean) => void;
}

export function FileApprovalCard({
  changeType,
  filePath,
  details,
  onViewDiff,
  onDecision,
}: FileApprovalCardProps) {
  return (
    <div className="mt-2 w-full rounded-xl bg-white/[0.025] border border-white/[0.08] overflow-hidden select-none">
      {/* Header */}
      <div className="px-3 py-2 flex items-center justify-between gap-2 border-b border-white/[0.06]">
        <div className="flex items-center gap-2 min-w-0">
          <CodeEditIcon status="running" className="w-3.5 h-3.5 text-zinc-300 shrink-0" />
          <span className="text-[12px] font-medium text-zinc-100 capitalize">
            {changeType || 'Edit'} file
          </span>
        </div>
        <span className="inline-flex items-center gap-1.5 text-[10.5px] text-amber-300/90 shrink-0">
          <span className="w-1.5 h-1.5 rounded-full bg-amber-400/90" />
          Needs approval
        </span>
      </div>

      {/* File Path + Details */}
      <div className="px-3 py-2.5 space-y-2">
        <div className="pl-2.5 border-l-2 border-white/20 font-mono text-[11.5px] text-zinc-100 overflow-x-auto astrolabe-card-scroll whitespace-nowrap pb-0.5 select-all">
          {filePath}
        </div>
        {details && (
          <p className="text-[11px] text-zinc-400 leading-relaxed whitespace-pre-wrap break-words">
            {details}
          </p>
        )}
      </div>

      {/* Action Footer */}
      <div className="px-3 py-2 flex items-center justify-between gap-2 border-t border-white/[0.06] bg-white/[0.015]">
        <button
          type="button"
          onClick={onViewDiff}
          className="px-2 py-1 rounded-md text-[11px] font-medium text-zinc-300 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
        >
          View diff
        </button>
        <div className="flex items-center gap-2">
          <button
            type="button"
            aria-label="Reject file edit"
            onClick={() => onDecision(false)}
            className="px-2.5 py-1 rounded-md text-[11.5px] font-medium text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.07] transition-colors cursor-pointer"
          >
            Reject
          </button>
          <button
            type="button"
            aria-label="Approve file edit"
            onClick={() => onDecision(true)}
            className="px-3 py-1 rounded-md text-[11.5px] font-semibold bg-zinc-100 hover:bg-white text-zinc-950 transition-colors inline-flex items-center gap-1.5 cursor-pointer"
          >
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="20 6 9 17 4 12" />
            </svg>
            Approve
          </button>
        </div>
      </div>
    </div>
  );
}
