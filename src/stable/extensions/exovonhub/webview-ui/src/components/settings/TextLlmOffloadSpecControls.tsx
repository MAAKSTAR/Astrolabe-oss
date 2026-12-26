export interface PleTableOption {
  id: string;
  name?: string;
  path?: string;
  relative_path?: string;
}

export interface TextLlmOffloadSpecControlsProps {
  modelMeta: {
    cleanId?: string;
    basename?: string;
    displayName?: string;
    architecture?: string;
  };
  useMmap: boolean;
  setUseMmap: (val: boolean) => void;
  setFlashAttn: (val: boolean) => void;
  availablePleTables: PleTableOption[];
  availableMmprojs: PleTableOption[];
  availableDraftModels?: PleTableOption[];
  lazyMode: 'auto' | 'on' | 'off';
  setLazyMode: (val: 'auto' | 'on' | 'off') => void;
  offloadPleToCpu: boolean;
  setOffloadPleToCpu: (val: boolean) => void;
  plePath: string;
  setPlePath: (val: string) => void;
  mmprojPath: string;
  setMmprojPath: (val: string) => void;
  overrideTensor: string;
  setOverrideTensor: (val: string) => void;
  speculativeType: string;
  setSpeculativeType: (val: string) => void;
  specDraftModel?: string;
  setSpecDraftModel?: (val: string) => void;
  specDraftNMax: number;
  setSpecDraftNMax: (val: number) => void;
  specDraftNMin: number;
  setSpecDraftNMin: (val: number) => void;
  lookupCachePath: string;
  setLookupCachePath: (val: string) => void;
}

const SPECULATIVE_MODES = [
  { value: 'none', label: 'None (Disabled)' },
  { value: 'draft-dflash2', label: 'DFlash2 Block-Diffusion Draft (draft-dflash2)', qwen4Rec: true },
  { value: 'draft-dflash', label: 'DFlash Block Draft (draft-dflash)' },
  { value: 'draft-mtp', label: 'Built-in MTP Head (draft-mtp)', qwen4Rec: true },
  { value: 'draft-dspark', label: 'DSpark Draft (draft-dspark)' },
  { value: 'draft-eagle3', label: 'EAGLE-3 Draft (draft-eagle3)' },
  { value: 'draft-simple', label: 'Draft Model (draft-simple)' },
  { value: 'ngram-cache', label: 'N-Gram Cache (ngram-cache)' },
  { value: 'ngram-simple', label: 'N-Gram Simple (ngram-simple)' },
  { value: 'ngram-mod', label: 'N-Gram Mod (ngram-mod)' },
  { value: 'ngram-map-k', label: 'N-Gram Map-K (ngram-map-k)' },
  { value: 'ngram-map-k4v', label: 'N-Gram Map-K4V (ngram-map-k4v)' },
];

const NEEDS_DRAFT_MODEL = new Set([
  'draft-dflash2',
  'draft-dflash',
  'draft-dspark',
  'draft-eagle3',
  'draft-simple',
]);

