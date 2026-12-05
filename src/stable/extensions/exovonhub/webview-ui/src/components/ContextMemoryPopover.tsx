import type { ThreadTokenStats } from '../utils/threadTokenStats';

interface QuotaInfo {
  usedPercentage: number;
  dailyLimit: number;
  tokensUsed: number;
  currentTier: string;
  modelsUsed: string[];
  resetsIn: string;
}

interface ContextMemoryPopoverProps {
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  selectedModel?: string;
  currentContextTokens?: number;
  maxContextTokens?: number;
  tokenStats?: ThreadTokenStats;
  quotaInfo?: QuotaInfo | null;
  isAgentThinking: boolean;
  isCompactingContext: boolean;
  hasCompactableContent: boolean;
  isCompacted: boolean;
  onCompactContext: () => void;
  onClearContext: () => void;
}

export function ContextMemoryPopover({
  open,
  onToggle,
  onClose,
  selectedModel,
  currentContextTokens,
  maxContextTokens,
  tokenStats,
  quotaInfo,
  isAgentThinking,
  isCompactingContext,
  hasCompactableContent,
  isCompacted,
  onCompactContext,
  onClearContext,
}: ContextMemoryPopoverProps) {
  const isLocal = Boolean(selectedModel?.startsWith('local:'));
  const maxTokens = maxContextTokens || 8192;
  const currentTokens = currentContextTokens || tokenStats?.activeContextTokens || 0;
  const sessionTotalTokens = tokenStats?.sessionTotalTokens || 0;
  const lastCompaction = tokenStats?.lastCompaction || null;
  const totalSavedTokens = tokenStats?.totalSavedTokens || 0;
  const rawPct = isLocal ? (currentTokens / maxTokens) * 100 : (quotaInfo?.usedPercentage || 0);
  const pct = Math.min(100, Math.round(rawPct));
  const pctLabel = isLocal && currentTokens > 0 && rawPct < 1 ? '<1%' : `${pct}%`;
  const barWidth = isLocal && currentTokens === 0 ? '0%' : `${Math.min(100, Math.max(currentTokens > 0 || !isLocal ? 2 : 0, rawPct))}%`;

  const radius = 6;
  const dasharray = 2 * Math.PI * radius;
  const dashoffset = dasharray * ((100 - pct) / 100);
  const colorClass = pct > 92 ? 'text-red-400' : pct >= 85 ? 'text-amber-400' : 'text-emerald-400';
  const compactDisabled = isAgentThinking || isCompactingContext || !hasCompactableContent;
  void isCompacted;
  void totalSavedTokens;

  return (
    <div className="min-[360px]:relative shrink-0">
      <button
        onClick={onToggle}
        className="flex items-center gap-1.5 px-1.5 py-1 rounded-md text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.06] transition-colors cursor-pointer focus:outline-none"
        title={isLocal ? 'Local Context Window Usage' : 'Daily Quota Usage'}
      >
        <svg className="w-3.5 h-3.5 -rotate-90 transform" viewBox="0 0 16 16">
          <circle cx="8" cy="8" r={radius} stroke="currentColor" strokeWidth="2.5" fill="transparent" className="text-white/20" />
          <circle
            cx="8"
            cy="8"
            r={radius}
            stroke="currentColor"
            strokeWidth="2.5"
            fill="transparent"
            strokeDasharray={dasharray}
            strokeDashoffset={dashoffset}
            strokeLinecap="round"
            className={`${colorClass} transition-all duration-700 ease-out`}
          />
        </svg>
        <span className="text-[11px] font-mono">{pctLabel}</span>
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={onClose} />
          <div className="absolute right-0 bottom-full mb-2 bg-[#141416]/80 backdrop-blur-md border border-white/[0.08] rounded-xl p-2.5 w-52 shadow-xl z-50 text-zinc-200 select-none animate-in fade-in slide-in-from-bottom-2 duration-150">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-zinc-300">{isLocal ? 'Context' : 'Quota'}</span>
              <span className="text-[11px] font-mono text-zinc-200">{pctLabel}</span>
            </div>

            <div className="w-full h-[2px] bg-white/[0.08] rounded-full overflow-hidden my-1.5">
              <div
                className="bg-zinc-300 h-full transition-all duration-300"
                style={{ width: barWidth }}
              />
            </div>

            <div className="space-y-1 text-[11px] font-mono">
              {isLocal ? (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-500">Active</span>
                  <span className="text-zinc-200">{currentTokens.toLocaleString()} / {maxTokens.toLocaleString()}</span>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-500">Resets</span>
                  <span className="text-zinc-200">{quotaInfo?.resetsIn || '24h 00m'}</span>
                </div>
              )}
              {sessionTotalTokens > 0 && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-500">Session</span>
                  <span className="text-zinc-200">{sessionTotalTokens.toLocaleString()}</span>
                </div>
              )}
              {isLocal && lastCompaction && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-500">Saved</span>
                  <span className="text-zinc-300">~{lastCompaction.beforeTokens.toLocaleString()} → ~{lastCompaction.afterTokens.toLocaleString()}</span>
                </div>
              )}
            </div>

            {isLocal && (
              <div className="mt-2 pt-1.5 border-t border-white/[0.06] flex items-center justify-between gap-1">
                <button
                  onClick={() => { onCompactContext(); onClose(); }}
                  disabled={compactDisabled}
                  className="flex items-center gap-1.5 px-1.5 py-1 rounded-md text-[11px] font-medium text-zinc-300 hover:text-white hover:bg-white/[0.06] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                  title={isCompactingContext ? 'Compacting context with LLM...' : !hasCompactableContent ? 'No uncompacted turns to distill' : 'Compact context'}
                >
                  {isCompactingContext ? (
                    <span className="w-3 h-3 border-2 border-zinc-400 border-t-transparent rounded-full animate-spin" />
                  ) : (
                    <svg className="w-3 h-3 text-zinc-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.7}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
                    </svg>
                  )}
                  <span>{isCompactingContext ? 'Compacting…' : 'Compact'}</span>
                </button>
                <button
                  onClick={() => { onClearContext(); onClose(); }}
                  className="flex items-center gap-1 px-1.5 py-1 rounded-md text-[11px] text-zinc-500 hover:text-rose-300 hover:bg-white/[0.05] transition-colors cursor-pointer"
                  title="Clear active LLM context"
                >
                  <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.7}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                  </svg>
                  <span>Clear</span>
                </button>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
