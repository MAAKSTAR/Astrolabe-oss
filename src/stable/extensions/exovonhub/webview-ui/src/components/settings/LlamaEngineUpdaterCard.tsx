import { useEffect, useState } from 'react';

export interface LlamaVersionStatusDto {
  installed: boolean;
  binary_path: string | null;
  current_version_raw: string | null;
  current_build: number | null;
  latest_tag: string | null;
  latest_build: number | null;
  update_available: boolean;
  platform_backend: string;
  asset_name: string | null;
  download_url: string | null;
  asset_size_bytes: number | null;
  release_url: string | null;
  release_notes: string | null;
  active_model_will_unload: boolean;
  rate_limited: boolean;
  error: string | null;
}

export interface LlamaEngineUpdaterCardProps {
  vscodeApi?: { postMessage: (msg: unknown) => void } | null;
  daemonRunning: boolean;
}

export function LlamaEngineUpdaterCard({ vscodeApi, daemonRunning }: LlamaEngineUpdaterCardProps) {
  const [status, setStatus] = useState<LlamaVersionStatusDto | null>(null);
  const [checking, setChecking] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [lastMessage, setLastMessage] = useState<string | null>(null);
  const [skippedBuild, setSkippedBuild] = useState<number | null>(null);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const msg = event.data;
      if (msg?.type === 'llamaUpdateStatus') {
        if ('status' in msg) setStatus(msg.status ?? null);
        if (typeof msg.checking === 'boolean') setChecking(msg.checking);
        if (typeof msg.updating === 'boolean') setUpdating(msg.updating);
        if ('lastMessage' in msg) setLastMessage(msg.lastMessage ?? null);
        if ('skippedBuild' in msg) setSkippedBuild(msg.skippedBuild ?? null);
      }
    };
    window.addEventListener('message', onMessage);
    if (daemonRunning && vscodeApi) {
      vscodeApi.postMessage({ command: 'checkLlamaUpdate', silent: true });
    }
    return () => window.removeEventListener('message', onMessage);
  }, [daemonRunning, vscodeApi]);

  const sizeLabel =
    status?.asset_size_bytes != null
      ? `${(status.asset_size_bytes / (1024 * 1024)).toFixed(1)} MB`
      : null;
  const isSkipped =
    status?.latest_build != null && skippedBuild !== null && status.latest_build === skippedBuild;
  const canInstall =
    Boolean(status?.download_url) && (Boolean(status?.update_available) || status?.installed === false);

  return (
    <section>
      <h3 className="text-xs font-medium text-zinc-400 px-1 mb-2">
        llama.cpp Engine Updates
      </h3>
      <div className="rounded-xl border border-white/[0.08] bg-white/[0.025] divide-y divide-white/[0.06] overflow-hidden">
        {/* Header Row */}
        <div className="px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[13px] font-medium text-zinc-100">Upstream Build Tracker</span>
              {status?.update_available && !isSkipped && (
                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                  Update available
                </span>
              )}
              {status && !status.update_available && status.installed && !status.error && (
                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white/[0.04] text-zinc-400">
                  Up to date
                </span>
              )}
            </div>
            <p className="text-xs text-zinc-400 mt-0.5">
              Tracks upstream ggml-org/llama.cpp builds matched to your detected OS and GPU backend.
            </p>
          </div>

          <button
            type="button"
            disabled={!daemonRunning || checking || updating}
            onClick={() => {
              setChecking(true);
              vscodeApi?.postMessage({ command: 'checkLlamaUpdate', silent: false });
            }}
            className="px-3 py-1.5 rounded-md text-xs text-zinc-200 bg-white/[0.06] hover:bg-white/[0.11] border border-white/[0.06] disabled:opacity-50 transition-colors cursor-pointer shrink-0 flex items-center gap-1.5"
          >
            <svg
              className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
              <path d="M21 3v5h-5" />
            </svg>
            <span>{checking ? 'Checking...' : 'Check llama.cpp'}</span>
          </button>
        </div>

        {/* 3-Column Build Telemetry Strip */}
        <div className="px-5 py-3.5 grid grid-cols-1 sm:grid-cols-3 gap-5 bg-white/[0.01]">
          <div className="min-w-0">
            <div className="text-[10px] font-mono uppercase tracking-wider text-zinc-500">Installed Build</div>
            <div className="text-xs font-mono text-zinc-200 mt-1 tabular-nums">
              {!daemonRunning
                ? 'Daemon offline'
                : status === null
                  ? 'Checking...'
                  : !status.installed
                    ? 'Not installed'
                    : status.current_build !== null
                      ? `b${status.current_build}`
                      : 'Unknown build'}
            </div>
          </div>

          <div className="min-w-0">
            <div className="text-[10px] font-mono uppercase tracking-wider text-zinc-500">Upstream Latest</div>
            <div className="text-xs font-mono text-zinc-200 mt-1 tabular-nums">
              {status?.latest_tag ? (
                <span>
                  {status.latest_tag}
                  {sizeLabel ? <span className="text-zinc-500"> ({sizeLabel})</span> : null}
                </span>
              ) : status?.rate_limited ? (
                <span className="text-amber-300">Rate limited</span>
              ) : (
                '—'
              )}
            </div>
          </div>

          <div className="min-w-0">
            <div className="text-[10px] font-mono uppercase tracking-wider text-zinc-500">Backend Target</div>
            <div className="text-xs font-mono text-zinc-200 mt-1 truncate" title={status?.asset_name || undefined}>
              {status?.platform_backend || 'auto'}
            </div>
          </div>
        </div>

        {status?.binary_path && (
          <div className="px-5 py-2.5 text-[11px] font-mono text-zinc-500 truncate" title={status.binary_path}>
            {status.binary_path}
          </div>
        )}

        {status?.error && (
          <div className="px-5 py-3 text-xs text-amber-200/90 bg-amber-500/10">
            {status.error}
          </div>
        )}

        {lastMessage && (
          <div className="px-5 py-3 text-xs text-zinc-300 bg-white/[0.015]">
            {lastMessage}
          </div>
        )}

        {canInstall && (
          <div className="px-5 py-3.5 flex flex-col gap-2.5 bg-white/[0.01]">
            {status?.active_model_will_unload && (
              <div className="text-xs text-amber-200/90 bg-amber-500/10 border border-amber-500/15 rounded-md px-3 py-2">
                A local model is currently active in llama-server. Updating will cleanly unload it first.
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={updating || !daemonRunning}
                onClick={() => {
                  setUpdating(true);
                  vscodeApi?.postMessage({
                    command: 'installLlamaUpdate',
                    expectedTag: status?.latest_tag,
                    downloadUrl: status?.download_url,
                  });
                }}
                className="px-3.5 py-1.5 rounded-md text-xs font-semibold text-zinc-950 bg-zinc-100 hover:bg-white disabled:opacity-50 transition-colors cursor-pointer"
              >
                {updating
                  ? 'Updating llama.cpp...'
                  : `${status?.installed ? 'Update to' : 'Install'} ${status?.latest_tag || 'Latest'}`}
              </button>

              {status?.release_url && (
                <button
                  type="button"
                  onClick={() => vscodeApi?.postMessage({ command: 'openExternalUrl', url: status.release_url })}
                  className="px-3 py-1.5 rounded-md text-xs font-medium text-zinc-300 hover:text-white bg-white/[0.05] hover:bg-white/[0.09] transition-colors cursor-pointer"
                >
                  Release Notes
                </button>
              )}

              {isSkipped && (
                <button
                  type="button"
                  onClick={() => vscodeApi?.postMessage({ command: 'clearSkippedLlamaBuild' })}
                  className="px-2 py-1.5 text-xs text-zinc-400 hover:text-zinc-200 transition-colors cursor-pointer"
                >
                  Re-enable Toast for {status?.latest_tag}
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

export default LlamaEngineUpdaterCard;
