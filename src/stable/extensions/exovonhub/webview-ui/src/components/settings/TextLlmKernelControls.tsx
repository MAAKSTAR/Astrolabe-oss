import type { RuntimeCapabilities } from './runtimeTypes';
import { TextLlmSamplingControls } from './TextLlmSamplingControls';

export interface TextLlmKernelControlsProps {
  capabilities: RuntimeCapabilities;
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
}

function ToggleRow({
  label,
  description,
  enabled,
  onToggle,
  activeColor = 'bg-white',
}: {
  label: string;
  description: string;
  enabled: boolean;
  onToggle: () => void;
  activeColor?: string;
}) {
  return (
    <div className="bg-[#141416] border border-white/10 rounded-xl p-4 flex items-center justify-between">
      <div>
        <label className="text-xs font-semibold text-zinc-100 block">{label}</label>
        <span className="text-[11px] text-zinc-400 mt-0.5 block">{description}</span>
      </div>
      <button
        type="button"
        onClick={onToggle}
        className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors cursor-pointer border border-white/10 shrink-0 ${
          enabled ? activeColor : 'bg-zinc-800'
        }`}
      >
        <span
          className={`inline-block h-4 w-4 transform rounded-full transition-transform ${
            enabled ? 'translate-x-6 bg-zinc-950' : 'translate-x-1 bg-zinc-400'
          }`}
        />
      </button>
    </div>
  );
}

export function TextLlmKernelControls({
  capabilities,
  nBatch,
  setNBatch,
  nUbatch,
  setNUbatch,
  nThreads,
  setNThreads,
  maxCpuThreads,
  flashAttn,
  setFlashAttn,
  useMmap,
  setUseMmap,
  offloadContextToCpu,
  setOffloadContextToCpu,
  cacheTypeK,
  setCacheTypeK,
  cacheTypeV,
  setCacheTypeV,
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
}: TextLlmKernelControlsProps) {
  return (
    <>
      {capabilities.supports_batch && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="bg-[#141416] border border-white/10 rounded-xl p-4 space-y-2">
            <label className="text-xs font-semibold text-zinc-100 block">
              Evaluation Batch Size (n_batch)
            </label>
            <span className="text-[11px] text-zinc-400 block">
              Prompt processing evaluation chunk size
            </span>
            <div className="flex items-center gap-1.5 pt-1">
              {[512, 1024, 2048, 4096].map((b) => (
                <button
                  key={b}
                  type="button"
                  onClick={() => setNBatch(b)}
                  className={`flex-1 py-1 rounded text-xs font-mono transition-colors cursor-pointer ${
                    nBatch === b
                      ? 'bg-white text-zinc-950 font-bold'
                      : 'bg-zinc-800 text-zinc-300 hover:text-white border border-white/10'
                  }`}
                >
                  {b}
                </button>
              ))}
            </div>
          </div>

          <div className="bg-[#141416] border border-white/10 rounded-xl p-4 space-y-2">
            <label className="text-xs font-semibold text-zinc-100 block">
              Physical Batch Size (n_ubatch)
            </label>
            <span className="text-[11px] text-zinc-400 block">
              Physical micro-batch size for GPU execution
            </span>
            <div className="flex items-center gap-1.5 pt-1">
              {[128, 256, 512, 1024].map((ub) => (
                <button
                  key={ub}
                  type="button"
                  onClick={() => setNUbatch(ub)}
                  className={`flex-1 py-1 rounded text-xs font-mono transition-colors cursor-pointer ${
                    nUbatch === ub
                      ? 'bg-white text-zinc-950 font-bold'
                      : 'bg-zinc-800 text-zinc-300 hover:text-white border border-white/10'
                  }`}
                >
                  {ub}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {(capabilities.supports_ngl || capabilities.supports_mmap || capabilities.supports_batch) && (
        <div className="bg-[#141416] border border-white/10 rounded-xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <label className="text-xs font-semibold text-zinc-100 block">CPU Thread Pool Size</label>
              <span className="text-xs text-zinc-400 mt-0.5 font-normal">
                Compute threads for CPU layers and matrix operations
              </span>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="number"
                min={1}
                max={Math.max(maxCpuThreads, nThreads)}
                step={1}
                value={nThreads}
                onChange={(e) => {
                  const val = parseInt(e.target.value, 10);
                  if (!isNaN(val)) {
                    setNThreads(Math.max(1, Math.min(Math.max(maxCpuThreads, nThreads), val)));
                  }
                }}
                className="w-16 bg-zinc-900 border border-white/15 rounded-lg px-2.5 py-1 font-mono text-xs text-white text-right focus:outline-none focus:border-white/40"
              />
              <span className="text-xs text-zinc-400 font-mono">threads</span>
            </div>
          </div>

          <input
            type="range"
            min="1"
            max={Math.max(maxCpuThreads, nThreads)}
            step="1"
            value={nThreads}
            onChange={(e) => setNThreads(parseInt(e.target.value, 10))}
            className="w-full h-1.5 bg-zinc-800 rounded-lg appearance-none cursor-pointer accent-white"
          />
        </div>
      )}

      {(capabilities.supports_flash_attn ||
        capabilities.supports_mmap ||
        capabilities.supports_no_kv_offload) && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {capabilities.supports_flash_attn && (
            <ToggleRow
              label="Flash Attention (FA2)"
              description="Tiled on-chip attention (lower VRAM footprint)"
              enabled={flashAttn}
              onToggle={() => setFlashAttn(!flashAttn)}
            />
          )}
          {capabilities.supports_mmap && (
            <ToggleRow
              label="Memory Mapping (mmap)"
              description="Zero-copy disk memory-mapping (fast startup)"
              enabled={useMmap}
              onToggle={() => setUseMmap(!useMmap)}
            />
          )}
          {capabilities.supports_no_kv_offload && (
            <ToggleRow
              label="Offload Context to CPU"
              description="Keeps KV cache in system RAM instead of GPU VRAM"
              enabled={offloadContextToCpu}
              onToggle={() => setOffloadContextToCpu(!offloadContextToCpu)}
            />
          )}
        </div>
      )}

      {capabilities.supports_kv_quant && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {(
            [
              ['K Cache Quantization Type', 'Key', cacheTypeK, setCacheTypeK],
              ['V Cache Quantization Type', 'Value', cacheTypeV, setCacheTypeV],
            ] as const
          ).map(([title, kind, val, setter]) => (
            <div key={title} className="bg-[#141416] border border-white/10 rounded-xl p-4 space-y-2">
              <label className="text-xs font-semibold text-zinc-100 block">{title}</label>
              <span className="text-[11px] text-zinc-400 block">
                Quantize {kind} tensor cache to compress memory footprint
              </span>
              <select
                value={val}
                onChange={(e) => setter(e.target.value as 'f16' | 'q8_0' | 'q4_0')}
                className="w-full mt-1 bg-zinc-900 border border-white/15 rounded-lg px-2.5 py-1.5 font-mono text-xs text-white focus:outline-none focus:border-white/40 cursor-pointer"
              >
                <option value="f16">f16 (FP16 Unquantized)</option>
                <option value="q8_0">q8_0 (8-bit Quantized)</option>
                <option value="q4_0">q4_0 (4-bit Quantized)</option>
              </select>
            </div>
          ))}
        </div>
      )}

      <TextLlmSamplingControls
        supportsRepeatPenalty={capabilities.supports_repeat_penalty}
        temperature={temperature}
        setTemperature={setTemperature}
        topP={topP}
        setTopP={setTopP}
        topK={topK}
        setTopK={setTopK}
        minP={minP}
        setMinP={setMinP}
        repeatPenalty={repeatPenalty}
        setRepeatPenalty={setRepeatPenalty}
        frequencyPenalty={frequencyPenalty}
        setFrequencyPenalty={setFrequencyPenalty}
        presencePenalty={presencePenalty}
        setPresencePenalty={setPresencePenalty}
      />
    </>
  );
}
