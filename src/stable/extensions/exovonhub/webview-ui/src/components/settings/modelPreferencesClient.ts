import type { ReasoningEffort, ReasoningMode } from '../../utils/reasoningSupport';

export interface ModelTuningPreference {
  modelId?: string;
  modality?: string;
  modelFamily?: string;
  backendPreference?: string;
  runtime_id?: string;
  runtimeId?: string;
  ctxSize?: number;
  totalLayers?: number;
  nGPULayers?: number;
  tensor_parallel_size?: number;
  tensorParallelSize?: number;
  gpu_memory_utilization?: number;
  gpuMemoryUtilization?: number;
  temperature?: number;
  topP?: number;
  topK?: number;
  minP?: number;
  repeatPenalty?: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
  reasoningMode?: ReasoningMode;
  reasoningEffort?: ReasoningEffort;
  lazyMode?: 'auto' | 'on' | 'off';
  lazy_mode?: 'auto' | 'on' | 'off';
  offloadPleToCpu?: boolean;
  offload_ple_to_cpu?: boolean;
  plePath?: string;
  ple_path?: string;
  mmprojPath?: string;
  mmproj_path?: string;
  overrideTensor?: string;
  override_tensor?: string;
  speculativeType?: string;
  speculative_type?: string;
  specDraftModel?: string;
  spec_draft_model?: string;
  specDraftNMax?: number;
  spec_draft_n_max?: number;
  specDraftNMin?: number;
  spec_draft_n_min?: number;
  lookupCachePath?: string;
  lookup_cache_path?: string;
  nThreads?: number;
  nBatch?: number;
  nUbatch?: number;
  flashAttn?: boolean;
  useMmap?: boolean;
  offloadContextToCpu?: boolean;
  noKvOffload?: boolean;
  kvQuant?: string;
  cacheTypeK?: string;
  cacheTypeV?: string;
  steps?: number;
  cfgScale?: number;
  resolution?: string;
  sampler?: string;
  vaeTiling?: boolean;
  offloadToCpu?: boolean;
  diffusionFlashAttn?: boolean | 'auto' | 'on' | 'off';
  vaePath?: string;
  clipPath?: string;
  t5Path?: string;
  loraPath?: string;
  loraScale?: number;
  videoFrames?: number;
  videoFps?: number;
  flowShift?: number;
  temporalTiling?: boolean;
  updatedAt?: string;
}

export type ModelPreferencesMap = Record<string, ModelTuningPreference>;

const MODALITY_PREFIX_RE = /^(local|diffusion|vision|video|music|audio):/i;
const GENERIC_FILENAMES = new Set([
  'model.gguf',
  'model.safetensors',
  'model.bin',
  'diffusion_pytorch_model.safetensors',
  'diffusion_pytorch_model.bin',
]);

function stripModelPrefix(value: string): string {
  return String(value || '').trim().replace(MODALITY_PREFIX_RE, '').trim();
}

function basenamePosix(filePath: string): string {
  const clean = filePath.replace(/\\/g, '/');
  const idx = clean.lastIndexOf('/');
  return idx >= 0 ? clean.slice(idx + 1) : clean;
}

