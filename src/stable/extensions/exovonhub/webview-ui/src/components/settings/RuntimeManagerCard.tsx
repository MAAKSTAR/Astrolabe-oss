import { useMemo, useState } from 'react';
import { CustomRuntimeForm } from './CustomRuntimeForm';
import { RuntimeCatalogItem } from './RuntimeCatalogItem';
import { formatBackendLabel, isRuntimeInstallInProgress } from './runtimeTypes';
import { useRuntimesCatalog, type VsCodeApiLike } from './useRuntimesCatalog';

type CatalogFilter = 'all' | 'recommended' | 'installed' | 'external';

export interface RuntimeManagerCardProps {
  vscodeApi?: VsCodeApiLike | null;
  daemonRunning: boolean;
}

export function RuntimeManagerCard({
  vscodeApi,
  daemonRunning,
}: RuntimeManagerCardProps) {
  const {
    data,
    loading,
    installingId,
    error,
    lastMessage,
    refresh,
    installRuntime,
    selectDefaultRuntime,
    removeRuntime,
  } = useRuntimesCatalog(vscodeApi, daemonRunning);

  const [filter, setFilter] = useState<CatalogFilter>('all');
  const [showCustomForm, setShowCustomForm] = useState(false);

  const runtimes = data?.runtimes ?? [];
  const anyInstallInProgress = useMemo(
    () =>
      Boolean(installingId) ||
      runtimes.some((r) => isRuntimeInstallInProgress(r.install_state?.status)),
    [installingId, runtimes],
  );
  const recommendedRuntimes = useMemo(
    () => runtimes.filter((r) => r.recommended_for_hardware),
    [runtimes],
  );

  const filteredRuntimes = useMemo(() => {
    switch (filter) {
      case 'recommended':
        return runtimes.filter((r) => r.recommended_for_hardware);
      case 'installed':
        return runtimes.filter(
          (r) => r.installed || r.id === data?.default_runtime_id || r.id === data?.active_runtime_id,
        );
      case 'external':
        return runtimes.filter(
          (r) => r.source_type === 'external_url' || r.source_type === 'python_uv',
        );
      default:
        return runtimes;
    }
  }, [filter, runtimes, data?.default_runtime_id, data?.active_runtime_id]);

  const hw = data?.detected_hardware;

  return (
    <div className="bg-[#141416] border border-white/5 rounded-2xl p-5 sm:p-6 space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-white/5">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <h3 className="text-sm font-semibold text-zinc-100">
              Universal Inference Runtimes
            </h3>
            {data?.default_runtime_id && (
              <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-zinc-800 text-zinc-200 border border-white/10">
                Default: {data.default_runtime_id}
              </span>
            )}
            {data?.active_runtime_id && (
              <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-emerald-500/15 text-emerald-300 border border-emerald-500/25">
                Active: {data.active_runtime_id}
              </span>
            )}
          </div>
          <p className="text-xs text-zinc-400 mt-0.5">
            Install and manage llama.cpp backends (CUDA, Vulkan, ROCm, SYCL, Metal, CPU), PrismML, ik_llama.cpp, vLLM, SGLang, Ollama, or custom endpoints.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={!daemonRunning}
            onClick={() => setShowCustomForm((prev) => !prev)}
            className="px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-200 bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 border border-white/10 transition-colors cursor-pointer"
          >
            {showCustomForm ? 'Close Custom Form' : '+ Custom Runtime'}
          </button>
          <button
            type="button"
            disabled={!daemonRunning || loading}
            onClick={refresh}
            className="px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-200 bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 border border-white/10 transition-colors cursor-pointer flex items-center gap-1.5"
          >
            <svg
              className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`}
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
            <span>{loading ? 'Refreshing...' : 'Refresh'}</span>
          </button>
        </div>
      </div>

      {/* Detected Hardware & Recommended Runtimes Strip */}
      {hw && (
        <div className="bg-[#18181b] border border-white/5 rounded-xl p-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs">
            <div>
              <span className="text-[10px] font-mono uppercase tracking-wider text-zinc-500 mr-1.5">
                Detected GPU:
              </span>
              <span className="font-mono text-zinc-100 font-medium">{hw.gpu || 'CPU Mode'}</span>
            </div>
            <div>
              <span className="text-[10px] font-mono uppercase tracking-wider text-zinc-500 mr-1.5">
                Recommended Backend:
              </span>
              <span className="font-mono text-zinc-100 font-semibold">
                {formatBackendLabel(hw.backend_recommendation || 'cpu')}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              {hw.has_nvidia && (
                <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-zinc-900 text-zinc-300 border border-white/5">
                  NVIDIA CUDA
                </span>
              )}
              {hw.unified_memory && (
                <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-zinc-900 text-zinc-300 border border-white/5">
                  Unified Memory
                </span>
              )}
            </div>
          </div>

          {recommendedRuntimes.length > 0 && (
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[10px] font-mono uppercase tracking-wider text-zinc-500">
                Suggested:
              </span>
              {recommendedRuntimes.slice(0, 3).map((rec) => (
                <button
                  key={rec.id}
                  type="button"
                  onClick={() => setFilter('recommended')}
                  className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-zinc-800 text-zinc-200 border border-white/10 hover:bg-zinc-700 transition-colors cursor-pointer"
                >
                  {rec.name}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Custom Runtime Form */}
      {showCustomForm && (
        <CustomRuntimeForm
          daemonRunning={daemonRunning}
          onSubmit={installRuntime}
          onCancel={() => setShowCustomForm(false)}
        />
      )}

      {/* Status / Error Banners */}
      {error && (
        <div className="text-xs text-rose-300 bg-rose-500/10 border border-rose-500/25 rounded-xl px-3.5 py-2.5">
          {error}
        </div>
      )}

      {lastMessage && !error && (
        <div className="text-xs text-zinc-300 bg-[#18181b] border border-white/10 rounded-xl px-3.5 py-2.5">
          {lastMessage}
        </div>
      )}

      {/* Filter Pills */}
      <div className="flex items-center gap-1.5 flex-wrap">
        {[
          { id: 'all' as const, label: `All Runtimes (${runtimes.length})` },
          { id: 'recommended' as const, label: `Recommended (${recommendedRuntimes.length})` },
          {
            id: 'installed' as const,
            label: `Installed (${runtimes.filter((r) => r.installed).length})`,
          },
          { id: 'external' as const, label: 'vLLM / SGLang / External' },
        ].map((pill) => (
          <button
            key={pill.id}
            type="button"
            onClick={() => setFilter(pill.id)}
            className={`px-3 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
              filter === pill.id
                ? 'bg-white text-zinc-950 font-semibold'
                : 'bg-[#18181b] text-zinc-400 hover:text-zinc-200 border border-white/5'
            }`}
          >
            {pill.label}
          </button>
        ))}
      </div>

      {/* Catalog List */}
      {!daemonRunning ? (
        <div className="bg-[#18181b] border border-white/5 rounded-xl p-6 text-center text-xs text-zinc-400">
          Start the Local Inference Server above to inspect and install inference runtimes.
        </div>
      ) : loading && runtimes.length === 0 ? (
        <div className="bg-[#18181b] border border-white/5 rounded-xl p-6 text-center text-xs text-zinc-400">
          Loading runtime catalog...
        </div>
      ) : filteredRuntimes.length === 0 ? (
        <div className="bg-[#18181b] border border-white/5 rounded-xl p-6 text-center text-xs text-zinc-400">
          No runtimes match this filter.
        </div>
      ) : (
        <div className="space-y-3">
          {filteredRuntimes.map((entry) => (
            <RuntimeCatalogItem
              key={entry.id}
              entry={entry}
              isDefault={data?.default_runtime_id === entry.id}
              isActive={data?.active_runtime_id === entry.id}
              isBusy={installingId === entry.id}
              anyInstallInProgress={anyInstallInProgress}
              daemonRunning={daemonRunning}
              recommendedBackend={hw?.backend_recommendation}
              onInstall={installRuntime}
              onSelectDefault={selectDefaultRuntime}
              onRemove={removeRuntime}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export default RuntimeManagerCard;
