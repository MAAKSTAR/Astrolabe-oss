import {
  formatBackendLabel,
  getCapabilityBadges,
  getModelRuntimeCompatibilityWarning,
  type RuntimeCapabilities,
  type RuntimeCatalogEntry,
} from './runtimeTypes';

export interface TextLlmRuntimeSelectorProps {
  runtimes: RuntimeCatalogEntry[];
  defaultRuntime: RuntimeCatalogEntry | null;
  selectedRuntime: RuntimeCatalogEntry | null;
  capabilities: RuntimeCapabilities;
  runtimeId: string;
  setRuntimeId: (id: string) => void;
  modelMeta: {
    quant?: string;
    basename?: string;
    cleanId?: string;
    format?: string;
  };
}

export function TextLlmRuntimeSelector({
  runtimes,
  defaultRuntime,
  selectedRuntime,
  capabilities,
  runtimeId,
  setRuntimeId,
  modelMeta,
}: TextLlmRuntimeSelectorProps) {
  const compatibility = getModelRuntimeCompatibilityWarning(selectedRuntime, modelMeta);
  const prismRuntime = runtimes.find(
    (r) =>
      r.id.toLowerCase().includes('prism') ||
      r.supported_formats.some((f) => /ptq1_0|pq2_0/i.test(f)),
  );
  const capBadges = selectedRuntime ? getCapabilityBadges(capabilities) : [];

  return (
    <div className="bg-[#141416] border border-white/10 rounded-xl p-4 space-y-3">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <label className="text-xs font-semibold text-zinc-100 block">Runtime / Engine</label>
          <span className="text-[11px] text-zinc-400 block">
            Override the default inference engine for this model
          </span>
        </div>
        {selectedRuntime && (
          <span className="text-[11px] font-mono text-zinc-300 bg-zinc-900 border border-white/10 rounded-md px-2 py-0.5 self-start sm:self-auto">
            {selectedRuntime.selected_backend
              ? formatBackendLabel(selectedRuntime.selected_backend)
              : selectedRuntime.source_type}
          </span>
        )}
      </div>

      <select
        value={runtimeId}
        onChange={(e) => setRuntimeId(e.target.value)}
        className="w-full bg-zinc-900 border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-white/40 cursor-pointer"
      >
        <option value="">
          {defaultRuntime
            ? `Use System Default (${defaultRuntime.name})`
            : 'Use System Default Runtime'}
        </option>
        {runtimes.map((rt) => (
          <option key={rt.id} value={rt.id}>
            {rt.name}
            {rt.selected_backend ? ` [${rt.selected_backend}]` : ''}
            {rt.installed || rt.source_type === 'external_url' ? '' : ' (Not Installed)'}
          </option>
        ))}
      </select>

      {capBadges.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {capBadges.map((badge) => (
            <span
              key={badge}
              className="px-2 py-0.5 rounded bg-zinc-900/90 text-zinc-300 text-[10px] border border-white/5"
            >
              {badge}
            </span>
          ))}
        </div>
      )}

      {compatibility && (
        <div
          className={`rounded-lg px-3 py-2.5 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2 border ${
            compatibility.level === 'warning'
              ? 'bg-amber-500/10 border-amber-500/30 text-amber-200'
              : 'bg-zinc-900 border-white/15 text-zinc-200'
          }`}
        >
          <span>{compatibility.message}</span>
          {compatibility.suggestPrism && prismRuntime && (
            <button
              type="button"
              onClick={() => setRuntimeId(prismRuntime.id)}
              className="px-2.5 py-1 rounded-md text-[11px] font-semibold bg-white text-zinc-950 hover:bg-zinc-200 transition-colors cursor-pointer shrink-0"
            >
              Use {prismRuntime.name}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
