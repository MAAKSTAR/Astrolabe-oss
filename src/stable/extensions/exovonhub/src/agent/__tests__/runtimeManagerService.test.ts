import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('vscode', () => ({
  Disposable: class {
    private readonly fn: () => void;
    constructor(fn: () => void) {
      this.fn = fn;
    }
    dispose() {
      this.fn();
    }
  },
}));

import { RuntimeManagerService, RuntimeManagerUiState } from '../RuntimeManagerService';

describe('RuntimeManagerService', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    RuntimeManagerService.resetForTests();
    vi.restoreAllMocks();
  });

  it('fetches runtime catalog and broadcasts state updates', async () => {
    const catalog = {
      default_runtime_id: 'llama-cpp',
      active_runtime_id: 'llama-cpp',
      detected_hardware: {
        gpu: 'NVIDIA RTX 4090',
        backend_recommendation: 'cuda',
        has_nvidia: true,
        unified_memory: false,
      },
      runtimes: [
        {
          id: 'llama-cpp',
          name: 'llama.cpp',
          kind: 'llama_cpp',
          repo_or_url: 'ggml-org/llama.cpp',
          description: 'Upstream llama.cpp',
          source_type: 'github_release',
          backends: ['cuda', 'vulkan', 'cpu'],
          selected_backend: 'cuda',
          installed: true,
          installed_backends: ['cuda'],
          active_version: 'b5000',
          binary_path: '/tmp/llama-server',
          endpoint_url: null,
          supported_formats: ['gguf'],
          recommended_for_hardware: true,
          capabilities: {
            supports_ngl: true,
            supports_kv_quant: true,
            supports_flash_attn: true,
            supports_mmap: true,
            supports_no_kv_offload: true,
            supports_batch: true,
            supports_repeat_penalty: true,
            supports_timings: true,
            supports_tp: false,
            supports_gpu_mem_util: false,
          },
          install_state: null,
        },
      ],
    };

    const fetchMock = vi.fn(async (url: string) => {
      expect(url).toBe('http://127.0.0.1:47990/v1/system/runtimes');
      return new Response(JSON.stringify(catalog), { status: 200 });
    });
    globalThis.fetch = fetchMock as any;

    const service = new RuntimeManagerService();
    const seen: RuntimeManagerUiState[] = [];
    const sub = service.onStateChange((s) => seen.push(s));

    const result = await service.fetchRuntimes();
    expect(result?.default_runtime_id).toBe('llama-cpp');
    expect(service.getState().data?.runtimes).toHaveLength(1);
    expect(service.getRuntimeCapabilities('llama-cpp')?.supports_repeat_penalty).toBe(true);
    expect(seen.some((s) => s.loading === true)).toBe(true);
    expect(seen[seen.length - 1].loading).toBe(false);

    sub.dispose();
    service.dispose();
  });

  it('tracks installingId during installRuntime and calls selectDefaultRuntime and removeRuntime', async () => {
    const calls: Array<{ url: string; body?: any }> = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, body });

      if (url.endsWith('/v1/system/runtimes')) {
        return new Response(
          JSON.stringify({
            default_runtime_id: 'vllm',
            active_runtime_id: null,
            detected_hardware: {
              gpu: 'NVIDIA',
              backend_recommendation: 'cuda',
              has_nvidia: true,
              unified_memory: false,
            },
            runtimes: [],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ success: true, message: 'OK' }), { status: 200 });
    });
    globalThis.fetch = fetchMock as any;

    const service = new RuntimeManagerService();
    const states: RuntimeManagerUiState[] = [];
    service.onStateChange((s) => states.push(s));

    await service.installRuntime({ runtimeId: 'vllm', backend: 'cuda' });
    expect(states.some((s) => s.installingId === 'vllm')).toBe(true);
    expect(states[states.length - 1].installingId).toBeNull();

    await service.selectDefaultRuntime({ runtimeId: 'vllm', backend: 'cuda' });
    await service.removeRuntime({ runtimeId: 'vllm', backend: 'cuda' });

    expect(calls.find((c) => c.url.endsWith('/install'))?.body).toEqual({
      runtime_id: 'vllm',
      backend: 'cuda',
    });
    expect(calls.find((c) => c.url.endsWith('/select'))?.body).toEqual({
      runtime_id: 'vllm',
      backend: 'cuda',
    });
    expect(calls.find((c) => c.url.endsWith('/remove'))?.body).toEqual({
      runtime_id: 'vllm',
      backend: 'cuda',
    });

    service.dispose();
  });

  it('guards against concurrent installs and reconciles installingId with backend install_state', async () => {
    let resolveFirstInstall!: (value: Response) => void;
    let installPostCount = 0;
    let backendInstallStatus: string | null = 'resolving';

    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/v1/system/runtimes/install')) {
        installPostCount += 1;
        if (installPostCount === 1) {
          return new Promise<Response>((resolve) => {
            resolveFirstInstall = resolve;
          });
        }
        return new Response(JSON.stringify({ success: true, message: 'Installed' }), { status: 200 });
      }
      if (url.endsWith('/v1/system/runtimes')) {
        return new Response(
          JSON.stringify({
            default_runtime_id: 'llama-cpp',
            active_runtime_id: null,
            detected_hardware: {
              gpu: 'AMD Radeon',
              backend_recommendation: 'vulkan',
              has_nvidia: false,
              unified_memory: false,
            },
            runtimes: [
              {
                id: 'prismml-llama',
                name: 'PrismML',
                kind: 'llama_cpp',
                repo_or_url: 'PrismML-Eng/llama.cpp',
                description: 'PrismML fork',
                source_type: 'github_release',
                backends: ['vulkan'],
                selected_backend: 'vulkan',
                installed: false,
                installed_backends: [],
                active_version: null,
                binary_path: null,
                endpoint_url: null,
                supported_formats: ['gguf'],
                recommended_for_hardware: true,
                capabilities: {
                  supports_ngl: true,
                  supports_kv_quant: true,
                  supports_flash_attn: true,
                  supports_mmap: true,
                  supports_no_kv_offload: true,
                  supports_batch: true,
                  supports_repeat_penalty: true,
                  supports_timings: true,
                  supports_tp: false,
                  supports_gpu_mem_util: false,
                },
                install_state: backendInstallStatus
                  ? { status: backendInstallStatus, percent: 25, message: 'Resolving...', error: null }
                  : null,
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    });
    globalThis.fetch = fetchMock as any;

    const service = new RuntimeManagerService();

    // 1. Reconcile active backend install when Settings reopens
    await service.fetchRuntimes();
    expect(service.getState().installingId).toBe('prismml-llama');

    // Concurrent install attempt is blocked while backend reports active install
    const blocked = await service.installRuntime({ runtimeId: 'llama-cpp', backend: 'vulkan' });
    expect(blocked).toBeNull();
    expect(installPostCount).toBe(0);

    // Once backend clears install_state, installingId reconciles back to null
    backendInstallStatus = null;
    await service.fetchRuntimes();
    expect(service.getState().installingId).toBeNull();

    // 2. Concurrent install guard during in-flight installRuntime POST
    const firstPromise = service.installRuntime({ runtimeId: 'prismml-llama', backend: 'vulkan' });
    expect(service.getState().installingId).toBe('prismml-llama');

    const secondResult = await service.installRuntime({ runtimeId: 'llama-cpp', backend: 'vulkan' });
    expect(secondResult).toBeNull();
    expect(installPostCount).toBe(1);

    // Simulate failed first install, then verify subsequent install clears stale error
    resolveFirstInstall(new Response(JSON.stringify({ success: false, error: 'Network error' }), { status: 500 }));
    await firstPromise;
    expect(service.getState().error).toBe('Network error');
    expect(service.getState().installingId).toBeNull();

    const retryRes = await service.installRuntime({ runtimeId: 'prismml-llama', backend: 'vulkan' });
    expect(retryRes?.success).toBe(true);
    expect(service.getState().error).toBeNull();

    service.dispose();
  });
});
