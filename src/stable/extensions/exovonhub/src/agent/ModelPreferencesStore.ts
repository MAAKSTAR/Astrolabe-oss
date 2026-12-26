import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export interface ModelTuningPreference {
    modelId?: string;
    modality?: string;
    modelFamily?: string;
    backendPreference?: string;
    runtimeId?: string;
    tensorParallelSize?: number;
    gpuMemoryUtilization?: number;
    ctxSize?: number;
    totalLayers?: number;
    nGPULayers?: number;
    temperature?: number;
    topP?: number;
    topK?: number;
    minP?: number;
    repeatPenalty?: number;
    frequencyPenalty?: number;
    presencePenalty?: number;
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
    reasoningMode?: 'auto' | 'on' | 'off';
    reasoningEffort?: 'auto' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
    reasoningBudget?: number;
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

export function getDefaultModelPreferencesPath(): string {
    return path.join(os.homedir(), '.exovon', 'model_preferences.json');
}

export function stripModelPrefix(modelId: string): string {
    return String(modelId || '').trim().replace(MODALITY_PREFIX_RE, '').trim();
}

/**
 * Normalizes a model identifier or file path to a stable cross-webview key
 * so Settings (often full path) and Chat Sidebar (often prefixed basename)
 * resolve to the same preference entry.
 */
export function getModelPreferenceKey(modelId: string): string {
    const clean = stripModelPrefix(modelId);
    if (!clean) {
        return '';
    }
    const normalized = clean.replace(/\\/g, '/');
    const base = path.posix.basename(normalized);
    if (GENERIC_FILENAMES.has(base.toLowerCase())) {
        const parent = path.posix.basename(path.posix.dirname(normalized));
        if (parent && parent !== '.' && parent !== '/') {
            return `${parent}/${base}`;
        }
    }
    return base || normalized;
}

export function resolveModelPreferenceFromMap(
    prefs: ModelPreferencesMap | undefined,
    modelId: string,
): ModelTuningPreference | undefined {
    if (!prefs || !modelId) {
        return undefined;
    }
    const stripped = stripModelPrefix(modelId);
    const key = getModelPreferenceKey(modelId);

    const directCandidates = [key, stripped, modelId.trim()].filter(Boolean);
    for (const candidate of directCandidates) {
        if (prefs[candidate]) {
            return prefs[candidate];
        }
    }

    const lowerCandidates = new Set(directCandidates.map((c) => c.toLowerCase()));
    const baseLower = path.posix.basename(stripped.replace(/\\/g, '/')).toLowerCase();
    for (const [entryKey, value] of Object.entries(prefs)) {
        const entryLower = entryKey.toLowerCase();
        if (lowerCandidates.has(entryLower)) {
            return value;
        }
        if (baseLower && !GENERIC_FILENAMES.has(baseLower) && path.posix.basename(entryLower) === baseLower) {
            return value;
        }
    }
    return undefined;
}

export function loadAllModelPreferences(storePath = getDefaultModelPreferencesPath()): ModelPreferencesMap {
    try {
        if (!fs.existsSync(storePath)) {
            return {};
        }
        const raw = fs.readFileSync(storePath, 'utf8');
        if (!raw.trim()) {
            return {};
        }
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return {};
        }
        return parsed as ModelPreferencesMap;
    } catch {
        return {};
    }
}

export function getModelPreference(
    modelId: string,
    storePath = getDefaultModelPreferencesPath(),
): ModelTuningPreference | undefined {
    const prefs = loadAllModelPreferences(storePath);
    return resolveModelPreferenceFromMap(prefs, modelId);
}

