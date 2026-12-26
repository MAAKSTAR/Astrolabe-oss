import type { ReactNode } from 'react';
import { MemoryPoolRings } from './MemoryPoolRings';
import { TextLlmKernelControls } from './TextLlmKernelControls';
import { TextLlmOffloadSpecControls, type PleTableOption } from './TextLlmOffloadSpecControls';
import { TextLlmReasoningControls } from './TextLlmReasoningControls';
import { TextLlmRuntimeSelector } from './TextLlmRuntimeSelector';
import type { ReasoningCapabilities, ReasoningEffort, ReasoningMode } from '../../utils/reasoningSupport';
import {
  DEFAULT_RUNTIME_CAPABILITIES,
  type RuntimeCatalogEntry,
  type RuntimesCatalogData,
} from './runtimeTypes';

export interface TextLlmTuningSectionProps {
  runtimesData: RuntimesCatalogData | null;
  runtimeId: string;
  setRuntimeId: (id: string) => void;
  modelMeta: {
    quant?: string;
    basename?: string;
    cleanId?: string;
    displayName?: string;
    architecture?: string;
    format?: string;
  };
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
  gpuProjectedGb: number;
  gpuTotalGb: number;
  gpuFreeGb?: number;
  cpuProjectedGb: number;
  cpuTotalGb: number;
  cpuAvailGb?: number;
  hasHardwareInfo: boolean;
  isUnifiedMemory: boolean;
  gpuDetail: string;
  cpuDetail: string;
  ctxSize: number;
  setCtxSize: (val: number) => void;
  contextPresets: number[];
  sliderMaxContext: number;
  maxContextSupported?: number;
  nGPULayers: number;
  setNGPULayers: (val: number) => void;
  renderGpuOffloadControl: (
    layersValue: number,
    setLayersValue: (val: number) => void,
    description: string,
  ) => ReactNode;
  tensorParallelSize: number;
  setTensorParallelSize: (val: number) => void;
  gpuMemoryUtilization: number;
  setGpuMemoryUtilization: (val: number) => void;
  nBatch: number;
  setNBatch: (val: number) => void;
  nUbatch: number;
  setNUbatch: (val: number) => void;
  nThreads: number;
  setNThreads: (val: number) => void;
  maxCpuThreads: number;
  flashAttn: boolean;
  setFlashAttn: (val: boolean) => void;
  useMmap: boolean;
  setUseMmap: (val: boolean) => void;
  offloadContextToCpu: boolean;
  setOffloadContextToCpu: (val: boolean) => void;
  cacheTypeK: 'f16' | 'q8_0' | 'q4_0';
  setCacheTypeK: (val: 'f16' | 'q8_0' | 'q4_0') => void;
  cacheTypeV: 'f16' | 'q8_0' | 'q4_0';
  setCacheTypeV: (val: 'f16' | 'q8_0' | 'q4_0') => void;
  temperature: number;
  setTemperature: (val: number) => void;
  topP: number;
  setTopP: (val: number) => void;
  topK: number;
  setTopK: (val: number) => void;
  minP: number;
  setMinP: (val: number) => void;
  repeatPenalty: number;
  setRepeatPenalty: (val: number) => void;
  frequencyPenalty: number;
  setFrequencyPenalty: (val: number) => void;
  presencePenalty: number;
  setPresencePenalty: (val: number) => void;
  reasoningCapabilities: ReasoningCapabilities;
  reasoningMode: ReasoningMode;
  setReasoningMode: (val: ReasoningMode) => void;
  reasoningEffort: ReasoningEffort;
  setReasoningEffort: (val: ReasoningEffort) => void;
  renderPrimaryActionButton: (idleLabel: string) => ReactNode;
}