export function TextLlmOffloadSpecControls({
  modelMeta,
  useMmap,
  setUseMmap,
  setFlashAttn,
  availablePleTables,
  availableMmprojs,
  availableDraftModels = [],
  lazyMode,
  setLazyMode,
  offloadPleToCpu,
  setOffloadPleToCpu,
  plePath,
  setPlePath,
  mmprojPath,
  setMmprojPath,
  overrideTensor,
  setOverrideTensor,
  speculativeType,
  setSpeculativeType,
  specDraftModel = '',
  setSpecDraftModel,
  specDraftNMax,
  setSpecDraftNMax,
  specDraftNMin,
  setSpecDraftNMin,
  lookupCachePath,
  setLookupCachePath,
}: TextLlmOffloadSpecControlsProps) {
  const haystack = `${modelMeta.cleanId || ''} ${modelMeta.basename || ''} ${modelMeta.displayName || ''} ${modelMeta.architecture || ''}`;
  const isQwen4 = /qwen4|engram/i.test(haystack);
  const isNgram = speculativeType.startsWith('ngram-');
  const needsDraftModel = NEEDS_DRAFT_MODEL.has(speculativeType);
  const hasAnyOverride = Boolean(
    plePath.trim() || specDraftModel.trim() || lookupCachePath.trim() || overrideTensor.trim(),
  );

  const applyQwen4Preset = () => {
    setUseMmap(true);
    setFlashAttn(true);
    setLazyMode('on');
    setOffloadPleToCpu(true);
    setSpeculativeType('draft-mtp');
    setSpecDraftNMax(3);
    setSpecDraftNMin(0);
  };

  return (
    <div className="bg-[#141416] border border-white/10 rounded-xl p-4 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <label className="text-xs font-semibold text-zinc-100 block">
            SSD Offload &amp; Speculative Decoding
          </label>
          <span className="text-[11px] text-zinc-400 block">
            {isQwen4
              ? 'Optimized defaults for Qwen4 Engram + MTP'
              : 'Stream per-layer embeddings from SSD and configure draft decoding'}
          </span>
        </div>
        {isQwen4 && (
          <button
            type="button"
            onClick={applyQwen4Preset}
            className="bg-zinc-800 hover:bg-zinc-700 text-zinc-100 border border-white/10 rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer shrink-0"
          >
            Apply Qwen4 SSD + 2B MTP Preset
          </button>
        )}
      </div>

      {/* Section A: N-Gram / Engram (PLE) SSD Offload */}
      <div className="border-t border-white/10 pt-3.5 space-y-3">
        <div className="space-y-1.5">
          <span className="text-xs font-medium text-zinc-200 block">
            Lazy Tensor Loading (--lazy-mode)
          </span>
          <div className="grid grid-cols-3 gap-1.5">
            {(
              [
                ['auto', 'Auto (> 4 GiB)'],
                ['on', 'On (Stream from SSD)'],
                ['off', 'Off (Keep in RAM)'],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                disabled={!useMmap}
                onClick={() => setLazyMode(val)}
                className={`py-1.5 px-2 rounded-lg text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                  lazyMode === val
                    ? 'bg-white text-zinc-950 font-semibold'
                    : 'bg-zinc-900 text-zinc-300 hover:text-white border border-white/10'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          {!useMmap && (
            <div className="text-[11px] text-amber-300 bg-amber-500/10 border border-amber-500/25 rounded-lg px-2.5 py-1.5">
              Requires Memory Mapping (mmap) enabled above.
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-3 pt-1">
          <div className="min-w-0">
            <span className="text-xs font-medium text-zinc-200 block">
              Keep PLE / N-Gram Table on SSD/CPU
            </span>
            <span className="text-[11px] text-zinc-400 block mt-0.5">
              {isQwen4
                ? 'Recommended for Qwen4 Engram models to keep lookup tables out of VRAM.'
                : 'Applies -ot per_layer_token_embd=CPU so lookup tables stay off GPU VRAM.'}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setOffloadPleToCpu(!offloadPleToCpu)}
            className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors cursor-pointer border border-white/10 shrink-0 ${
              offloadPleToCpu ? 'bg-white' : 'bg-zinc-800'
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full transition-transform ${
                offloadPleToCpu ? 'translate-x-6 bg-zinc-950' : 'translate-x-1 bg-zinc-400'
              }`}
            />
          </button>
        </div>
      </div>

      {/* Section B: Speculative Decoding & Built-in MTP */}
      <div className="border-t border-white/10 pt-3.5 space-y-3">
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-zinc-200 block">
            Speculative Decoding (--spec-type)
          </label>
          <select
            value={speculativeType}
            onChange={(e) => setSpeculativeType(e.target.value)}
            className="w-full bg-zinc-900 border border-white/15 rounded-lg px-2.5 py-1.5 font-mono text-xs text-white focus:outline-none focus:border-white/40 cursor-pointer"
          >
            {SPECULATIVE_MODES.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
                {m.qwen4Rec && isQwen4 ? ' — Recommended' : ''}
              </option>
            ))}
          </select>
        </div>

        {needsDraftModel && setSpecDraftModel && (
          <div className="space-y-1.5 pt-1">
            <label className="text-xs font-medium text-zinc-200 block">
              Draft Model (--spec-draft-model)
            </label>
            <select
              value={specDraftModel}
              onChange={(e) => setSpecDraftModel(e.target.value)}
              className="w-full bg-zinc-900 border border-white/15 rounded-lg px-2.5 py-1.5 font-mono text-xs text-white focus:outline-none focus:border-white/40 cursor-pointer"
            >
              <option value="">Select companion DFlash2 / draft GGUF…</option>
              {availableDraftModels.map((dm) => {
                const val = dm.path || dm.id;
                const label = dm.relative_path || dm.name || dm.id;
                return (
                  <option key={val} value={val}>
                    {label}
                  </option>
                );
              })}
            </select>
            {availableDraftModels.length === 0 && (
              <p className="text-[11px] text-amber-300/90">
                No draft GGUF detected yet. Place a DFlash2 GGUF (e.g. Qwen4-35B-A3B-DFlash2-Q8_0.gguf) under components/draft/ or llm/.
              </p>
            )}
          </div>
        )}

        {speculativeType !== 'none' && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <div className="space-y-1">
              <div className="flex items-center justify-between text-xs">
                <span className="text-zinc-300">Max Draft Tokens (--spec-draft-n-max)</span>
                <span className="font-mono text-white font-semibold tabular-nums">{specDraftNMax}</span>
              </div>
              <input
                type="range"
                min={1}
                max={16}
                step={1}
                value={specDraftNMax}
                onChange={(e) => setSpecDraftNMax(parseInt(e.target.value, 10))}
                className="w-full h-1.5 bg-zinc-800 rounded-lg appearance-none cursor-pointer accent-white"
              />
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between text-xs">
                <span className="text-zinc-300">Min Draft Tokens (--spec-draft-n-min)</span>
                <span className="font-mono text-white font-semibold tabular-nums">{specDraftNMin}</span>
              </div>
              <input
                type="range"
                min={0}
                max={4}
                step={1}
                value={specDraftNMin}
                onChange={(e) => setSpecDraftNMin(parseInt(e.target.value, 10))}
                className="w-full h-1.5 bg-zinc-800 rounded-lg appearance-none cursor-pointer accent-white"
              />
            </div>
          </div>
        )}
      </div>

      {/* Section C: Low-frequency Advanced Overrides */}
      <details open={hasAnyOverride} className="border-t border-white/10 pt-3.5 group">
        <summary className="text-xs font-medium text-zinc-300 hover:text-white cursor-pointer select-none list-none flex items-center justify-between">
          <span>Advanced Overrides</span>
          <span className="text-[11px] font-mono text-zinc-500 group-open:hidden">
            {hasAnyOverride ? 'Configured' : 'PLE / -lcd / -ot'}
          </span>
        </summary>

        <div className="space-y-3 pt-3">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-zinc-200 block">
              Multimodal Vision Projector (--mmproj)
            </label>
            <select
              value={mmprojPath}
              onChange={(e) => setMmprojPath(e.target.value)}
              className="w-full bg-zinc-900 border border-white/15 rounded-lg px-2.5 py-1.5 font-mono text-xs text-white focus:outline-none focus:border-white/40 cursor-pointer"
            >
              <option value="">Auto-detect companion mmproj (Recommended)</option>
              <option value="none">Disabled (Text &amp; Code Only)</option>
              {availableMmprojs.map((proj) => {
                const val = proj.path || proj.id;
                const label = proj.relative_path || proj.name || proj.id;
                return (
                  <option key={val} value={val}>
                    {label}
                  </option>
                );
              })}
            </select>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-zinc-200 block">
              External Engram / PLE Shard (--ple)
            </label>
            <select
              value={plePath}
              onChange={(e) => setPlePath(e.target.value)}
              className="w-full bg-zinc-900 border border-white/15 rounded-lg px-2.5 py-1.5 font-mono text-xs text-white focus:outline-none focus:border-white/40 cursor-pointer"
            >
              <option value="">None (Bundled / Disabled)</option>
              {availablePleTables.map((tbl) => {
                const val = tbl.path || tbl.id;
                const label = tbl.relative_path || tbl.name || tbl.id;
                return (
                  <option key={val} value={val}>
                    {label}
                  </option>
                );
              })}
            </select>
          </div>

          {isNgram && (
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-zinc-200 block">
                Lookup Cache Path (-lcd)
              </label>
              <input
                type="text"
                value={lookupCachePath}
                onChange={(e) => setLookupCachePath(e.target.value)}
                placeholder="/path/to/ngram-cache.bin"
                className="w-full bg-[#121214] border border-white/10 rounded-lg px-3 py-1.5 text-xs font-mono text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-zinc-500"
              />
            </div>
          )}

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-zinc-200 block">
              Tensor Overrides (-ot)
            </label>
            <input
              type="text"
              value={overrideTensor}
              onChange={(e) => setOverrideTensor(e.target.value)}
              placeholder=".ffn_.*_exps.=CPU"
              className="w-full bg-[#121214] border border-white/10 rounded-lg px-3 py-1.5 text-xs font-mono text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-zinc-500"
            />
          </div>
        </div>
      </details>
    </div>
  );
}
