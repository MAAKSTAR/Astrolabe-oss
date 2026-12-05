import * as vscode from 'vscode';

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

export interface RuntimesCatalogResponse {
  default_runtime_id: string | null;
  active_runtime_id: string | null;
  detected_hardware: DetectedHardwareInfo;
  runtimes: RuntimeCatalogEntry[];
}

export interface InstallRuntimeParams {
  runtimeId: string;
  backend?: string;
  releaseTag?: string;
  downloadUrl?: string;
  endpointUrl?: string;
  customName?: string;
  localPath?: string;
}

export interface SelectRuntimeParams {
  runtimeId: string;
  backend?: string;
}

export interface RuntimeManagerUiState {
  data: RuntimesCatalogResponse | null;
  loading: boolean;
  installingId: string | null;
  error: string | null;
  lastMessage: string | null;
}

type RuntimesStateListener = (state: RuntimeManagerUiState) => void;

const DEFAULT_DAEMON_BASE_URL = 'http://127.0.0.1:47990';
const ACTIVE_INSTALL_STATUSES = new Set(['resolving', 'installing', 'downloading', 'extracting']);

/**
 * Coordinates multi-runtime catalog inspection, installation, selection, and removal
 * against the local exovon-daemon runtime registry.
 */
export class RuntimeManagerService implements vscode.Disposable {
  private static instance: RuntimeManagerService | undefined;

  private readonly baseUrl: string;
  private readonly listeners = new Set<RuntimesStateListener>();
  private inFlightFetch: Promise<RuntimesCatalogResponse | null> | null = null;
  private inFlightInstall = false;
  private disposed = false;

  private state: RuntimeManagerUiState = {
    data: null,
    loading: false,
    installingId: null,
    error: null,
    lastMessage: null,
  };

  public constructor(baseUrl = DEFAULT_DAEMON_BASE_URL) {
    this.baseUrl = baseUrl;
  }

  public static initialize(_context?: vscode.ExtensionContext): RuntimeManagerService {
    if (!RuntimeManagerService.instance) {
      RuntimeManagerService.instance = new RuntimeManagerService();
    }
    return RuntimeManagerService.instance;
  }

  public static getInstance(): RuntimeManagerService | undefined {
    return RuntimeManagerService.instance;
  }

  public static resetForTests(): void {
    RuntimeManagerService.instance?.dispose();
    RuntimeManagerService.instance = undefined;
  }

  public onStateChange(listener: RuntimesStateListener): vscode.Disposable {
    this.listeners.add(listener);
    listener(this.getState());
    return new vscode.Disposable(() => {
      this.listeners.delete(listener);
    });
  }

  public getState(): RuntimeManagerUiState {
    return { ...this.state };
  }

  public getRuntimeCapabilities(runtimeId?: string): RuntimeCapabilities | undefined {
    const data = this.state.data;
    if (!data?.runtimes?.length) {
      return undefined;
    }
    const targetId = runtimeId || data.active_runtime_id || data.default_runtime_id;
    if (!targetId) {
      return undefined;
    }
    return data.runtimes.find((rt) => rt.id === targetId)?.capabilities;
  }

