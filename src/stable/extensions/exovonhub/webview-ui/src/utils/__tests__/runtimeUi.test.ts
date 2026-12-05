import { describe, expect, it } from 'vitest';
import {
  buildModelTuningRequest,
  type InspectorTuningState,
} from '../../components/settings/modelPreferencesClient';
import { extractModelMetadata } from '../../components/settings/modelUtils';
import {
  DEFAULT_RUNTIME_CAPABILITIES,
  getModelRuntimeCompatibilityWarning,
  isRuntimeInstallInProgress,
  type RuntimeCatalogEntry,
} from '../../components/settings/runtimeTypes';
import {
  extractQuantOptions,
  formatQuantOptionLabel,
  pickPreferredQuantIndex,
} from '../../components/settings/discoverHelpers';

const baseState: InspectorTuningState = {
  runtimeId: 'vllm',
  tensorParallelSize: 2,
  gpuMemoryUtilization: 0.85,
  ctxSize: 32768,
  nGPULayers: 42,
  temperature: 0.45,
  nThreads: 12,
  nBatch: 1024,
  nUbatch: 512,
  flashAttn: true,
  useMmap: false,
  offloadContextToCpu: true,
  cacheTypeK: 'q8_0',
  cacheTypeV: 'q8_0',
  diffSteps: 14,
  diffCfg: 2.5,
  diffResolution: '1024x1024',
  diffSampler: 'Euler',
  diffVaeTiling: true,
  diffOffloadRam: true,
  diffGpuLayers: 24,
  diffFlashAttn: 'on',
  videoFrames: 25,
  videoFps: 24,
  videoFlowShift: 6.0,
  videoTemporalTiling: true,
  selectedVae: 'auto',
  selectedClip: 'auto',
  selectedT5: 'auto',
  selectedLora: 'none',
  loraScale: 1.0,
  arGridResolution: '512x512',
  arVisualTemp: 0.7,
  arVisualTopP: 0.9,
  arLogitCfg: 4.0,
  arTokenContext: 4096,
};

const makeRuntime = (overrides: Partial<RuntimeCatalogEntry>): RuntimeCatalogEntry => ({
  id: 'llama_cpp',
  name: 'llama.cpp (Upstream)',
  kind: 'llama_cpp',
  repo_or_url: 'https://github.com/ggml-org/llama.cpp',
  description: 'Upstream llama.cpp',
  source_type: 'github_release',
  backends: ['cuda', 'vulkan', 'cpu'],
  selected_backend: 'vulkan',
  installed: true,
  installed_backends: ['vulkan'],
  active_version: 'b5100',
  binary_path: '/tmp/llama-server',
  endpoint_url: null,
  supported_formats: ['gguf'],
  recommended_for_hardware: true,
  capabilities: DEFAULT_RUNTIME_CAPABILITIES,
  install_state: null,
  ...overrides,
});

