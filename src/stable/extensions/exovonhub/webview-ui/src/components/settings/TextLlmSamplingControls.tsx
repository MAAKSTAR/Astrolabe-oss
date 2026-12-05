export interface TextLlmSamplingValues {
  temperature: number;
  topP: number;
  topK: number;
  minP: number;
  repeatPenalty: number;
  frequencyPenalty: number;
  presencePenalty: number;
}

export interface TextLlmSamplingControlsProps extends TextLlmSamplingValues {
  supportsRepeatPenalty: boolean;
  setTemperature: (val: number) => void;
  setTopP: (val: number) => void;
  setTopK: (val: number) => void;
  setMinP: (val: number) => void;
  setRepeatPenalty: (val: number) => void;
  setFrequencyPenalty: (val: number) => void;
  setPresencePenalty: (val: number) => void;
}

const SAMPLING_PRESETS: Array<{ label: string; values: TextLlmSamplingValues }> = [
  {
    label: 'Reasoning / Looped',
    values: {
      temperature: 1.0,
      topP: 1.0,
      topK: 0,
      minP: 0.0,
      repeatPenalty: 1.0,
      frequencyPenalty: 0.0,
      presencePenalty: 0.0,
    },
  },
  {
    label: 'Balanced',
    values: {
      temperature: 0.7,
      topP: 0.95,
      topK: 40,
      minP: 0.05,
      repeatPenalty: 1.05,
      frequencyPenalty: 0.0,
      presencePenalty: 0.0,
    },
  },
  {
    label: 'Precise Coding',
    values: {
      temperature: 0.2,
      topP: 0.9,
      topK: 20,
      minP: 0.05,
      repeatPenalty: 1.0,
      frequencyPenalty: 0.0,
      presencePenalty: 0.0,
    },
  },
];

function isPresetActive(a: TextLlmSamplingValues, b: TextLlmSamplingValues): boolean {
  return (
    Math.abs(a.temperature - b.temperature) < 0.005 &&
    Math.abs(a.topP - b.topP) < 0.005 &&
    a.topK === b.topK &&
    Math.abs(a.minP - b.minP) < 0.005 &&
    Math.abs(a.repeatPenalty - b.repeatPenalty) < 0.005 &&
    Math.abs(a.frequencyPenalty - b.frequencyPenalty) < 0.005 &&
    Math.abs(a.presencePenalty - b.presencePenalty) < 0.005
  );
}

export function TextLlmSamplingControls({
  supportsRepeatPenalty,
  temperature,
  setTemperature,
  topP,
  setTopP,
  topK,
  setTopK,
  minP,
  setMinP,
  repeatPenalty,
  setRepeatPenalty,
  frequencyPenalty,
  setFrequencyPenalty,
  presencePenalty,
  setPresencePenalty,
}: TextLlmSamplingControlsProps) {
  const current: TextLlmSamplingValues = {
    temperature,
    topP,
    topK,
    minP,
    repeatPenalty,
    frequencyPenalty,
    presencePenalty,
  };

  const applyPreset = (vals: TextLlmSamplingValues) => {
    setTemperature(vals.temperature);
    setTopP(vals.topP);
    setTopK(vals.topK);
    setMinP(vals.minP);
    setRepeatPenalty(vals.repeatPenalty);
    setFrequencyPenalty(vals.frequencyPenalty);
    setPresencePenalty(vals.presencePenalty);
  };

  const sliders = [
    {
      label: 'Temperature',
      hint: '0.0 = deterministic, 0.7 = balanced, 1.0+ = creative',
      min: 0.0,
      max: 2.0,
      step: 0.05,
      value: temperature,
      display: temperature.toFixed(2),
      onChange: setTemperature,
      visible: true,
    },
    {
      label: 'Top-P',
      hint: 'Nucleus probability mass cutoff',
      min: 0.05,
      max: 1.0,
      step: 0.05,
      value: topP,
      display: topP.toFixed(2),
      onChange: setTopP,
      visible: true,
    },
    {
      label: 'Top-K',
      hint: 'Limit candidate tokens per step (0 = Disabled)',
      min: 0,
      max: 200,
      step: 5,
      value: topK,
      display: topK === 0 ? 'Disabled' : String(topK),
      onChange: (v: number) => setTopK(Math.round(v)),
      visible: true,
    },
    {
      label: 'Min-P',
      hint: 'Relative probability floor (0.00 = Disabled)',
      min: 0.0,
      max: 0.5,
      step: 0.01,
      value: minP,
      display: minP === 0 ? 'Disabled' : minP.toFixed(2),
      onChange: setMinP,
      visible: true,
    },
    {
      label: 'Repeat Penalty',
      hint: 'Penalize repeated tokens (1.00 = Off)',
      min: 0.9,
      max: 1.5,
      step: 0.01,
      value: repeatPenalty,
      display: Math.abs(repeatPenalty - 1.0) < 0.005 ? 'Off (1.00)' : repeatPenalty.toFixed(2),
      onChange: setRepeatPenalty,
      visible: supportsRepeatPenalty,
    },
    {
      label: 'Frequency Penalty',
      hint: 'OpenAI-style penalty proportional to token count',
      min: 0.0,
      max: 1.0,
      step: 0.05,
      value: frequencyPenalty,
      display: frequencyPenalty.toFixed(2),
      onChange: setFrequencyPenalty,
      visible: true,
    },
    {
      label: 'Presence Penalty',
      hint: 'OpenAI-style flat penalty for previously seen tokens',
      min: 0.0,
      max: 1.0,
      step: 0.05,
      value: presencePenalty,
      display: presencePenalty.toFixed(2),
      onChange: setPresencePenalty,
      visible: true,
    },
  ].filter((s) => s.visible);

  return (
    <div className="bg-[#141416] border border-white/10 rounded-xl p-4 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <label className="text-xs font-semibold text-zinc-100 block">
            Sampling &amp; Penalties
          </label>
          <span className="text-[11px] text-zinc-400 block">
            Neutral defaults (no hidden penalties) — pick a preset or fine-tune per model
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {SAMPLING_PRESETS.map((preset) => {
            const active = isPresetActive(current, preset.values);
            return (
              <button
                key={preset.label}
                type="button"
                onClick={() => applyPreset(preset.values)}
                className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-white text-zinc-950 font-semibold shadow-sm'
                    : 'bg-zinc-900 text-zinc-300 hover:text-white border border-white/10'
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-5 gap-y-3.5 pt-1">
        {sliders.map((s) => (
          <div key={s.label} className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <span className="text-xs font-medium text-zinc-200 block">{s.label}</span>
                <span className="text-[10px] text-zinc-500 block truncate">{s.hint}</span>
              </div>
              <span className="bg-zinc-900 text-white font-mono text-[11px] font-semibold px-2 py-0.5 rounded border border-white/10 shrink-0">
                {s.display}
              </span>
            </div>
            <input
              type="range"
              min={s.min}
              max={s.max}
              step={s.step}
              value={s.value}
              onChange={(e) => s.onChange(parseFloat(e.target.value))}
              className="w-full h-1.5 bg-zinc-800 rounded-lg appearance-none cursor-pointer accent-white"
            />
          </div>
        ))}
      </div>
    </div>
  );
}