  private emitState(patch: Partial<RuntimeManagerUiState>): void {
    this.state = {
      ...this.state,
      ...patch,
    };
    const snapshot = this.getState();
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch {
        // Ignore listener errors
      }
    }
  }

  public async fetchRuntimes(options: { silent?: boolean } = {}): Promise<RuntimesCatalogResponse | null> {
    if (this.disposed) {
      return null;
    }
    if (this.inFlightFetch) {
      return this.inFlightFetch;
    }

    if (!options.silent) {
      this.emitState({ loading: true, error: null });
    }

    this.inFlightFetch = (async () => {
      try {
        const res = await fetch(`${this.baseUrl}/v1/system/runtimes`, {
          signal: AbortSignal.timeout(15_000),
        });
        if (!res.ok) {
          throw new Error(await this.readErrorMessage(res));
        }
        const data = (await res.json()) as RuntimesCatalogResponse;
        const activeBackendInstall = data.runtimes?.find(
          (rt) => rt.install_state && ACTIVE_INSTALL_STATUSES.has(String(rt.install_state.status || '').toLowerCase()),
        );
        const reconciledInstallingId = this.inFlightInstall
          ? this.state.installingId
          : activeBackendInstall?.id ?? null;

        this.emitState({
          data,
          installingId: reconciledInstallingId,
          ...(options.silent ? {} : { loading: false, error: null }),
        });
        return data;
      } catch (err: any) {
        const errorMsg = `Failed to load runtimes: ${err?.message || String(err)}`;
        if (!options.silent) {
          this.emitState({ loading: false, error: errorMsg });
        }
        return null;
      } finally {
        this.inFlightFetch = null;
      }
    })();

    return this.inFlightFetch;
  }

  public async installRuntime(params: InstallRuntimeParams): Promise<any> {
    if (this.disposed) {
      return null;
    }
    if (this.inFlightInstall || this.state.installingId) {
      const activeId = this.state.installingId || 'another runtime';
      this.emitState({
        error: null,
        lastMessage: `Installation already in progress for ${activeId}.`,
      });
      return null;
    }

    const runtimeId = params.runtimeId;
    this.inFlightInstall = true;
    this.emitState({
      installingId: runtimeId,
      error: null,
      lastMessage: `Installing ${runtimeId}${params.backend ? ` (${params.backend})` : ''}...`,
    });

    const pollTimer = setInterval(() => {
      if (!this.disposed) {
        void this.fetchRuntimes({ silent: true });
      }
    }, 1500);

    try {
      const payload: Record<string, unknown> = { runtime_id: runtimeId };
      if (params.backend) payload.backend = params.backend;
      if (params.releaseTag) payload.release_tag = params.releaseTag;
      if (params.downloadUrl) payload.download_url = params.downloadUrl;
      if (params.endpointUrl) payload.endpoint_url = params.endpointUrl;
      if (params.customName) payload.custom_name = params.customName;
      if (params.localPath) payload.local_path = params.localPath;

      const res = await fetch(`${this.baseUrl}/v1/system/runtimes/install`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(600_000),
      });

      const body = await this.safeParseJson(res);
      if (!res.ok || body?.success === false) {
        const errMsg = body?.error || body?.message || `Daemon returned HTTP ${res.status}`;
        this.inFlightInstall = false;
        this.emitState({ installingId: null, error: errMsg, lastMessage: errMsg });
        return null;
      }

      this.inFlightInstall = false;
      await this.fetchRuntimes({ silent: true });
      const message = body?.message || `Installed runtime ${runtimeId}.`;
      this.emitState({ installingId: null, error: null, lastMessage: message });
      this.notifyHealthChanged();
      return body;
    } catch (err: any) {
      const errMsg = `Runtime install failed: ${err?.message || String(err)}`;
      this.inFlightInstall = false;
      this.emitState({ installingId: null, error: errMsg, lastMessage: errMsg });
      return null;
    } finally {
      this.inFlightInstall = false;
      clearInterval(pollTimer);
    }
  }

  public async selectDefaultRuntime(params: SelectRuntimeParams): Promise<any> {
    if (this.disposed) {
      return null;
    }
    this.emitState({ loading: true, error: null });
    try {
      const payload: Record<string, unknown> = { runtime_id: params.runtimeId };
      if (params.backend) payload.backend = params.backend;

      const res = await fetch(`${this.baseUrl}/v1/system/runtimes/select`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(20_000),
      });
      const body = await this.safeParseJson(res);
      if (!res.ok || body?.success === false) {
        const errMsg = body?.error || body?.message || `Daemon returned HTTP ${res.status}`;
        this.emitState({ loading: false, error: errMsg, lastMessage: errMsg });
        return null;
      }

      await this.fetchRuntimes({ silent: true });
      const message = body?.message || `Default runtime set to ${params.runtimeId}.`;
      this.emitState({ loading: false, error: null, lastMessage: message });
      this.notifyHealthChanged();
      return body;
    } catch (err: any) {
      const errMsg = `Failed to select runtime: ${err?.message || String(err)}`;
      this.emitState({ loading: false, error: errMsg, lastMessage: errMsg });
      return null;
    }
  }

  public async removeRuntime(params: SelectRuntimeParams): Promise<any> {
    if (this.disposed) {
      return null;
    }
    this.emitState({ loading: true, error: null });
    try {
      const payload: Record<string, unknown> = { runtime_id: params.runtimeId };
      if (params.backend) payload.backend = params.backend;

      const res = await fetch(`${this.baseUrl}/v1/system/runtimes/remove`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(30_000),
      });
      const body = await this.safeParseJson(res);
      if (!res.ok || body?.success === false) {
        const errMsg = body?.error || body?.message || `Daemon returned HTTP ${res.status}`;
        this.emitState({ loading: false, error: errMsg, lastMessage: errMsg });
        return null;
      }

      await this.fetchRuntimes({ silent: true });
      const message = body?.message || `Removed runtime ${params.runtimeId}.`;
      this.emitState({ loading: false, error: null, lastMessage: message });
      this.notifyHealthChanged();
      return body;
    } catch (err: any) {
      const errMsg = `Failed to remove runtime: ${err?.message || String(err)}`;
      this.emitState({ loading: false, error: errMsg, lastMessage: errMsg });
      return null;
    }
  }

  private async safeParseJson(res: Response): Promise<any> {
    try {
      const text = await res.text();
      return text ? JSON.parse(text) : {};
    } catch {
      return {};
    }
  }

  private async readErrorMessage(res: Response): Promise<string> {
    try {
      const text = await res.text();
      if (text) {
        try {
          const parsed = JSON.parse(text);
          if (parsed?.error || parsed?.message) {
            return String(parsed.error || parsed.message);
          }
        } catch {
          return text;
        }
      }
    } catch {
      // Ignore read errors
    }
    return `Daemon returned HTTP ${res.status}`;
  }

  private notifyHealthChanged(): void {
    try {
      const { EngineStatusBarManager } = require('./EngineStatusBarManager');
      EngineStatusBarManager.getInstance()?.checkHealth();
    } catch {
      // Ignore in test environments without vscode UI
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.listeners.clear();
  }
}
