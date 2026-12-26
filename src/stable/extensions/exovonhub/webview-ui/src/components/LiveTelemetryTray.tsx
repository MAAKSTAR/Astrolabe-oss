import type React from 'react';

export type TelemetryPhase =
  | 'idle'
  | 'prefilling'
  | 'thinking'
  | 'decoding'
  | 'tool_calling';

export interface LiveTelemetrySnapshot {
  phase: TelemetryPhase;
  modelName?: string;
  decodeTps?: number;
  avgDecodeTps?: number;
  prefillTps?: number;
  promptTokens?: number;
  promptProcessed?: number;
  promptEvalTokens?: number;
  cachedTokens?: number;
  prefillTimeMs?: number;
  generatedTokens?: number;
  decodeTimeMs?: number;
  updatedAt: number;
}

export interface LiveTelemetryTrayProps {
  telemetry: LiveTelemetrySnapshot | null | undefined;
  open?: boolean;
  onClose: () => void;
}

const PHASE_LABEL: Record<TelemetryPhase, string> = {
  idle: 'Idle',
  prefilling: 'Prefilling',
  thinking: 'Thinking',
  decoding: 'Decoding',
  tool_calling: 'Tool Call',
};

function formatDuration(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms) || ms <= 0) return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatTps(tps: number | undefined): string {
  if (tps === undefined || !Number.isFinite(tps) || tps <= 0) return '—';
  return tps >= 100 ? tps.toFixed(0) : tps.toFixed(1);
}

function formatCount(n: number | undefined): string {
  if (n === undefined || !Number.isFinite(n)) return '—';
  return Math.round(n).toLocaleString();
}

export const LiveTelemetryTray: React.FC<LiveTelemetryTrayProps> = ({
  telemetry,
  open = true,
  onClose,
}) => {
  if (!open) return null;

  const snap: LiveTelemetrySnapshot = telemetry ?? {
    phase: 'idle',
    updatedAt: Date.now(),
  };
  const phaseLabel = PHASE_LABEL[snap.phase] ?? 'Idle';
  const isActive = snap.phase !== 'idle';

  const displayDecodeTps =
    snap.phase === 'idle'
      ? (snap.avgDecodeTps ?? snap.decodeTps)
      : (snap.decodeTps ?? snap.avgDecodeTps);

  const evalOrProcessed = snap.promptEvalTokens ?? snap.promptProcessed;
  const promptTotal = snap.promptTokens;
  const hasPromptTotal = promptTotal !== undefined && promptTotal > 0;
  const prefillPct =
    snap.phase === 'prefilling' && hasPromptTotal && snap.promptProcessed !== undefined
      ? Math.min(100, Math.max(0, Math.round((snap.promptProcessed / promptTotal) * 100)))
      : 0;

  return (
    <div
      className="bg-white/[0.025] backdrop-blur-sm border border-white/[0.08] rounded-xl px-3 py-2 text-xs text-zinc-200 select-none"
      role="region"
      aria-label="Live inference telemetry"
      title={snap.modelName || undefined}
    >
      <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-white/[0.06]">
        <span
          className={`text-[11px] font-medium tracking-wide ${
            isActive ? 'text-zinc-200' : 'text-zinc-500'
          }`}
        >
          {phaseLabel}
        </span>
        <div className="flex items-center gap-2 shrink-0">
          {snap.cachedTokens !== undefined && snap.cachedTokens > 0 && (
            <span className="font-mono text-[10.5px] text-zinc-400 tabular-nums">
              {formatCount(snap.cachedTokens)} cached
            </span>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close live telemetry tray"
            title="Close"
            className="rounded px-1 py-0.5 text-zinc-500 hover:text-zinc-200 hover:bg-white/[0.06] transition-colors cursor-pointer leading-none"
          >
            ×
          </button>
        </div>
      </div>

      <div className="pt-2 flex items-center justify-between gap-4 font-mono tabular-nums">
        <div className="min-w-0">
          <div className="flex items-baseline gap-1.5">
            <span className="text-[10px] uppercase tracking-wider text-zinc-500">Decode</span>
            <span className="text-[14px] font-medium text-zinc-100 leading-none">
              {formatTps(displayDecodeTps)}
            </span>
            <span className="text-[10.5px] text-zinc-500">t/s</span>
          </div>
          <div className="mt-1 text-[10.5px] text-zinc-500 truncate">
            {snap.generatedTokens !== undefined ? `${formatCount(snap.generatedTokens)} tok` : '—'}
            {snap.decodeTimeMs !== undefined && snap.decodeTimeMs > 0 && ` · ${formatDuration(snap.decodeTimeMs)}`}
          </div>
        </div>

        <div className="h-7 w-px bg-white/[0.06] shrink-0" />

        <div className="min-w-0 text-right">
          <div className="flex items-baseline justify-end gap-1.5">
            <span className="text-[10px] uppercase tracking-wider text-zinc-500">Prefill</span>
            <span className="text-[14px] font-medium text-zinc-100 leading-none">
              {formatTps(snap.prefillTps)}
            </span>
            <span className="text-[10.5px] text-zinc-500">t/s</span>
          </div>
          <div className="mt-1 text-[10.5px] text-zinc-500 truncate">
            {evalOrProcessed !== undefined || hasPromptTotal
              ? `${formatCount(evalOrProcessed)}/${formatCount(promptTotal)}`
              : '—'}
            {snap.prefillTimeMs !== undefined && snap.prefillTimeMs > 0 && ` · ${formatDuration(snap.prefillTimeMs)}`}
          </div>
        </div>
      </div>

      {snap.phase === 'prefilling' && hasPromptTotal && (
        <div className="mt-2 h-[2px] w-full overflow-hidden rounded-full bg-white/[0.07]">
          <div
            className="h-full rounded-full bg-zinc-300/80 transition-all duration-150"
            style={{ width: `${prefillPct}%` }}
          />
        </div>
      )}
    </div>
  );
};