export function saveModelPreference(
    modelId: string,
    preference: ModelTuningPreference,
    storePath = getDefaultModelPreferencesPath(),
): ModelPreferencesMap {
    const key = getModelPreferenceKey(modelId);
    if (!key) {
        return loadAllModelPreferences(storePath);
    }

    const current = loadAllModelPreferences(storePath);
    const rawPref = preference as ModelTuningPreference & Record<string, any>;
    const normalizedRuntimeId = pickNonEmptyString(rawPref.runtimeId, rawPref.runtime_id);
    const normalizedTp = pickDefined(rawPref.tensorParallelSize, rawPref.tensor_parallel_size);
    const normalizedGpuMem = pickDefined(rawPref.gpuMemoryUtilization, rawPref.gpu_memory_utilization);
    const normalizedTopP = pickDefined(rawPref.topP, rawPref.top_p);
    const normalizedTopK = pickDefined(rawPref.topK, rawPref.top_k);
    const normalizedMinP = pickDefined(rawPref.minP, rawPref.min_p);
    const normalizedRepeatPenalty = pickDefined(rawPref.repeatPenalty, rawPref.repeat_penalty);
    const normalizedFrequencyPenalty = pickDefined(rawPref.frequencyPenalty, rawPref.frequency_penalty);
    const normalizedPresencePenalty = pickDefined(rawPref.presencePenalty, rawPref.presence_penalty);
    const normalizedLazyMode = normalizeLazyMode(rawPref.lazyMode, rawPref.lazy_mode);
    const normalizedOffloadPleToCpu = pickDefined(rawPref.offloadPleToCpu, rawPref.offload_ple_to_cpu);
    const normalizedPlePath = pickNonEmptyString(rawPref.plePath, rawPref.ple_path);
    const normalizedMmprojPath = pickNonEmptyString(rawPref.mmprojPath, rawPref.mmproj_path);
    const normalizedOverrideTensor = pickNonEmptyString(rawPref.overrideTensor, rawPref.override_tensor);
    const normalizedSpeculativeType = pickNonEmptyString(rawPref.speculativeType, rawPref.speculative_type);
    const normalizedSpecDraftModel = pickNonEmptyString(rawPref.specDraftModel, rawPref.spec_draft_model);
    const normalizedSpecDraftNMax = pickInt(rawPref.specDraftNMax, rawPref.spec_draft_n_max);
    const normalizedSpecDraftNMin = pickInt(rawPref.specDraftNMin, rawPref.spec_draft_n_min);
    const normalizedLookupCachePath = pickNonEmptyString(rawPref.lookupCachePath, rawPref.lookup_cache_path);
    const normalizedReasoningMode = normalizeReasoningMode(rawPref.reasoningMode, rawPref.reasoning_mode);
    const normalizedReasoningEffort = normalizeReasoningEffort(rawPref.reasoningEffort, rawPref.reasoning_effort);
    const normalizedReasoningBudget = pickInt(rawPref.reasoningBudget, rawPref.reasoning_budget);
    const normalizedAliasKeys = new Set([
        'runtime_id',
        'tensor_parallel_size',
        'gpu_memory_utilization',
        'top_p',
        'top_k',
        'min_p',
        'repeat_penalty',
        'frequency_penalty',
        'presence_penalty',
        'lazyMode',
        'lazy_mode',
        'offloadPleToCpu',
        'offload_ple_to_cpu',
        'plePath',
        'ple_path',
        'mmproj_path',
        'overrideTensor',
        'override_tensor',
        'speculativeType',
        'speculative_type',
        'specDraftModel',
        'spec_draft_model',
        'specDraftNMax',
        'spec_draft_n_max',
        'specDraftNMin',
        'spec_draft_n_min',
        'lookupCachePath',
        'lookup_cache_path',
        'reasoningMode',
        'reasoning_mode',
        'reasoningEffort',
        'reasoning_effort',
        'reasoningBudget',
        'reasoning_budget',
    ]);
    const sanitizedRaw = Object.fromEntries(
        Object.entries(rawPref).filter(
            ([k, value]) => value !== undefined && value !== '' && !normalizedAliasKeys.has(k),
        ),
    );
    const cleanedPref: ModelTuningPreference = {
        ...sanitizedRaw,
        ...(normalizedRuntimeId !== undefined ? { runtimeId: normalizedRuntimeId } : {}),
        ...(normalizedTp !== undefined ? { tensorParallelSize: normalizedTp } : {}),
        ...(normalizedGpuMem !== undefined ? { gpuMemoryUtilization: normalizedGpuMem } : {}),
        ...(normalizedTopP !== undefined ? { topP: normalizedTopP } : {}),
        ...(normalizedTopK !== undefined ? { topK: normalizedTopK } : {}),
        ...(normalizedMinP !== undefined ? { minP: normalizedMinP } : {}),
        ...(normalizedRepeatPenalty !== undefined ? { repeatPenalty: normalizedRepeatPenalty } : {}),
        ...(normalizedFrequencyPenalty !== undefined ? { frequencyPenalty: normalizedFrequencyPenalty } : {}),
        ...(normalizedPresencePenalty !== undefined ? { presencePenalty: normalizedPresencePenalty } : {}),
        ...(normalizedLazyMode !== undefined ? { lazyMode: normalizedLazyMode } : {}),
        ...(normalizedOffloadPleToCpu !== undefined ? { offloadPleToCpu: normalizedOffloadPleToCpu } : {}),
        ...(normalizedPlePath !== undefined ? { plePath: normalizedPlePath } : {}),
        ...(normalizedMmprojPath !== undefined ? { mmprojPath: normalizedMmprojPath } : {}),
        ...(normalizedOverrideTensor !== undefined ? { overrideTensor: normalizedOverrideTensor } : {}),
        ...(normalizedSpeculativeType !== undefined ? { speculativeType: normalizedSpeculativeType } : {}),
        ...(normalizedSpecDraftModel !== undefined ? { specDraftModel: normalizedSpecDraftModel } : {}),
        ...(normalizedSpecDraftNMax !== undefined ? { specDraftNMax: normalizedSpecDraftNMax } : {}),
        ...(normalizedSpecDraftNMin !== undefined ? { specDraftNMin: normalizedSpecDraftNMin } : {}),
        ...(normalizedLookupCachePath !== undefined ? { lookupCachePath: normalizedLookupCachePath } : {}),
        ...(normalizedReasoningMode !== undefined ? { reasoningMode: normalizedReasoningMode } : {}),
        ...(normalizedReasoningEffort !== undefined ? { reasoningEffort: normalizedReasoningEffort } : {}),
        ...(normalizedReasoningBudget !== undefined ? { reasoningBudget: normalizedReasoningBudget } : {}),
        modelId: stripModelPrefix(modelId),
        updatedAt: new Date().toISOString(),
    };

    const next: ModelPreferencesMap = {
        ...current,
        [key]: cleanedPref,
    };

    const dir = path.dirname(storePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${storePath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2), 'utf8');
    fs.renameSync(tmpPath, storePath);
    return next;
}