export function TextLlmTuningSection(props: TextLlmTuningSectionProps) {
  const {
    runtimesData,
    runtimeId,
    setRuntimeId,
    modelMeta,
    gpuProjectedGb,
    gpuTotalGb,
    gpuFreeGb,
    cpuProjectedGb,
    cpuTotalGb,
    cpuAvailGb,
    hasHardwareInfo,
    isUnifiedMemory,
    gpuDetail,
    cpuDetail,
    ctxSize,
    setCtxSize,
    contextPresets,
    sliderMaxContext,
    maxContextSupported,
    nGPULayers,
    setNGPULayers,
    renderGpuOffloadControl,
    tensorParallelSize,
    setTensorParallelSize,
    gpuMemoryUtilization,
    setGpuMemoryUtilization,
    renderPrimaryActionButton,
  } = props;

  const runtimes = runtimesData?.runtimes ?? [];
  const defaultRuntime: RuntimeCatalogEntry | null =
    runtimes.find((r) => r.id === runtimesData?.default_runtime_id) ??
    runtimes.find((r) => r.id === runtimesData?.active_runtime_id) ??
    runtimes[0] ??
    null;

  const selectedRuntime: RuntimeCatalogEntry | null = runtimeId
    ? runtimes.find((r) => r.id === runtimeId) ?? null
    : defaultRuntime;

  const capabilities = selectedRuntime?.capabilities ?? DEFAULT_RUNTIME_CAPABILITIES;

  return (
    <div className="space-y-5">
      <div>
        <h3 className="text-sm font-bold text-white tracking-wide">Runtime & Hardware Parameters</h3>
        <p className="text-xs text-zinc-300 mt-0.5 font-normal">
          Choose the inference runtime, memory limits, offload strategy, and sampling hyperparameters.
        </p>
      </div>

      <TextLlmRuntimeSelector
        runtimes={runtimes}
        defaultRuntime={defaultRuntime}
        selectedRuntime={selectedRuntime}
        capabilities={capabilities}
        runtimeId={runtimeId}
        setRuntimeId={setRuntimeId}
        modelMeta={modelMeta}
      />

      <MemoryPoolRings
        gpuProjectedGb={gpuProjectedGb}
        gpuTotalGb={gpuTotalGb}
        gpuFreeGb={gpuFreeGb}
        cpuProjectedGb={cpuProjectedGb}
        cpuTotalGb={cpuTotalGb}
        cpuAvailableGb={cpuAvailGb}
        hasHardwareInfo={hasHardwareInfo}
        isUnifiedMemory={isUnifiedMemory}
        gpuDetail={gpuDetail}
        cpuDetail={cpuDetail}
      />

      {/* Context Length */}
      <div className="bg-[#141416] border border-white/10 rounded-xl p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <label className="text-xs font-semibold text-zinc-100 block">Context Length</label>
            <span className="text-xs text-zinc-400 mt-0.5 font-normal block">
              Maximum token window for prompt & code context
            </span>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="number"
              min={2048}
              max={sliderMaxContext}
              step={1024}
              value={ctxSize}
              onChange={(e) => {
                const val = parseInt(e.target.value, 10);
                if (!isNaN(val)) {
                  setCtxSize(Math.max(2048, Math.min(sliderMaxContext, val)));
                }
              }}
              className="w-24 bg-zinc-900 border border-white/15 rounded-lg px-2.5 py-1 font-mono text-xs text-white text-right focus:outline-none focus:border-white/40"
            />
            <span className="text-xs text-zinc-400 font-mono">tokens</span>
          </div>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          {contextPresets.map((val) => (
            <button
              key={val}
              type="button"
              onClick={() => setCtxSize(val)}
              className={`px-3 py-1 rounded-md text-xs font-mono transition-colors cursor-pointer ${
                ctxSize === val
                  ? 'bg-white text-zinc-950 font-bold shadow-sm'
                  : 'bg-zinc-800/80 text-zinc-300 hover:text-white hover:bg-zinc-700 border border-white/10 font-medium'
              }`}
            >
              {val >= 1048576 ? `${val / 1048576}M` : `${Math.round(val / 1024)}K`}
            </button>
          ))}
        </div>

        <input
          type="range"
          min="2048"
          max={sliderMaxContext}
          step="1024"
          value={ctxSize}
          onChange={(e) => setCtxSize(parseInt(e.target.value, 10))}
          className="w-full h-1.5 bg-zinc-800 rounded-lg appearance-none cursor-pointer accent-white"
        />
        <div className="flex justify-between text-[11px] text-zinc-400 font-mono">
          <span>2K</span>
          <span>{ctxSize.toLocaleString()} tokens active</span>
          <span>
            {typeof maxContextSupported === 'number' && maxContextSupported > 0
              ? `${Math.round(maxContextSupported / 1024)}K`
              : `${Math.round(sliderMaxContext / 1024)}K`}
          </span>
        </div>
      </div>

      {capabilities.supports_ngl &&
        renderGpuOffloadControl(
          nGPULayers,
          setNGPULayers,
          'Transformer layers allocated to GPU VRAM',
        )}

      {(capabilities.supports_tp || capabilities.supports_gpu_mem_util) && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {capabilities.supports_tp && (
            <div className="bg-[#141416] border border-white/10 rounded-xl p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <div>
                  <label className="text-xs font-semibold text-zinc-100 block">
                    Tensor Parallel Size (--tp)
                  </label>
                  <span className="text-[11px] text-zinc-400 block">
                    Number of GPUs to shard weights across
                  </span>
                </div>
                <span className="bg-zinc-900 border border-white/15 rounded-lg px-2 py-0.5 font-mono text-xs text-white">
                  {tensorParallelSize}x
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                {[1, 2, 4, 8].map((tp) => (
                  <button
                    key={tp}
                    type="button"
                    onClick={() => setTensorParallelSize(tp)}
                    className={`flex-1 py-1 rounded text-xs font-mono transition-colors cursor-pointer ${
                      tensorParallelSize === tp
                        ? 'bg-white text-zinc-950 font-bold'
                        : 'bg-zinc-800 text-zinc-300 hover:text-white border border-white/10'
                    }`}
                  >
                    {tp}
                  </button>
                ))}
              </div>
            </div>
          )}

          {capabilities.supports_gpu_mem_util && (
            <div className="bg-[#141416] border border-white/10 rounded-xl p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <div>
                  <label className="text-xs font-semibold text-zinc-100 block">
                    GPU Memory Utilization
                  </label>
                  <span className="text-[11px] text-zinc-400 block">
                    Fraction of GPU VRAM reserved for model + KV cache
                  </span>
                </div>
                <span className="bg-zinc-900 border border-white/15 rounded-lg px-2 py-0.5 font-mono text-xs text-white">
                  {gpuMemoryUtilization.toFixed(2)}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                {[0.75, 0.85, 0.9, 0.95].map((u) => (
                  <button
                    key={u}
                    type="button"
                    onClick={() => setGpuMemoryUtilization(u)}
                    className={`flex-1 py-1 rounded text-xs font-mono transition-colors cursor-pointer ${
                      Math.abs(gpuMemoryUtilization - u) < 0.01
                        ? 'bg-white text-zinc-950 font-bold'
                        : 'bg-zinc-800 text-zinc-300 hover:text-white border border-white/10'
                    }`}
                  >
                    {u.toFixed(2)}
                  </button>
                ))}
              </div>
              <input
                type="range"
                min="0.2"
                max="0.98"
                step="0.02"
                value={gpuMemoryUtilization}
                onChange={(e) => setGpuMemoryUtilization(parseFloat(e.target.value))}
                className="w-full h-1.5 bg-zinc-800 rounded-lg appearance-none cursor-pointer accent-white"
              />
            </div>
          )}
        </div>
      )}

      <TextLlmKernelControls
        capabilities={capabilities}
        nBatch={props.nBatch}
        setNBatch={props.setNBatch}
        nUbatch={props.nUbatch}
        setNUbatch={props.setNUbatch}
        nThreads={props.nThreads}
        setNThreads={props.setNThreads}
        maxCpuThreads={props.maxCpuThreads}
        flashAttn={props.flashAttn}
        setFlashAttn={props.setFlashAttn}
        useMmap={props.useMmap}
        setUseMmap={props.setUseMmap}
        offloadContextToCpu={props.offloadContextToCpu}
        setOffloadContextToCpu={props.setOffloadContextToCpu}
        cacheTypeK={props.cacheTypeK}
        setCacheTypeK={props.setCacheTypeK}
        cacheTypeV={props.cacheTypeV}
        setCacheTypeV={props.setCacheTypeV}
        temperature={props.temperature}
        setTemperature={props.setTemperature}
        topP={props.topP}
        setTopP={props.setTopP}
        topK={props.topK}
        setTopK={props.setTopK}
        minP={props.minP}
        setMinP={props.setMinP}
        repeatPenalty={props.repeatPenalty}
        setRepeatPenalty={props.setRepeatPenalty}
        frequencyPenalty={props.frequencyPenalty}
        setFrequencyPenalty={props.setFrequencyPenalty}
        presencePenalty={props.presencePenalty}
        setPresencePenalty={props.setPresencePenalty}
      />

      {(selectedRuntime?.kind === 'llama_cpp' || capabilities.supports_mmap !== false) && (
        <TextLlmOffloadSpecControls
          modelMeta={modelMeta}
          useMmap={props.useMmap}
          setUseMmap={props.setUseMmap}
          setFlashAttn={props.setFlashAttn}
          availablePleTables={props.availablePleTables}
          availableMmprojs={props.availableMmprojs}
          availableDraftModels={props.availableDraftModels}
          lazyMode={props.lazyMode}
          setLazyMode={props.setLazyMode}
          offloadPleToCpu={props.offloadPleToCpu}
          setOffloadPleToCpu={props.setOffloadPleToCpu}
          plePath={props.plePath}
          setPlePath={props.setPlePath}
          mmprojPath={props.mmprojPath}
          setMmprojPath={props.setMmprojPath}
          overrideTensor={props.overrideTensor}
          setOverrideTensor={props.setOverrideTensor}
          speculativeType={props.speculativeType}
          setSpeculativeType={props.setSpeculativeType}
          specDraftModel={props.specDraftModel}
          setSpecDraftModel={props.setSpecDraftModel}
          specDraftNMax={props.specDraftNMax}
          setSpecDraftNMax={props.setSpecDraftNMax}
          specDraftNMin={props.specDraftNMin}
          setSpecDraftNMin={props.setSpecDraftNMin}
          lookupCachePath={props.lookupCachePath}
          setLookupCachePath={props.setLookupCachePath}
        />
      )}

      <TextLlmReasoningControls
        capabilities={props.reasoningCapabilities}
        reasoningMode={props.reasoningMode}
        setReasoningMode={props.setReasoningMode}
        reasoningEffort={props.reasoningEffort}
        setReasoningEffort={props.setReasoningEffort}
      />

      <div className="pt-2">{renderPrimaryActionButton('Load Model with Settings')}</div>
    </div>
  );
}
