import { useCallback, useEffect, useState } from 'react';
import type {
  InstallRuntimeCommandPayload,
  RuntimesCatalogData,
  RuntimesStateMessage,
} from './runtimeTypes';

export interface VsCodeApiLike {
  postMessage: (msg: unknown) => void;
}

export interface UseRuntimesCatalogResult {
  data: RuntimesCatalogData | null;
  loading: boolean;
  installingId: string | null;
  error: string | null;
  lastMessage: string | null;
  refresh: () => void;
  installRuntime: (payload: InstallRuntimeCommandPayload) => void;
  selectDefaultRuntime: (runtimeId: string, backend?: string) => void;
  removeRuntime: (runtimeId: string, backend?: string) => void;
}

export function useRuntimesCatalog(
  vscodeApi?: VsCodeApiLike | null,
  daemonRunning = true,
): UseRuntimesCatalogResult {
  const [data, setData] = useState<RuntimesCatalogData | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastMessage, setLastMessage] = useState<string | null>(null);

  const refresh = useCallback(() => {
    if (!vscodeApi) return;
    setLoading(true);
    vscodeApi.postMessage({ command: 'getRuntimes' });
  }, [vscodeApi]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const msg = event.data as RuntimesStateMessage | undefined;
      if (!msg || msg.type !== 'runtimesState') return;
      if ('data' in msg) setData(msg.data ?? null);
      if (typeof msg.loading === 'boolean') setLoading(msg.loading);
      if ('installingId' in msg) setInstallingId(msg.installingId ?? null);
      if ('error' in msg) setError(msg.error ?? null);
      if ('lastMessage' in msg) setLastMessage(msg.lastMessage ?? null);
    };

    window.addEventListener('message', onMessage);
    if (daemonRunning && vscodeApi) {
      setLoading(true);
      vscodeApi.postMessage({ command: 'getRuntimes' });
    }
    return () => window.removeEventListener('message', onMessage);
  }, [daemonRunning, vscodeApi]);

  const installRuntime = useCallback(
    (payload: InstallRuntimeCommandPayload) => {
      if (!vscodeApi) return;
      setError(null);
      setLastMessage(null);
      vscodeApi.postMessage({
        command: 'installRuntime',
        ...payload,
      });
    },
    [vscodeApi],
  );

  const selectDefaultRuntime = useCallback(
    (runtimeId: string, backend?: string) => {
      if (!vscodeApi) return;
      setError(null);
      setLastMessage(null);
      vscodeApi.postMessage({
        command: 'selectDefaultRuntime',
        runtimeId,
        ...(backend ? { backend } : {}),
      });
    },
    [vscodeApi],
  );

  const removeRuntime = useCallback(
    (runtimeId: string, backend?: string) => {
      if (!vscodeApi) return;
      setError(null);
      setLastMessage(null);
      vscodeApi.postMessage({
        command: 'removeRuntime',
        runtimeId,
        ...(backend ? { backend } : {}),
      });
    },
    [vscodeApi],
  );

  return {
    data,
    loading,
    installingId,
    error,
    lastMessage,
    refresh,
    installRuntime,
    selectDefaultRuntime,
    removeRuntime,
  };
}