function pickDefined<T>(...values: Array<T | undefined>): T | undefined {
    for (const value of values) {
        if (value !== undefined) {
            return value;
        }
    }
    return undefined;
}

function pickNonEmptyString(...values: Array<string | undefined>): string | undefined {
    for (const value of values) {
        if (typeof value === 'string' && value.trim().length > 0) {
            return value.trim();
        }
    }
    return undefined;
}

function pickInt(...values: Array<number | string | undefined>): number | undefined {
    for (const value of values) {
        if (value === undefined || value === null || value === '') {
            continue;
        }
        const num = typeof value === 'number' ? value : Number(value);
        if (Number.isFinite(num)) {
            return Math.trunc(num);
        }
    }
    return undefined;
}

function normalizeLazyMode(...values: Array<string | undefined>): 'auto' | 'on' | 'off' | undefined {
    const clean = pickNonEmptyString(...values)?.toLowerCase();
    if (clean === 'auto' || clean === 'on' || clean === 'off') {
        return clean;
    }
    return undefined;
}

function normalizeReasoningMode(...values: Array<string | undefined>): 'auto' | 'on' | 'off' | undefined {
    const clean = pickNonEmptyString(...values)?.toLowerCase();
    return (clean === 'auto' || clean === 'on' || clean === 'off') ? clean : undefined;
}

function normalizeReasoningEffort(
    ...values: Array<string | undefined>
): 'auto' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | undefined {
    const clean = pickNonEmptyString(...values)?.toLowerCase();
    return (clean === 'auto' || clean === 'minimal' || clean === 'low' || clean === 'medium' || clean === 'high' || clean === 'xhigh' || clean === 'max')
        ? clean
        : undefined;
}

/**
 * Merges saved per-model tuning preferences with explicit request fields into
 * the daemon `/v1/models/load` snake_case payload so loading from either Settings
 * or the Chat Model Selector honors the user's saved tuning profile.
 */
