export interface RuntimeCapabilities {
  supports_ngl: boolean;
  supports_kv_quant: boolean;
  supports_flash_attn: boolean;
  supports_mmap: boolean;
  supports_no_kv_offload: boolean;
  supports_batch: boolean;
  supports_repeat_penalty: boolean;
  supports_timings: boolean;
  supports_tp: boolean;
  supports_gpu_mem_util: boolean;
}

export interface RuntimeInstallState {
  status: string;
  percent?: number | null;
  message?: string | null;
  error?: string | null;
}

export interface RuntimeCatalogEntry {
  id: string;
  name: string;
  kind: string;
  repo_or_url: string;
  description: string;
  source_type: 'github_release' | 'python_uv' | 'external_url' | 'local_binary' | string;
  backends: string[];
  selected_backend: string | null;
  installed: boolean;
  installed_backends: string[];
  active_version: string | null;
  latest_version?: string | null;
  update_available?: boolean;
  binary_path: string | null;
  endpoint_url: string | null;
  supported_formats: string[];
  recommended_for_hardware: boolean;
  capabilities: RuntimeCapabilities;
  install_state: RuntimeInstallState | null;
}

export interface DetectedHardwareInfo {
  gpu: string;
  backend_recommendation: string;
  has_nvidia: boolean;
  unified_memory: boolean;
}

export interface RuntimesCatalogData {
  default_runtime_id: string | null;
  active_runtime_id: string | null;
  detected_hardware: DetectedHardwareInfo;
  runtimes: RuntimeCatalogEntry[];
}

export interface RuntimesStateMessage {
  type: 'runtimesState';
  data?: RuntimesCatalogData | null;
  loading?: boolean;
  installingId?: string | null;
  error?: string | null;
  lastMessage?: string | null;
}

export interface InstallRuntimeCommandPayload {
  runtimeId: string;
  backend?: string;
  releaseTag?: string;
  downloadUrl?: string;
  endpointUrl?: string;
  customName?: string;
  localPath?: string;
}

export const DEFAULT_RUNTIME_CAPABILITIES: RuntimeCapabilities = {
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
};

export function isRuntimeInstallInProgress(status?: string | null): boolean {
  const s = (status || '').toLowerCase();
  return s === 'resolving' || s === 'installing' || s === 'downloading' || s === 'extracting';
}

export function formatBackendLabel(backend: string): string {
  const lower = backend.toLowerCase();
  if (lower === 'cuda') return 'CUDA';
  if (lower === 'vulkan') return 'Vulkan';
  if (lower === 'sycl') return 'Intel SYCL';
  if (lower === 'rocm') return 'AMD ROCm';
  if (lower === 'metal') return 'Apple Metal';
  if (lower === 'cpu') return 'CPU';
  if (lower === 'auto') return 'Auto';
  return backend.toUpperCase();
}

export function formatSourceTypeLabel(sourceType: string): string {
  switch (sourceType) {
    case 'github_release':
      return 'GitHub Release';
    case 'python_uv':
      return 'Python venv / uv';
    case 'external_url':
      return 'External OpenAI URL';
    case 'local_binary':
      return 'Local Binary';
    default:
      return sourceType;
  }
}

export function getCapabilityBadges(caps: RuntimeCapabilities): string[] {
  const badges: string[] = [];
  if (caps.supports_ngl) badges.push('GPU Offload');
  if (caps.supports_flash_attn) badges.push('Flash Attn');
  if (caps.supports_kv_quant) badges.push('KV Quant');
  if (caps.supports_tp) badges.push('Tensor Parallel');
  if (caps.supports_gpu_mem_util) badges.push('VRAM Cap');
  if (caps.supports_timings) badges.push('Timings');
  return badges;
}

export function detectModelNeedsPrism(meta: {
  quant?: string;
  basename?: string;
  cleanId?: string;
}): boolean {
  const hay = `${meta.quant || ''} ${meta.basename || ''} ${meta.cleanId || ''}`;
  return /(ptq1_0|pq2_0|bonsai[-_.]?2\.5)/i.test(hay);
}

export function getModelRuntimeCompatibilityWarning(
  runtime: RuntimeCatalogEntry | null,
  meta: {
    quant?: string;
    basename?: string;
    cleanId?: string;
    format?: string;
  },
): { level: 'warning' | 'info'; message: string; suggestPrism?: boolean } | null {
  if (!runtime) return null;

  const needsPrism = detectModelNeedsPrism(meta);
  const formatsLower = (runtime.supported_formats || []).map((f) => f.toLowerCase());
  const isPrismRuntime =
    runtime.id.toLowerCase().includes('prism') ||
    runtime.repo_or_url.toLowerCase().includes('prismml') ||
    formatsLower.some((f) => f.includes('ptq1_0') || f.includes('pq2_0'));

  if (needsPrism && !isPrismRuntime) {
    return {
      level: 'warning',
      suggestPrism: true,
      message: `${meta.quant || 'PTQ1_0'} requires PrismML-Eng/llama.cpp. "${runtime.name}" cannot load PTQ1_0 / PQ2_0 weights.`,
    };
  }

  const isHfSafetensors =
    meta.format === 'HF SafeTensors' || meta.format === 'SafeTensors';
  if (
    isHfSafetensors &&
    formatsLower.length > 0 &&
    !formatsLower.some((f) => f.includes('safetensors') || f.includes('hf'))
  ) {
    return {
      level: 'warning',
      message: `"${runtime.name}" lists support for ${runtime.supported_formats.join(', ')}. Hugging Face SafeTensors models typically require vLLM or SGLang.`,
    };
  }

  if (!runtime.installed && runtime.source_type !== 'external_url') {
    return {
      level: 'info',
      message: `"${runtime.name}" is not installed yet. Install it under System & Engine before loading.`,
    };
  }

  return null;
}