describe('multi-runtime UI helpers', () => {
  it('includes runtime_id, tensor_parallel_size, and gpu_memory_utilization in text_llm requests', () => {
    const req = buildModelTuningRequest({ modelFamily: 'text_llm' }, baseState);
    expect(req).toMatchObject({
      modality: 'llm',
      modelFamily: 'text_llm',
      runtime_id: 'vllm',
      tensor_parallel_size: 2,
      gpu_memory_utilization: 0.85,
    });
  });

  it('detects PTQ1_0 quantization and hf_safetensors format in extractModelMetadata', () => {
    const ptqMeta = extractModelMetadata('local:Bonsai-2.5-PTQ1_0.gguf');
    expect(ptqMeta.quant).toBe('PTQ1_0');
    expect(ptqMeta.modelFamily).toBe('text_llm');

    const hfMeta = extractModelMetadata('local:Qwen3-8B', {
      modality: 'llm',
      format: 'hf_safetensors',
    });
    expect(hfMeta.format).toBe('HF SafeTensors');
    expect(hfMeta.modelFamily).toBe('text_llm');
  });

  it('warns when PTQ1_0 model selects upstream llama.cpp instead of PrismML', () => {
    const upstream = makeRuntime({ id: 'llama_cpp', supported_formats: ['gguf'] });
    const prism = makeRuntime({
      id: 'prism_llama_cpp',
      name: 'PrismML llama.cpp',
      repo_or_url: 'https://github.com/PrismML-Eng/llama.cpp',
      supported_formats: ['gguf', 'ptq1_0', 'pq2_0'],
    });

    const warn = getModelRuntimeCompatibilityWarning(upstream, {
      quant: 'PTQ1_0',
      basename: 'Bonsai-2.5-PTQ1_0.gguf',
      format: 'GGUF',
    });
    expect(warn?.level).toBe('warning');
    expect(warn?.suggestPrism).toBe(true);

    const ok = getModelRuntimeCompatibilityWarning(prism, {
      quant: 'PTQ1_0',
      basename: 'Bonsai-2.5-PTQ1_0.gguf',
      format: 'GGUF',
    });
    expect(ok).toBeNull();
  });

  it('treats resolving, installing, downloading, and extracting as in-progress', () => {
    expect(isRuntimeInstallInProgress('resolving')).toBe(true);
    expect(isRuntimeInstallInProgress('downloading')).toBe(true);
    expect(isRuntimeInstallInProgress('extracting')).toBe(true);
    expect(isRuntimeInstallInProgress('installing')).toBe(true);
    expect(isRuntimeInstallInProgress('error')).toBe(false);
    expect(isRuntimeInstallInProgress('installed')).toBe(false);
    expect(isRuntimeInstallInProgress(null)).toBe(false);
  });

  it('formats split-GGUF shards and Engram PLE options formally without sloppy "parts" text', () => {
    const options = extractQuantOptions('unsloth/Qwen4-35B-A3B-GGUF', [
      { rfilename: 'Qwen4-35B-A3B-UD-Q4_K_M-00001-of-00002.gguf', size: 17_000_000_000 },
      { rfilename: 'Qwen4-35B-A3B-UD-Q4_K_M-00002-of-00002.gguf', size: 16_000_000_000 },
      { rfilename: 'engram/Qwen4-35B-A3B-engram-IQ4_NL.gguf_file', size: 10_730_000_000 },
    ]);

    expect(options).toHaveLength(2);
    const splitOpt = options.find((o) => o.partCount === 2)!;
    expect(splitOpt.quant).toBe('UD-Q4_K_M');
    const splitLabel = formatQuantOptionLabel(splitOpt);
    expect(splitLabel).toContain('Split Archive, 2 Shards');
    expect(splitLabel).not.toContain('parts');
    expect(splitLabel).not.toContain('00001-of-00002');

    const pleOpt = options.find((o) => o.isPle)!;
    expect(pleOpt.quant).toBe('PLE');
    expect(formatQuantOptionLabel(pleOpt)).toContain('PLE · Qwen4-35B-A3B-engram-IQ4_NL.gguf_file');
  });

  it('labels MTP draft GGUFs as MTP DRAFT and skips isMtp/isPle in pickPreferredQuantIndex', () => {
    const options = extractQuantOptions('unsloth/Qwen4-35B-A3B-GGUF', [
      { rfilename: 'engram/Qwen4-35B-A3B-engram-IQ4_NL.gguf_file', size: 10_730_000_000 },
      { rfilename: 'MTP/mtp-Qwen4-35B-A3B-Q8_0.gguf', size: 2_100_000_000 },
      { rfilename: 'Qwen4-35B-A3B-UD-IQ3_XXS.gguf', size: 16_000_000_000 },
    ]);

    const mtpOpt = options.find((o) => o.filename.includes('mtp-Qwen4'))!;
    expect(mtpOpt.isMtp).toBe(true);
    expect(mtpOpt.quant).toBe('MTP DRAFT');
    expect(formatQuantOptionLabel(mtpOpt)).toContain('MTP DRAFT · mtp-Qwen4-35B-A3B-Q8_0.gguf');

    const preferredIdx = pickPreferredQuantIndex(options);
    expect(options[preferredIdx].filename).toBe('Qwen4-35B-A3B-UD-IQ3_XXS.gguf');
  });
});
