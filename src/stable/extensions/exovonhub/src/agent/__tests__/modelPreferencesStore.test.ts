import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
    buildDaemonLoadPayload,
    getModelPreference,
    getModelPreferenceKey,
    loadAllModelPreferences,
    resolveModelPreferenceFromMap,
    saveModelPreference,
} from '../ModelPreferencesStore';

describe('ModelPreferencesStore', () => {
    const tempDirs: string[] = [];

    function makeStorePath(): string {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exovon-prefs-'));
        tempDirs.push(dir);
        return path.join(dir, 'model_preferences.json');
    }

    afterEach(() => {
        while (tempDirs.length > 0) {
            const dir = tempDirs.pop()!;
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('normalizes prefixed ids and file paths to a shared preference key', () => {
        expect(getModelPreferenceKey('local:Xing4.0-29B-A4B-IQ3_M-MTP.gguf')).toBe(
            'Xing4.0-29B-A4B-IQ3_M-MTP.gguf',
        );
        expect(getModelPreferenceKey('/home/user/.models/Xing4.0-29B-A4B-IQ3_M-MTP.gguf')).toBe(
            'Xing4.0-29B-A4B-IQ3_M-MTP.gguf',
        );
        expect(getModelPreferenceKey('diffusion:flux-dev/model.safetensors')).toBe(
            'flux-dev/model.safetensors',
        );
    });

    it('persists and resolves preferences across Settings paths and Chat Sidebar ids', () => {
        const storePath = makeStorePath();
        saveModelPreference(
            '/mnt/models/Qwen-Image-2.1-Turbo-Uncensored-AD-Q3_K.gguf',
            {
                modality: 'diffusion',
                steps: 12,
                cfgScale: 2.5,
                resolution: '1024x1024',
                diffusionFlashAttn: true,
            },
            storePath,
        );

        const fromSidebar = getModelPreference(
            'diffusion:Qwen-Image-2.1-Turbo-Uncensored-AD-Q3_K.gguf',
            storePath,
        );
        expect(fromSidebar).toMatchObject({
            modality: 'diffusion',
            steps: 12,
            cfgScale: 2.5,
            resolution: '1024x1024',
            diffusionFlashAttn: true,
        });

        const all = loadAllModelPreferences(storePath);
        expect(resolveModelPreferenceFromMap(all, 'local:qwen-image-2.1-turbo-uncensored-ad-q3_k.gguf')?.steps).toBe(12);
    });

    it('merges saved LLM and diffusion preferences into daemon load payload with explicit overrides winning', () => {
        const saved = {
            ctxSize: 65536,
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
        };

        const sidebarPayload = buildDaemonLoadPayload('local:Qwen3.5-4B-Q5_K_S.gguf', {}, saved);
        expect(sidebarPayload).toMatchObject({
            model_path: 'Qwen3.5-4B-Q5_K_S.gguf',
            target: 'Qwen3.5-4B-Q5_K_S.gguf',
            ctx_size: 65536,
            n_gpu_layers: 42,
            temperature: 0.45,
            n_threads: 12,
            n_batch: 1024,
            n_ubatch: 512,
            flash_attn: true,
            use_mmap: false,
            offload_context_to_cpu: true,
            no_kv_offload: true,
            kv_quant: 'q8_0',
            cache_type_k: 'q8_0',
            cache_type_v: 'q8_0',
        });

        const explicitOverride = buildDaemonLoadPayload(
            '/models/Qwen3.5-4B-Q5_K_S.gguf',
            { ctxSize: 16384, temperature: 0.9 },
            saved,
        );
        expect(explicitOverride.ctx_size).toBe(16384);
        expect(explicitOverride.temperature).toBe(0.9);
        expect(explicitOverride.n_gpu_layers).toBe(42);
    });

    it('maps nGPULayers to -1 (Full GPU Offload) when nGPULayers >= totalLayers', () => {
        const fullOffload = buildDaemonLoadPayload(
            'LiquidAI/LFM2.5-24B-A2B-GGUF/LFM2.5-24B-A2B-QAD-Q4_0.gguf',
            { nGPULayers: 40, totalLayers: 40 },
        );
        expect(fullOffload.n_gpu_layers).toBe(-1);
    });

    it('persists runtimeId, tensorParallelSize, and gpuMemoryUtilization and maps them to daemon load payload', () => {
        const storePath = makeStorePath();
        saveModelPreference(
            '/models/Qwen3-30B-A3B-HF',
            {
                modality: 'llm',
                runtime_id: 'vllm',
                tensor_parallel_size: 2,
                gpu_memory_utilization: 0.9,
            } as any,
            storePath,
        );

        const saved = getModelPreference('local:Qwen3-30B-A3B-HF', storePath);
        expect(saved).toMatchObject({
            runtimeId: 'vllm',
            tensorParallelSize: 2,
            gpuMemoryUtilization: 0.9,
        });

        const payloadFromSaved = buildDaemonLoadPayload('local:Qwen3-30B-A3B-HF', {}, saved);
        expect(payloadFromSaved).toMatchObject({
            runtime_id: 'vllm',
            tensor_parallel_size: 2,
            gpu_memory_utilization: 0.9,
        });

        const payloadWithOverride = buildDaemonLoadPayload(
            'local:Qwen3-30B-A3B-HF',
            { runtimeId: 'sglang', tensorParallelSize: 4, gpuMemoryUtilization: 0.85 },
            saved,
        );
        expect(payloadWithOverride.runtime_id).toBe('sglang');
        expect(payloadWithOverride.tensor_parallel_size).toBe(4);
        expect(payloadWithOverride.gpu_memory_utilization).toBe(0.85);
    });

    it('persists sampling and penalty fields including zero values and normalizes snake_case keys', () => {
        const storePath = makeStorePath();
        saveModelPreference(
            'local:Inkling-2-Mini-UD-IQ4_XS.gguf',
            {
                temperature: 0,
                top_p: 1.0,
                top_k: 0,
                min_p: 0,
                repeat_penalty: 1.0,
                frequency_penalty: 0,
                presence_penalty: 0,
            } as any,
            storePath,
        );

        const saved = getModelPreference('Inkling-2-Mini-UD-IQ4_XS.gguf', storePath);
        expect(saved).toMatchObject({
            temperature: 0,
            topP: 1.0,
            topK: 0,
            minP: 0,
            repeatPenalty: 1.0,
            frequencyPenalty: 0,
            presencePenalty: 0,
        });
    });

    it('normalizes and forwards Qwen4 PLE/SSD offload and MTP speculative decoding fields without affecting non-Qwen4 defaults', () => {
        const storePath = makeStorePath();
        saveModelPreference(
            '/models/Qwen4-26B-A4B-Q4_K_M-00001-of-00002.gguf',
            {
                lazy_mode: 'on',
                offload_ple_to_cpu: true,
                ple_path: '  /models/engram/qwen4.gguf_file  ',
                override_tensor: '  blk\\.0\\.ffn=CPU  ',
                speculative_type: 'draft-dflash2',
                spec_draft_model: '  /models/components/draft/Qwen4-35B-A3B-DFlash2-Q4_K_M.gguf  ',
                spec_draft_n_max: 8,
                spec_draft_n_min: 0,
                lookup_cache_path: '  /tmp/ngram.bin  ',
            } as any,
            storePath,
        );

        const saved = getModelPreference('local:Qwen4-26B-A4B-Q4_K_M-00001-of-00002.gguf', storePath);
        expect(saved).toMatchObject({
            lazyMode: 'on',
            offloadPleToCpu: true,
            plePath: '/models/engram/qwen4.gguf_file',
            overrideTensor: 'blk\\.0\\.ffn=CPU',
            speculativeType: 'draft-dflash2',
            specDraftModel: '/models/components/draft/Qwen4-35B-A3B-DFlash2-Q4_K_M.gguf',
            specDraftNMax: 8,
            specDraftNMin: 0,
            lookupCachePath: '/tmp/ngram.bin',
        });

        const loadPayload = buildDaemonLoadPayload('local:Qwen4-26B-A4B-Q4_K_M-00001-of-00002.gguf', {}, saved);
        expect(loadPayload).toMatchObject({
            lazy_mode: 'on',
            offload_ple_to_cpu: true,
            ple_path: '/models/engram/qwen4.gguf_file',
            override_tensor: 'blk\\.0\\.ffn=CPU',
            speculative_type: 'draft-dflash2',
            spec_draft_model: '/models/components/draft/Qwen4-35B-A3B-DFlash2-Q4_K_M.gguf',
            spec_draft_n_max: 8,
            spec_draft_n_min: 0,
            lookup_cache_path: '/tmp/ngram.bin',
        });

        const explicitOverride = buildDaemonLoadPayload(
            'local:Qwen4-26B-A4B-Q4_K_M-00001-of-00002.gguf',
            { lazyMode: 'off', offloadPleToCpu: false, plePath: '  ' },
            saved,
        );
        expect(explicitOverride.lazy_mode).toBe('off');
        expect(explicitOverride.offload_ple_to_cpu).toBe(false);

        const nonQwenPayload = buildDaemonLoadPayload('local:Llama-3.2-3B-Q4_K_M.gguf', {});
        expect(nonQwenPayload.lazy_mode).toBeUndefined();
        expect(nonQwenPayload.offload_ple_to_cpu).toBeUndefined();
        expect(nonQwenPayload.ple_path).toBeUndefined();
        expect(nonQwenPayload.override_tensor).toBeUndefined();
        expect(nonQwenPayload.speculative_type).toBeUndefined();
        expect(nonQwenPayload.spec_draft_n_max).toBeUndefined();
        expect(nonQwenPayload.spec_draft_n_min).toBeUndefined();
        expect(nonQwenPayload.lookup_cache_path).toBeUndefined();
    });
});
