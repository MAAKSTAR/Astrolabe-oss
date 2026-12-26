import { describe, expect, it } from 'vitest';
import {
  buildModelTuningRequest,
  resolveSavedModelPreference,
  type InspectorTuningState,
} from '../../components/settings/modelPreferencesClient';

const baseState: InspectorTuningState = {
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
  selectedVae: '/vae/qwen.safetensors',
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

describe('modelPreferencesClient', () => {
  it('resolves saved preferences across path, prefixed id, and filename keys', () => {
    const prefs = {
      'Xing4.0-29B-A4B-IQ3_M-MTP.gguf': { ctxSize: 65536, nGPULayers: 35 },
      'flux-dev/model.safetensors': { steps: 28, resolution: '1024x1024' },
    };

    expect(
      resolveSavedModelPreference(prefs, '/home/user/.exovon/models/Xing4.0-29B-A4B-IQ3_M-MTP.gguf')?.ctxSize,
    ).toBe(65536);
    expect(
      resolveSavedModelPreference(prefs, 'local:xing4.0-29b-a4b-iq3_m-mtp.gguf')?.nGPULayers,
    ).toBe(35);
    expect(
      resolveSavedModelPreference(prefs, '/models/flux-dev/model.safetensors')?.steps,
    ).toBe(28);
  });

  it('builds consistent tuning payloads for Save Preference vs Load Model with Settings', () => {
    const llmSave = buildModelTuningRequest(
      { modelFamily: 'text_llm' },
      baseState,
      { includeTarget: false },
    );
    expect(llmSave).not.toHaveProperty('target');
    expect(llmSave).toMatchObject({
      modality: 'llm',
      modelFamily: 'text_llm',
      ctxSize: 32768,
      nGPULayers: 42,
      cacheTypeK: 'q8_0',
      useMmap: false,
      offloadContextToCpu: true,
    });

    const videoLoad = buildModelTuningRequest(
      { modelFamily: 'diffusion_flow', isVideo: true },
      baseState,
      { includeTarget: true },
    );
    expect(videoLoad).toMatchObject({
      target: 'video',
      modality: 'video',
      steps: 14,
      cfgScale: 2.5,
      resolution: '1024x1024',
      vaePath: '/vae/qwen.safetensors',
      videoFrames: 25,
      videoFps: 24,
      flowShift: 6.0,
      temporalTiling: true,
    });
    expect(videoLoad.loraPath).toBeUndefined();
  });

  it('serializes text_llm sampling and penalty parameters when provided', () => {
    const req = buildModelTuningRequest(
      { modelFamily: 'text_llm' },
      {
        ...baseState,
        temperature: 1.0,
        topP: 1.0,
        topK: 0,
        minP: 0.0,
        repeatPenalty: 1.0,
        frequencyPenalty: 0.0,
        presencePenalty: 0.0,
      },
      { includeTarget: false },
    );

    expect(req).toMatchObject({
      modality: 'llm',
      modelFamily: 'text_llm',
      temperature: 1.0,
      topP: 1.0,
      topK: 0,
      minP: 0.0,
      repeatPenalty: 1.0,
      frequencyPenalty: 0.0,
      presencePenalty: 0.0,
    });
  });

  it('serializes Qwen4 PLE offload and speculative decoding fields for load vs save', () => {
    const qwenState: InspectorTuningState = {
      ...baseState,
      lazyMode: 'on',
      offloadPleToCpu: true,
      plePath: '/models/engram/qwen4.gguf_file',
      overrideTensor: '.ffn_.*_exps.=CPU',
      speculativeType: 'draft-mtp',
      specDraftNMax: 3,
      specDraftNMin: 0,
      lookupCachePath: '/tmp/ngram.bin',
    };

    const loadPayload = buildModelTuningRequest({ modelFamily: 'text_llm' }, qwenState, {
      includeTarget: true,
    });
    expect(loadPayload).toMatchObject({
      lazy_mode: 'on',
      offload_ple_to_cpu: true,
      ple_path: '/models/engram/qwen4.gguf_file',
      override_tensor: '.ffn_.*_exps.=CPU',
      speculative_type: 'draft-mtp',
      spec_draft_n_max: 3,
      spec_draft_n_min: 0,
    });
    expect(loadPayload).not.toHaveProperty('lookup_cache_path');

    const savePayload = buildModelTuningRequest({ modelFamily: 'text_llm' }, qwenState, {
      includeTarget: false,
    });
    expect(savePayload).toMatchObject({
      lazyMode: 'on',
      offloadPleToCpu: true,
      plePath: '/models/engram/qwen4.gguf_file',
      overrideTensor: '.ffn_.*_exps.=CPU',
      speculativeType: 'draft-mtp',
      specDraftNMax: 3,
      specDraftNMin: 0,
      lookupCachePath: '/tmp/ngram.bin',
    });

    const neutralLoad = buildModelTuningRequest(
      { modelFamily: 'text_llm' },
      { ...baseState, lazyMode: 'auto', offloadPleToCpu: false, speculativeType: 'none' },
      { includeTarget: true },
    );
    expect(neutralLoad).toMatchObject({ lazy_mode: 'auto', offload_ple_to_cpu: false });
    expect(neutralLoad).not.toHaveProperty('speculative_type');
  });

  it('serializes reasoningMode and reasoningEffort for text_llm', () => {
    const req = buildModelTuningRequest(
      { modelFamily: 'text_llm' },
      { ...baseState, reasoningMode: 'off', reasoningEffort: 'low' },
      { includeTarget: true },
    );
    expect(req).toMatchObject({
      reasoningMode: 'off',
      reasoningEffort: 'low',
    });
  });

  it('serializes mmprojPath for load (mmproj_path) and preference save (mmprojPath)', () => {
    const state = {
      ...baseState,
      mmprojPath: '/models/components/mmproj/mmproj-Qwen4-35B-A3B-BF16.gguf',
    };
    const loadPayload = buildModelTuningRequest({ modelFamily: 'text_llm' }, state, {
      includeTarget: true,
    });
    expect(loadPayload.mmproj_path).toBe('/models/components/mmproj/mmproj-Qwen4-35B-A3B-BF16.gguf');

    const savePayload = buildModelTuningRequest({ modelFamily: 'text_llm' }, state, {
      includeTarget: false,
    });
    expect(savePayload.mmprojPath).toBe('/models/components/mmproj/mmproj-Qwen4-35B-A3B-BF16.gguf');
  });

  it('serializes draft-dflash2 and specDraftModel across load and preference save', () => {
    const state = {
      ...baseState,
      speculativeType: 'draft-dflash2',
      specDraftModel: '/models/components/draft/Qwen4-35B-A3B-DFlash2-Q4_K_M.gguf',
      specDraftNMax: 8,
      specDraftNMin: 1,
    };
    const loadPayload = buildModelTuningRequest({ modelFamily: 'text_llm' }, state, {
      includeTarget: true,
    });
    expect(loadPayload).toMatchObject({
      speculative_type: 'draft-dflash2',
      spec_draft_model: '/models/components/draft/Qwen4-35B-A3B-DFlash2-Q4_K_M.gguf',
      spec_draft_n_max: 8,
      spec_draft_n_min: 1,
    });

    const savePayload = buildModelTuningRequest({ modelFamily: 'text_llm' }, state, {
      includeTarget: false,
    });
    expect(savePayload).toMatchObject({
      speculativeType: 'draft-dflash2',
      specDraftModel: '/models/components/draft/Qwen4-35B-A3B-DFlash2-Q4_K_M.gguf',
      specDraftNMax: 8,
      specDraftNMin: 1,
    });
  });
});
