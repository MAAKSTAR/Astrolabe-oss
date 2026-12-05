import {
  formatReasoningEffortLabel,
  type ReasoningCapabilities,
  type ReasoningEffort,
  type ReasoningMode,
} from '../../utils/reasoningSupport';

export interface TextLlmReasoningControlsProps {
  capabilities: ReasoningCapabilities;
  reasoningMode: ReasoningMode;
  setReasoningMode: (mode: ReasoningMode) => void;
  reasoningEffort: ReasoningEffort;
  setReasoningEffort: (effort: ReasoningEffort) => void;
}

const MODE_LABELS: Record<ReasoningMode, string> = {
  auto: 'Auto',
  on: 'On',
  off: 'Off',
};

export function TextLlmReasoningControls({
  capabilities,
  reasoningMode,
  setReasoningMode,
  reasoningEffort,
  setReasoningEffort,
}: TextLlmReasoningControlsProps) {
  if (!capabilities.supported) {
    return (
      <div className="bg-[#141416] border border-white/10 rounded-xl p-4">
        <h4 className="text-xs font-bold text-white uppercase tracking-wider">Thinking & Reasoning</h4>
        <p className="text-[11px] text-zinc-500 mt-1">
          Not supported by this model&apos;s chat template or architecture.
        </p>
      </div>
    );
  }

  const supportedModes = capabilities.modes;
  const supportedEfforts = capabilities.efforts;
  const effectiveMode: ReasoningMode = supportedModes.includes(reasoningMode)
    ? reasoningMode
    : supportedModes[0] || 'on';
  const effectiveEffort: ReasoningEffort = supportedEfforts.includes(reasoningEffort)
    ? reasoningEffort
    : 'auto';

  return (
    <div className="bg-[#141416] border border-white/10 rounded-xl p-4 space-y-3">
      <div>
        <h4 className="text-xs font-bold text-white uppercase tracking-wider">Thinking & Reasoning</h4>
        <p className="text-[11px] text-zinc-400 mt-0.5">
          {capabilities.efforts.length > 0
            ? 'Configure supported thinking mode and reasoning effort levels for this model.'
            : capabilities.canToggle
              ? 'This model supports toggling thinking on or off (no effort tiers exposed).'
              : 'This model uses native always-on thinking (toggle and effort are fixed by template).'}
        </p>
      </div>

      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-3">
          <span className="text-xs text-zinc-300 font-medium">Mode</span>
          {capabilities.canToggle ? (
            <div className="flex items-center gap-1">
              {supportedModes.map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setReasoningMode(mode)}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                    effectiveMode === mode
                      ? 'bg-white/[0.12] text-white'
                      : 'text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.05]'
                  }`}
                >
                  {MODE_LABELS[mode]}
                </button>
              ))}
            </div>
          ) : (
            <span className="px-2.5 py-1 rounded-md text-xs font-medium bg-white/[0.06] text-zinc-300">
              Always On
            </span>
          )}
        </div>

        {supportedEfforts.length > 0 && (
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs text-zinc-300 font-medium">Effort</span>
            <div className="flex items-center gap-1 flex-wrap justify-end">
              {supportedEfforts.map((effort) => (
                <button
                  key={effort}
                  type="button"
                  disabled={effectiveMode === 'off'}
                  onClick={() => setReasoningEffort(effort)}
                  className={`px-2 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
                    effectiveEffort === effort && effectiveMode !== 'off'
                      ? 'bg-white/[0.12] text-white'
                      : 'text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.05]'
                  }`}
                >
                  {formatReasoningEffortLabel(effort, false)}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
