import {
  formatReasoningEffortLabel,
  type ReasoningCapabilities,
  type ReasoningEffort,
  type ReasoningMode,
} from '../utils/reasoningSupport';

export interface ReasoningPopoverProps {
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  capabilities: ReasoningCapabilities;
  reasoningMode: ReasoningMode;
  reasoningEffort: ReasoningEffort;
  onChangeMode: (mode: ReasoningMode) => void;
  onChangeEffort: (effort: ReasoningEffort) => void;
}

const MODE_LABELS: Record<ReasoningMode, string> = {
  auto: 'Auto',
  on: 'On',
  off: 'Off',
};

export function ReasoningPopover({
  open,
  onToggle,
  onClose,
  capabilities,
  reasoningMode,
  reasoningEffort,
  onChangeMode,
  onChangeEffort,
}: ReasoningPopoverProps) {
  if (!capabilities.supported) {
    return null;
  }

  const supportedModes = capabilities.modes;
  const supportedEfforts = capabilities.efforts;
  const effectiveMode: ReasoningMode = supportedModes.includes(reasoningMode)
    ? reasoningMode
    : supportedModes[0] || 'on';
  const effectiveEffort: ReasoningEffort = supportedEfforts.includes(reasoningEffort)
    ? reasoningEffort
    : 'auto';

  const triggerLabel =
    effectiveMode === 'off'
      ? 'Think · Off'
      : supportedEfforts.length > 0 && effectiveEffort !== 'auto'
        ? `Think · ${formatReasoningEffortLabel(effectiveEffort, true)}`
        : effectiveMode === 'on'
          ? 'Think · On'
          : 'Think · Auto';

  const effortColsClass =
    supportedEfforts.length <= 2
      ? 'grid-cols-2'
      : supportedEfforts.length === 3
        ? 'grid-cols-3'
        : supportedEfforts.length === 4
          ? 'grid-cols-4'
          : 'grid-cols-4';

  const modeColsClass =
    supportedModes.length <= 1
      ? 'grid-cols-1'
      : supportedModes.length === 2
        ? 'grid-cols-2'
        : 'grid-cols-3';

  return (
    <div className="min-[360px]:relative shrink-0">
      <button
        type="button"
        onClick={onToggle}
        className={`flex items-center gap-1 px-1.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
          effectiveMode === 'off'
            ? 'text-zinc-500 hover:text-zinc-300 hover:bg-white/[0.06]'
            : 'text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06]'
        }`}
        title="Configure Thinking Mode & Reasoning Effort"
      >
        <svg className="w-3 h-3 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M9.5 2A2.5 2.5 0 0 1 12 4.5v15a2.5 2.5 0 0 1-4.96.44 2.5 2.5 0 0 1-2.96-3.08 3 3 0 0 1-.34-5.58 2.5 2.5 0 0 1 1.32-4.24 2.5 2.5 0 0 1 4.44-5.04Z" />
          <path strokeLinecap="round" strokeLinejoin="round" d="M14.5 2A2.5 2.5 0 0 0 12 4.5v15a2.5 2.5 0 0 0 4.96.44 2.5 2.5 0 0 0 2.96-3.08 3 3 0 0 0 .34-5.58 2.5 2.5 0 0 0-1.32-4.24 2.5 2.5 0 0 0-4.44-5.04Z" />
        </svg>
        <span className="whitespace-nowrap">{triggerLabel}</span>
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={onClose} />
          <div className="absolute right-0 bottom-full mb-2 bg-[#141416]/90 backdrop-blur-md border border-white/[0.08] rounded-xl p-2.5 w-56 shadow-xl z-50 text-zinc-200 select-none animate-in fade-in slide-in-from-bottom-2 duration-150 space-y-2.5">
            <div>
              <div className="text-[11px] font-medium text-zinc-400 mb-1">Thinking</div>
              {capabilities.canToggle ? (
                <div className={`grid ${modeColsClass} gap-1`}>
                  {supportedModes.map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => onChangeMode(m)}
                      className={`py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                        effectiveMode === m
                          ? 'bg-white/[0.12] text-white'
                          : 'text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.05]'
                      }`}
                    >
                      {MODE_LABELS[m]}
                    </button>
                  ))}
                </div>
              ) : (
                <div className="flex items-center justify-between px-2 py-1 rounded-md bg-white/[0.05] text-[11px] text-zinc-300">
                  <span>Always On</span>
                  <span className="text-[10px] text-zinc-500">Model-native</span>
                </div>
              )}
            </div>

            {supportedEfforts.length > 0 && (
              <div>
                <div className="text-[11px] font-medium text-zinc-400 mb-1">Effort</div>
                <div className={`grid ${effortColsClass} gap-1`}>
                  {supportedEfforts.map((e) => (
                    <button
                      key={e}
                      type="button"
                      disabled={effectiveMode === 'off'}
                      onClick={() => onChangeEffort(e)}
                      className={`py-1 px-1 rounded-md text-[10.5px] font-medium transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
                        effectiveEffort === e && effectiveMode !== 'off'
                          ? 'bg-white/[0.12] text-white'
                          : 'text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.05]'
                      }`}
                    >
                      {formatReasoningEffortLabel(e, true)}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
