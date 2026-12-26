import { useState } from 'react';
import { LlamaEngineUpdaterCard } from './LlamaEngineUpdaterCard';
import { RuntimeManagerCard } from './RuntimeManagerCard';

export interface SystemEngineViewProps {
  daemonRunning: boolean;
  daemonHealth: any;
  localModelsDir: string;
  vscodeApi: any;
  huggingFaceToken: string;
  setHuggingFaceToken: (token: string) => void;
  isHfTokenSaved: boolean;
  setIsHfTokenSaved: (saved: boolean) => void;
  useHfMirror: boolean;
  setUseHfMirror: (mirror: boolean) => void;
  systemUpdateInfo: any;
  systemUpdateProgress?: any;
  isCheckingUpdates: boolean;
  setIsCheckingUpdates: (checking: boolean) => void;
}

export function SystemEngineView({
  daemonRunning,
  daemonHealth,
  localModelsDir,
  vscodeApi,
  huggingFaceToken,
  setHuggingFaceToken,
  isHfTokenSaved,
  setIsHfTokenSaved,
  useHfMirror,
  setUseHfMirror,
  systemUpdateInfo,
  systemUpdateProgress,
  isCheckingUpdates,
  setIsCheckingUpdates,
}: SystemEngineViewProps) {
  const [showHfToken, setShowHfToken] = useState(false);
  const isInstallingUpdate = Boolean(systemUpdateProgress?.active);

  const memoryGb = daemonHealth?.hardware?.memory_gb || 0;
  const usedMemoryGb = daemonHealth?.hardware?.used_memory_gb || 0;
  const memoryPercent = memoryGb > 0 ? Math.min(100, Math.round((usedMemoryGb / memoryGb) * 100)) : 0;
  const appVersion = systemUpdateInfo?.currentVersion || 'v2.1.0';
  const daemonVersion = daemonHealth?.version ? `v${String(daemonHealth.version).replace(/^v/i, '')}` : 'v2.1.0';
  const hasToken = Boolean(huggingFaceToken && huggingFaceToken.trim().length > 0);

  return (
    <div className="w-full max-w-5xl space-y-6 pb-10 animate-in fade-in duration-200">
      {/* Group 1: Engine & Hardware */}
      <section>
        <h3 className="text-xs font-medium text-zinc-400 px-1 mb-2">
          Engine &amp; Hardware
        </h3>
        <div className="rounded-xl border border-white/[0.08] bg-white/[0.025] divide-y divide-white/[0.06] overflow-hidden">
          {/* Server Row */}
          <div className="px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3 min-w-0">
              <span
                className={`w-2 h-2 rounded-full shrink-0 mt-1.5 ${
                  daemonRunning ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.45)]' : 'bg-zinc-600'
                }`}
              />
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[13px] font-medium text-zinc-100">Local Inference Server</span>
                  <span className="text-[10.5px] font-mono text-zinc-500 bg-white/[0.04] px-1.5 py-0.5 rounded">
                    127.0.0.1:47990
                  </span>
                  <span className={`text-[11px] font-mono ${daemonRunning ? 'text-emerald-400' : 'text-zinc-500'}`}>
                    {daemonRunning ? 'Active' : 'Stopped'}
                  </span>
                </div>
                <p className="text-xs text-zinc-400 mt-0.5">
                  Routes completions, context windows, and model weights locally.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {!daemonRunning ? (
                <button
                  type="button"
                  onClick={() => vscodeApi?.postMessage({ command: 'startDaemon' })}
                  className="px-3.5 py-1.5 rounded-md text-xs font-semibold text-zinc-950 bg-zinc-100 hover:bg-white transition-colors cursor-pointer"
                >
                  Start Engine
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      vscodeApi?.postMessage({ command: 'stopDaemon' });
                      setTimeout(() => vscodeApi?.postMessage({ command: 'startDaemon' }), 1000);
                    }}
                    className="px-3 py-1.5 rounded-md text-xs font-medium text-zinc-200 bg-white/[0.06] hover:bg-white/[0.11] border border-white/[0.06] transition-colors cursor-pointer"
                  >
                    Restart
                  </button>
                  <button
                    type="button"
                    onClick={() => vscodeApi?.postMessage({ command: 'stopDaemon' })}
                    className="px-3 py-1.5 rounded-md text-xs font-medium text-rose-400 hover:text-rose-300 bg-rose-500/10 hover:bg-rose-500/15 border border-rose-500/15 transition-colors cursor-pointer"
                  >
                    Stop
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Aligned 4-Column Telemetry Strip */}
          <div className="px-5 py-3.5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-[1.35fr_1.35fr_1fr_0.65fr] gap-5 bg-white/[0.01]">
            <div className="min-w-0">
              <p className="text-[10px] text-zinc-500 uppercase tracking-wider font-mono">CPU</p>
              <p className="text-xs text-zinc-200 font-mono truncate mt-1" title={daemonHealth?.hardware?.cpu || 'Standard CPU'}>
                {daemonHealth?.hardware?.cpu || 'Standard CPU'}
              </p>
            </div>

            <div className="min-w-0">
              <p className="text-[10px] text-zinc-500 uppercase tracking-wider font-mono">Accelerator</p>
              <p className="text-xs text-zinc-200 font-mono truncate mt-1" title={daemonHealth?.hardware?.gpu || 'CPU Mode'}>
                {daemonHealth?.hardware?.gpu || 'CPU Mode'}
              </p>
            </div>

            <div className="min-w-0">
              <div className="flex items-center justify-between font-mono text-[10px]">
                <span className="text-zinc-500 uppercase tracking-wider">Memory / VRAM</span>
                {memoryGb > 0 && <span className="text-zinc-400 tabular-nums">{memoryPercent}%</span>}
              </div>
              <p className="text-xs text-zinc-200 font-mono mt-1 tabular-nums">
                {usedMemoryGb > 0 ? `${usedMemoryGb.toFixed(1)} / ` : ''}
                {memoryGb > 0 ? `${memoryGb.toFixed(1)} GB` : 'Managed'}
              </p>
              {memoryGb > 0 && (
                <div className="w-full bg-white/[0.08] rounded-full h-1 mt-1.5 overflow-hidden">
                  <div
                    className="bg-zinc-200 h-full rounded-full transition-all duration-300"
                    style={{ width: `${memoryPercent}%` }}
                  />
                </div>
              )}
            </div>

            <div className="min-w-0">
              <p className="text-[10px] text-zinc-500 uppercase tracking-wider font-mono">Temperature</p>
              <p className="text-xs text-zinc-200 font-mono mt-1 tabular-nums">
                {daemonHealth?.hardware?.max_temp ? `${daemonHealth.hardware.max_temp.toFixed(1)}°C` : 'Optimal'}
              </p>
            </div>
          </div>

          {/* Models Directory Row */}
          <div className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <svg className="w-4 h-4 text-zinc-500 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.6} d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" />
              </svg>
              <div className="min-w-0">
                <span className="text-[10px] font-mono text-zinc-500 uppercase tracking-wider block">Models Directory</span>
                <span className="text-xs font-mono text-zinc-200 truncate block" title={localModelsDir}>
                  {localModelsDir || 'Not configured'}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => vscodeApi?.postMessage({ command: 'browseLocalModelsDirectory' })}
                className="px-2.5 py-1.5 rounded-md text-xs text-zinc-300 hover:text-white bg-white/[0.04] hover:bg-white/[0.09] transition-colors cursor-pointer"
              >
                Change
              </button>
              <button
                type="button"
                onClick={() => vscodeApi?.postMessage({ command: 'openFolder', path: localModelsDir })}
                className="px-2.5 py-1.5 rounded-md text-xs text-zinc-300 hover:text-white bg-white/[0.04] hover:bg-white/[0.09] transition-colors cursor-pointer"
              >
                Open Folder
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Group 2: Universal Inference Runtimes */}
      <RuntimeManagerCard vscodeApi={vscodeApi} daemonRunning={daemonRunning} />

      {/* Group 3: Hugging Face & Network */}
      <section>
        <h3 className="text-xs font-medium text-zinc-400 px-1 mb-2">
          Hugging Face &amp; Network
        </h3>
        <div className="rounded-xl border border-white/[0.08] bg-white/[0.025] divide-y divide-white/[0.06] overflow-hidden">
          <div className="px-5 py-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <label className="text-[13px] font-medium text-zinc-100">Access Token</label>
                <a
                  href="https://huggingface.co/settings/tokens"
                  target="_blank"
                  rel="noreferrer"
                  className="text-[11px] text-zinc-400 hover:text-zinc-200 underline underline-offset-2 transition-colors"
                >
                  Get token
                </a>
              </div>
              <p className="text-xs text-zinc-400 mt-0.5">Optional read token for gated Hugging Face models.</p>
            </div>

            <div className="flex items-center gap-2 w-full md:w-auto md:min-w-[340px]">
              <div className="relative flex-1">
                <input
                  type={showHfToken ? 'text' : 'password'}
                  placeholder="hf_..."
                  value={huggingFaceToken}
                  onChange={(e) => {
                    setHuggingFaceToken(e.target.value);
                    setIsHfTokenSaved(false);
                  }}
                  className="w-full bg-black/25 border border-white/[0.09] rounded-md px-3 py-1.5 pr-12 text-xs font-mono text-zinc-100 placeholder-zinc-500 focus:outline-none focus:border-white/25 transition-colors"
                />
                <button
                  type="button"
                  onClick={() => setShowHfToken(!showHfToken)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-300 text-[11px] cursor-pointer"
                >
                  {showHfToken ? 'Hide' : 'Show'}
                </button>
              </div>
              <button
                type="button"
                onClick={() => {
                  vscodeApi?.postMessage({ command: 'updateHfToken', token: huggingFaceToken.trim() });
                  setIsHfTokenSaved(true);
                }}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer shrink-0 ${
                  isHfTokenSaved && hasToken
                    ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                    : 'bg-zinc-100 hover:bg-white text-zinc-950 font-semibold'
                }`}
              >
                {isHfTokenSaved && hasToken ? 'Saved' : 'Save'}
              </button>
              {hasToken && (
                <button
                  type="button"
                  onClick={() => {
                    setHuggingFaceToken('');
                    vscodeApi?.postMessage({ command: 'updateHfToken', token: '' });
                    setIsHfTokenSaved(false);
                  }}
                  className="px-2.5 py-1.5 rounded-md text-xs text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.06] transition-colors cursor-pointer shrink-0"
                >
                  Clear
                </button>
              )}
            </div>
          </div>

          <div className="px-5 py-4 flex items-center justify-between gap-4">
            <div className="min-w-0">
              <span className="text-[13px] font-medium text-zinc-100">Regional Mirror (hf-mirror.com)</span>
              <p className="text-xs text-zinc-400 mt-0.5">
                Proxies LFS downloads through mirror caches if experiencing slow CDN speeds.
              </p>
            </div>
            <label className="relative inline-flex items-center cursor-pointer shrink-0">
              <input
                type="checkbox"
                aria-label="Enable Regional Mirror"
                checked={useHfMirror}
                onChange={(e) => {
                  const next = e.target.checked;
                  setUseHfMirror(next);
                  vscodeApi?.postMessage({ command: 'toggleHfMirror', useMirror: next });
                }}
                className="sr-only peer"
              />
              <div className="w-9 h-5 bg-white/[0.10] border border-white/[0.08] rounded-full peer peer-checked:bg-sky-500/80 peer-checked:border-sky-400/50 transition-colors after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-zinc-200 after:rounded-full after:h-4 after:w-4 after:transition-transform peer-checked:after:translate-x-4 peer-checked:after:bg-white" />
            </label>
          </div>
        </div>
      </section>

      {/* Group 4: Updates & About */}
      <section>
        <h3 className="text-xs font-medium text-zinc-400 px-1 mb-2">
          App &amp; Updates
        </h3>
        <div className="rounded-xl border border-white/[0.08] bg-white/[0.025] divide-y divide-white/[0.06] overflow-hidden">
          <div className="px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <p className="text-[13px] font-medium text-zinc-100">Astrolabe IDE &amp; Daemon</p>
              <p className="text-xs text-zinc-400 font-mono mt-0.5">
                Astrolabe <span className="text-zinc-200">{appVersion}</span> · exovon-daemon{' '}
                <span className="text-zinc-200">{daemonVersion}</span>
              </p>
            </div>

            <button
              type="button"
              disabled={isCheckingUpdates || isInstallingUpdate}
              onClick={() => {
                setIsCheckingUpdates(true);
                vscodeApi?.postMessage({ command: 'checkSystemUpdates' });
              }}
              className="px-3 py-1.5 rounded-md text-xs text-zinc-200 bg-white/[0.06] hover:bg-white/[0.11] border border-white/[0.06] transition-colors flex items-center gap-2 cursor-pointer disabled:opacity-50 shrink-0"
            >
              {isCheckingUpdates ? (
                <>
                  <span className="animate-spin w-3 h-3 border-2 border-t-white border-zinc-600 rounded-full" />
                  <span>Checking...</span>
                </>
              ) : (
                <>
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                  </svg>
                  <span>Check for Updates</span>
                </>
              )}
            </button>
          </div>

          {(systemUpdateInfo || systemUpdateProgress) && (
            <div
              className={`px-5 py-3 text-xs flex flex-col gap-2.5 ${
                systemUpdateProgress?.stage === 'error'
                  ? 'bg-rose-500/10 text-rose-200'
                  : 'bg-white/[0.015] text-zinc-300'
              }`}
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-2 font-mono">
                  {systemUpdateProgress?.active ? (
                    <span className="animate-spin w-3.5 h-3.5 shrink-0 border-2 border-t-white border-zinc-600 rounded-full" />
                  ) : (
                    <svg className="w-3.5 h-3.5 shrink-0 text-zinc-400" viewBox="0 0 24 24" fill="none" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                    </svg>
                  )}
                  <span>
                    {systemUpdateProgress?.active || systemUpdateProgress?.stage === 'completed' || systemUpdateProgress?.stage === 'error'
                      ? systemUpdateProgress.message
                      : systemUpdateInfo?.message || 'Runtime components are up to date.'}
                  </span>
                </div>
                {systemUpdateProgress?.stage === 'completed' ? (
                  <button
                    type="button"
                    onClick={() => vscodeApi?.postMessage({ command: 'restartAstrolabeApp' })}
                    className="px-3 py-1.5 rounded-md text-xs font-semibold text-zinc-950 bg-emerald-400 hover:bg-emerald-300 transition-colors shrink-0 cursor-pointer"
                  >
                    Restart Astrolabe
                  </button>
                ) : systemUpdateInfo?.hasUpdate && systemUpdateInfo?.downloadUrl ? (
                  <button
                    type="button"
                    disabled={isInstallingUpdate}
                    onClick={() => {
                      vscodeApi?.postMessage({
                        command: 'installSystemUpdate',
                        downloadUrl: systemUpdateInfo.downloadUrl,
                        assetSize: systemUpdateInfo.assetSize,
                        latestVersion: systemUpdateInfo.latestVersion,
                      });
                    }}
                    className="px-3 py-1.5 rounded-md text-xs font-semibold text-zinc-950 bg-zinc-100 hover:bg-white transition-colors shrink-0 cursor-pointer disabled:opacity-50"
                  >
                    {isInstallingUpdate ? 'Updating...' : `Update to ${systemUpdateInfo.latestVersion}`}
                  </button>
                ) : null}
              </div>
              {(systemUpdateProgress?.active || systemUpdateProgress?.stage === 'completed') && (
                <div className="space-y-1">
                  <div className="w-full h-1 rounded-full bg-white/[0.08] overflow-hidden">
                    <div
                      className="h-full bg-sky-400 transition-all duration-150"
                      style={{ width: `${Math.max(2, Math.min(100, Number(systemUpdateProgress.percent || 0)))}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[11px] font-mono text-zinc-400">
                    <span className="capitalize">{systemUpdateProgress.stage}</span>
                    <span>{Math.round(Number(systemUpdateProgress.percent || 0))}%</span>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      {/* Legacy llama.cpp updater */}
      <LlamaEngineUpdaterCard vscodeApi={vscodeApi} daemonRunning={daemonRunning} />
    </div>
  );
}

export default SystemEngineView;