export function buildDaemonLoadPayload(
    modelId: string,
    incomingData: Record<string, any> = {},
    savedPref?: ModelTuningPreference,
): Record<string, any> {
    const cleanModelId = stripModelPrefix(modelId);
    const cacheTypeK = pickNonEmptyString(incomingData.cacheTypeK, incomingData.cache_type_k, savedPref?.cacheTypeK);
    const cacheTypeV = pickNonEmptyString(incomingData.cacheTypeV, incomingData.cache_type_v, savedPref?.cacheTypeV);
    const offloadToCpu = pickDefined(
        incomingData.offloadToCpu,
        incomingData.offload_to_cpu,
        incomingData.offloadContextToCpu,
        incomingData.offload_context_to_cpu,
        savedPref?.offloadToCpu,
        savedPref?.offloadContextToCpu,
    );
    const offloadContextToCpu = pickDefined(
        incomingData.offloadContextToCpu,
        incomingData.offload_context_to_cpu,
        savedPref?.offloadContextToCpu,
    );

    const totalLayers = incomingData.totalLayers ?? incomingData.total_layers ?? savedPref?.totalLayers;
    let nGpuLayers = pickDefined(incomingData.nGPULayers, incomingData.n_gpu_layers, savedPref?.nGPULayers);
    if (typeof nGpuLayers === 'number' && (nGpuLayers < 0 || nGpuLayers >= 999 || (typeof totalLayers === 'number' && totalLayers > 0 && nGpuLayers >= totalLayers - 1))) {
        nGpuLayers = -1; // Full GPU offload (in llama.cpp, -1 offloads all transformer blocks + output/embedding layers)
    }

    const payload: Record<string, any> = {
        model_path: cleanModelId,
        target: pickNonEmptyString(incomingData.target) ?? cleanModelId,
        modality: pickNonEmptyString(incomingData.modality, savedPref?.modality),
        model_family: pickNonEmptyString(incomingData.modelFamily, incomingData.model_family, savedPref?.modelFamily),
        ctx_size: pickDefined(incomingData.ctxSize, incomingData.ctx_size, savedPref?.ctxSize),
        n_gpu_layers: nGpuLayers,
        n_threads: pickDefined(incomingData.nThreads, incomingData.n_threads, savedPref?.nThreads),
        n_batch: pickDefined(incomingData.nBatch, incomingData.n_batch, savedPref?.nBatch),
        n_ubatch: pickDefined(incomingData.nUbatch, incomingData.n_ubatch, savedPref?.nUbatch),
        backend_preference: pickNonEmptyString(
            incomingData.backendPreference,
            incomingData.backend_preference,
            savedPref?.backendPreference,
        ),
        runtime_id: pickNonEmptyString(
            incomingData.runtimeId,
            incomingData.runtime_id,
            savedPref?.runtimeId,
            (savedPref as any)?.runtime_id,
        ),
        tensor_parallel_size: pickDefined(
            incomingData.tensorParallelSize,
            incomingData.tensor_parallel_size,
            savedPref?.tensorParallelSize,
            (savedPref as any)?.tensor_parallel_size,
        ),
        gpu_memory_utilization: pickDefined(
            incomingData.gpuMemoryUtilization,
            incomingData.gpu_memory_utilization,
            savedPref?.gpuMemoryUtilization,
            (savedPref as any)?.gpu_memory_utilization,
        ),
        use_mmap: pickDefined(incomingData.useMmap, incomingData.use_mmap, savedPref?.useMmap),
        flash_attn: pickDefined(incomingData.flashAttn, incomingData.flash_attn, savedPref?.flashAttn),
        offload_context_to_cpu: offloadContextToCpu,
        no_kv_offload: pickDefined(
            incomingData.noKvOffload,
            incomingData.no_kv_offload,
            offloadContextToCpu,
            savedPref?.noKvOffload,
        ),
        kv_quant: pickNonEmptyString(incomingData.kvQuant, incomingData.kv_quant, savedPref?.kvQuant)
            ?? (cacheTypeK && cacheTypeK !== 'f16' ? cacheTypeK : undefined),
        cache_type_k: cacheTypeK,
        cache_type_v: cacheTypeV,
        lazy_mode: normalizeLazyMode(
            incomingData.lazyMode,
            incomingData.lazy_mode,
            savedPref?.lazyMode,
            (savedPref as any)?.lazy_mode,
        ),
        offload_ple_to_cpu: pickDefined(
            incomingData.offloadPleToCpu,
            incomingData.offload_ple_to_cpu,
            savedPref?.offloadPleToCpu,
            (savedPref as any)?.offload_ple_to_cpu,
        ),
        ple_path: pickNonEmptyString(
            incomingData.plePath,
            incomingData.ple_path,
            savedPref?.plePath,
            (savedPref as any)?.ple_path,
        ),
        mmproj_path: pickNonEmptyString(
            incomingData.mmprojPath,
            incomingData.mmproj_path,
            savedPref?.mmprojPath,
            (savedPref as any)?.mmproj_path,
        ),
        override_tensor: pickNonEmptyString(
            incomingData.overrideTensor,
            incomingData.override_tensor,
            savedPref?.overrideTensor,
            (savedPref as any)?.override_tensor,
        ),
        speculative_type: pickNonEmptyString(
            incomingData.speculativeType,
            incomingData.speculative_type,
            savedPref?.speculativeType,
            (savedPref as any)?.speculative_type,
        ),
        spec_draft_model: pickNonEmptyString(
            incomingData.specDraftModel,
            incomingData.spec_draft_model,
            savedPref?.specDraftModel,
            (savedPref as any)?.spec_draft_model,
        ),
        spec_draft_n_max: pickInt(
            incomingData.specDraftNMax,
            incomingData.spec_draft_n_max,
            savedPref?.specDraftNMax,
            (savedPref as any)?.spec_draft_n_max,
        ),
        spec_draft_n_min: pickInt(
            incomingData.specDraftNMin,
            incomingData.spec_draft_n_min,
            savedPref?.specDraftNMin,
            (savedPref as any)?.spec_draft_n_min,
        ),
        lookup_cache_path: pickNonEmptyString(
            incomingData.lookupCachePath,
            incomingData.lookup_cache_path,
            savedPref?.lookupCachePath,
            (savedPref as any)?.lookup_cache_path,
        ),
        reasoning_mode: normalizeReasoningMode(incomingData.reasoningMode, incomingData.reasoning_mode, savedPref?.reasoningMode, (savedPref as any)?.reasoning_mode),
        reasoning_effort: normalizeReasoningEffort(incomingData.reasoningEffort, incomingData.reasoning_effort, savedPref?.reasoningEffort, (savedPref as any)?.reasoning_effort),
        reasoning_budget: pickInt(incomingData.reasoningBudget, incomingData.reasoning_budget, savedPref?.reasoningBudget, (savedPref as any)?.reasoning_budget),
        temperature: pickDefined(incomingData.temperature, savedPref?.temperature),
        top_p: pickDefined(incomingData.topP, incomingData.top_p, savedPref?.topP),
        steps: pickDefined(incomingData.steps, savedPref?.steps),
        cfg_scale: pickDefined(incomingData.cfgScale, incomingData.cfg_scale, savedPref?.cfgScale),
        resolution: pickNonEmptyString(incomingData.resolution, savedPref?.resolution),
        sampler: pickNonEmptyString(incomingData.sampler, savedPref?.sampler),
        vae_tiling: pickDefined(incomingData.vaeTiling, incomingData.vae_tiling, savedPref?.vaeTiling),
        vae_path: pickNonEmptyString(incomingData.vaePath, incomingData.vae_path, savedPref?.vaePath),
        clip_path: pickNonEmptyString(incomingData.clipPath, incomingData.clip_path, savedPref?.clipPath),
        t5_path: pickNonEmptyString(incomingData.t5Path, incomingData.t5_path, savedPref?.t5Path),
        lora_path: pickNonEmptyString(incomingData.loraPath, incomingData.lora_path, savedPref?.loraPath),
        lora_scale: pickDefined(incomingData.loraScale, incomingData.lora_scale, savedPref?.loraScale),
        video_frames: pickDefined(incomingData.videoFrames, incomingData.video_frames, savedPref?.videoFrames),
        fps: pickDefined(incomingData.videoFps, incomingData.fps, savedPref?.videoFps),
        flow_shift: pickDefined(incomingData.flowShift, incomingData.flow_shift, savedPref?.flowShift),
        temporal_tiling: pickDefined(
            incomingData.temporalTiling,
            incomingData.temporal_tiling,
            savedPref?.temporalTiling,
        ),
        offload_to_cpu: offloadToCpu,
        diffusion_flash_attn: pickDefined(
            incomingData.diffusionFlashAttn,
            incomingData.diffusion_flash_attn,
            savedPref?.diffusionFlashAttn,
        ),
    };

    return Object.fromEntries(
        Object.entries(payload).filter(([, value]) => value !== undefined),
    );
}