function dirnameBasename(filePath: string): string {
  const clean = filePath.replace(/\\/g, '/');
  const parts = clean.split('/').filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[parts.length - 2]}/${parts[parts.length - 1]}`;
  }
  return basenamePosix(clean);
}

/**
 * Mirrors backend key resolution so saved tuning preferences hydrate accurately
 * whether a model is keyed by full filesystem path, prefixed id, or filename.
 */
export function resolveSavedModelPreference(
  prefs: ModelPreferencesMap | undefined,
  ...candidates: Array<string | undefined>
): ModelTuningPreference | undefined {
  if (!prefs) {
    return undefined;
  }
  const cleanCandidates = candidates
    .map((c) => stripModelPrefix(c || ''))
    .filter(Boolean);

  for (const candidate of cleanCandidates) {
    const base = basenamePosix(candidate);
    const parentAndBase = dirnameBasename(candidate);
    for (const direct of [parentAndBase, base, candidate]) {
      if (prefs[direct]) {
        return prefs[direct];
      }
    }
  }

  const entries = Object.entries(prefs);
  for (const candidate of cleanCandidates) {
    const baseLower = basenamePosix(candidate).toLowerCase();
    const candLower = candidate.toLowerCase();
    for (const [key, pref] of entries) {
      const keyLower = key.toLowerCase();
      if (keyLower === candLower || keyLower === baseLower) {
        return pref;
      }
      if (!GENERIC_FILENAMES.has(baseLower) && basenamePosix(keyLower) === baseLower) {
        return pref;
      }
    }
  }
  return undefined;
}

export interface InspectorTuningState {
  runtimeId?: string;
  tensorParallelSize?: number;
  gpuMemoryUtilization?: number;
  ctxSize: number;
  nGPULayers: number;
  temperature: number;
  topP?: number;
  topK?: number;
  minP?: number;
  repeatPenalty?: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
  reasoningMode?: ReasoningMode;
  reasoningEffort?: ReasoningEffort;
  lazyMode?: 'auto' | 'on' | 'off';
  offloadPleToCpu?: boolean;
  plePath?: string;
  mmprojPath?: string;
  overrideTensor?: string;
  speculativeType?: string;
  specDraftModel?: string;
  specDraftNMax?: number;
  specDraftNMin?: number;
  lookupCachePath?: string;
  nThreads: number;
  nBatch: number;
  nUbatch: number;
  flashAttn: boolean;
  useMmap: boolean;
  offloadContextToCpu: boolean;
  cacheTypeK: 'f16' | 'q8_0' | 'q4_0';
  cacheTypeV: 'f16' | 'q8_0' | 'q4_0';
  diffSteps: number;
  diffCfg: number;
  diffResolution: string;
  diffSampler: string;
  diffVaeTiling: boolean;
  diffOffloadRam: boolean;
  diffGpuLayers: number;
  diffFlashAttn: 'auto' | 'on' | 'off';
  videoFrames: number;
  videoFps: number;
  videoFlowShift: number;
  videoTemporalTiling: boolean;
  selectedVae: string;
  selectedClip: string;
  selectedT5: string;
  selectedLora: string;
  loraScale: number;
  arGridResolution: string;
  arVisualTemp: number;
  arVisualTopP: number;
  arLogitCfg: number;
  arTokenContext: number;
}

export interface InspectorModelMeta {
  isMusic?: boolean;
  isVideo?: boolean;
  modality?: string;
  modelFamily?: string;
  totalLayers?: number;
}

/**
 * Produces the canonical tuning payload shared by both "Save Preference" and
 * "Load Model with Settings" so saved profiles and live loads never drift.
 */
export function buildModelTuningRequest(
  meta: InspectorModelMeta,
  state: InspectorTuningState,
  options: { includeTarget?: boolean } = {},
): ModelTuningPreference & { target?: string } {
  const { includeTarget = true } = options;
  if (meta.isMusic || meta.modality === 'music') {
    return {
      ...(includeTarget ? { target: 'music' } : {}),
      modality: 'music',
      nGPULayers: state.diffGpuLayers,
    };
  }

  if (meta.modelFamily === 'diffusion_flow') {
    return {
      ...(includeTarget ? { target: meta.isVideo ? 'video' : 'diffusion' } : {}),
      modality: meta.isVideo ? 'video' : 'image',
      modelFamily: 'diffusion_flow',
      steps: state.diffSteps,
      cfgScale: state.diffCfg,
      resolution: state.diffResolution,
      sampler: state.diffSampler,
      vaeTiling: state.diffVaeTiling,
      offloadContextToCpu: state.diffOffloadRam,
      offloadToCpu: state.diffOffloadRam,
      diffusionFlashAttn: state.diffFlashAttn,
      nGPULayers: state.diffGpuLayers,
      vaePath: state.selectedVae !== 'auto' ? state.selectedVae : undefined,
      clipPath: state.selectedClip !== 'auto' ? state.selectedClip : undefined,
      t5Path: state.selectedT5 !== 'auto' ? state.selectedT5 : undefined,
      loraPath: state.selectedLora !== 'none' ? state.selectedLora : undefined,
      loraScale: state.selectedLora !== 'none' ? state.loraScale : undefined,
      ...(meta.isVideo
        ? {
            videoFrames: state.videoFrames,
            videoFps: state.videoFps,
            flowShift: state.videoFlowShift,
            temporalTiling: state.videoTemporalTiling,
          }
        : {}),
    };
  }

  if (meta.modelFamily === 'autoregressive_image') {
    return {
      modality: 'image',
      modelFamily: 'autoregressive_image',
      resolution: state.arGridResolution,
      temperature: state.arVisualTemp,
      topP: state.arVisualTopP,
      cfgScale: state.arLogitCfg,
      ctxSize: state.arTokenContext,
      nGPULayers: state.nGPULayers,
      flashAttn: state.flashAttn,
      useMmap: state.useMmap,
    };
  }

  if (meta.modelFamily === 'pipeline_component') {
    return {
      modality: 'component',
      modelFamily: 'pipeline_component',
    };
  }

  return {
    modality: 'llm',
    modelFamily: 'text_llm',
    ...(state.runtimeId ? { runtime_id: state.runtimeId } : {}),
    ctxSize: state.ctxSize,
    totalLayers: meta.totalLayers,
    nGPULayers: state.nGPULayers,
    ...(typeof state.tensorParallelSize === 'number'
      ? { tensor_parallel_size: state.tensorParallelSize }
      : {}),
    ...(typeof state.gpuMemoryUtilization === 'number'
      ? { gpu_memory_utilization: state.gpuMemoryUtilization }
      : {}),
    nThreads: state.nThreads,
    nBatch: state.nBatch,
    nUbatch: state.nUbatch,
    flashAttn: state.flashAttn,
    useMmap: state.useMmap,
    offloadContextToCpu: state.offloadContextToCpu,
    temperature: state.temperature,
    ...(typeof state.topP === 'number' ? { topP: state.topP } : {}),
    ...(typeof state.topK === 'number' ? { topK: state.topK } : {}),
    ...(typeof state.minP === 'number' ? { minP: state.minP } : {}),
    ...(typeof state.repeatPenalty === 'number' ? { repeatPenalty: state.repeatPenalty } : {}),
    ...(typeof state.frequencyPenalty === 'number' ? { frequencyPenalty: state.frequencyPenalty } : {}),
    ...(typeof state.presencePenalty === 'number' ? { presencePenalty: state.presencePenalty } : {}),
    ...(state.reasoningMode ? { reasoningMode: state.reasoningMode } : {}),
    ...(state.reasoningEffort ? { reasoningEffort: state.reasoningEffort } : {}),
    ...(includeTarget
      ? {
          ...(state.lazyMode ? { lazy_mode: state.lazyMode } : {}),
          ...(typeof state.offloadPleToCpu === 'boolean'
            ? { offload_ple_to_cpu: state.offloadPleToCpu }
            : {}),
          ...(state.plePath?.trim() ? { ple_path: state.plePath.trim() } : {}),
          ...(state.mmprojPath?.trim() ? { mmproj_path: state.mmprojPath.trim() } : {}),
          ...(state.overrideTensor?.trim() ? { override_tensor: state.overrideTensor.trim() } : {}),
          ...(state.speculativeType && state.speculativeType !== 'none'
            ? {
                speculative_type: state.speculativeType,
                ...(state.specDraftModel?.trim() ? { spec_draft_model: state.specDraftModel.trim() } : {}),
                ...(typeof state.specDraftNMax === 'number'
                  ? { spec_draft_n_max: state.specDraftNMax }
                  : {}),
                ...(typeof state.specDraftNMin === 'number'
                  ? { spec_draft_n_min: state.specDraftNMin }
                  : {}),
                ...(state.lookupCachePath?.trim() && state.speculativeType.startsWith('ngram-')
                  ? { lookup_cache_path: state.lookupCachePath.trim() }
                  : {}),
              }
            : {}),
        }
      : {
          ...(state.lazyMode ? { lazyMode: state.lazyMode } : {}),
          ...(typeof state.offloadPleToCpu === 'boolean'
            ? { offloadPleToCpu: state.offloadPleToCpu }
            : {}),
          ...(state.plePath?.trim() ? { plePath: state.plePath.trim() } : {}),
          ...(state.mmprojPath?.trim() ? { mmprojPath: state.mmprojPath.trim() } : {}),
          ...(state.overrideTensor?.trim() ? { overrideTensor: state.overrideTensor.trim() } : {}),
          ...(state.speculativeType ? { speculativeType: state.speculativeType } : {}),
          ...(state.specDraftModel?.trim() ? { specDraftModel: state.specDraftModel.trim() } : {}),
          ...(typeof state.specDraftNMax === 'number' ? { specDraftNMax: state.specDraftNMax } : {}),
          ...(typeof state.specDraftNMin === 'number' ? { specDraftNMin: state.specDraftNMin } : {}),
          ...(state.lookupCachePath?.trim() ? { lookupCachePath: state.lookupCachePath.trim() } : {}),
        }),
    cacheTypeK: state.cacheTypeK,
    cacheTypeV: state.cacheTypeV,
  };
}

