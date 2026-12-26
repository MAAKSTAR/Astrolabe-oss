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

  // Sort active runtime first, then default, then installed, then recommended, preserving catalog order otherwise.
  const filteredRuntimes = useMemo(() => {
    const base = (() => {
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
    })();
    const rank = (r: (typeof runtimes)[number]) => {
      if (r.id === data?.active_runtime_id) return 0;
      if (r.id === data?.default_runtime_id) return 1;
      if (r.installed) return 2;
      if (r.recommended_for_hardware) return 3;
      return 4;
    };
    return [...base].sort((a, b) => rank(a) - rank(b));
  }, [filter, runtimes, data?.default_runtime_id, data?.active_runtime_id]);

  const hw = data?.detected_hardware;

  return (
    <section>
      <div className="flex items-center justify-between px-1 mb-2">
        <h3 className="text-xs font-medium text-zinc-400">
          Inference Runtimes
        </h3>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={!daemonRunning}
            onClick={() => setShowCustomForm((prev) => !prev)}
            className="px-2.5 py-1 rounded-md text-[11px] text-zinc-300 hover:text-white hover:bg-white/[0.07] disabled:opacity-50 transition-colors cursor-pointer"
          >
            {showCustomForm ? 'Close' : '+ Custom'}
          </button>
          <button
            type="button"
            disabled={!daemonRunning || loading}
            onClick={refresh}
            className="px-2.5 py-1 rounded-md text-[11px] text-zinc-300 hover:text-white hover:bg-white/[0.07] disabled:opacity-50 transition-colors cursor-pointer flex items-center gap-1.5"
          >
            <svg
              className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`}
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

      <div className="rounded-xl border border-white/[0.08] bg-white/[0.025] overflow-hidden">
        {/* Clean single-row filter tabs (GPU info already shown in Engine & Hardware above) */}
        <div className="px-5 pt-2.5 border-b border-white/[0.06] bg-white/[0.01] flex items-center justify-between gap-4">
          <div className="flex items-center gap-5 overflow-x-auto">
            {[
              { id: 'all' as const, label: `All (${runtimes.length})` },
              { id: 'recommended' as const, label: `Recommended (${recommendedRuntimes.length})` },
              {
                id: 'installed' as const,
                label: `Installed (${runtimes.filter((r) => r.installed).length})`,
              },
              { id: 'external' as const, label: 'External / Python' },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`pb-2.5 text-xs font-medium border-b-2 -mb-px whitespace-nowrap transition-colors cursor-pointer ${
                  filter === tab.id
                    ? 'border-zinc-100 text-zinc-100'
                    : 'border-transparent text-zinc-500 hover:text-zinc-300'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
          {hw?.backend_recommendation && (
            <span className="hidden sm:inline text-[11px] font-mono text-zinc-500 pb-2.5 whitespace-nowrap">
              {formatBackendLabel(hw.backend_recommendation)}
            </span>
          )}
        </div>

        {showCustomForm && (
          <div className="px-5 py-4 border-b border-white/[0.06]">
            <CustomRuntimeForm
              daemonRunning={daemonRunning}
              onSubmit={installRuntime}
              onCancel={() => setShowCustomForm(false)}
            />
          </div>
        )}

        {error && (
          <div className="mx-5 my-3 text-xs text-rose-300 bg-rose-500/10 rounded-md px-3 py-2">{error}</div>
        )}

        {lastMessage && !error && (
          <div className="mx-5 my-3 text-xs text-zinc-300 bg-white/[0.04] rounded-md px-3 py-2">{lastMessage}</div>
        )}

        {!daemonRunning ? (
          <p className="px-5 py-6 text-xs text-zinc-500">
            Start the Local Inference Server above to inspect and manage runtimes.
          </p>
        ) : loading && runtimes.length === 0 ? (
          <p className="px-5 py-6 text-xs text-zinc-500">Loading runtime catalog...</p>
        ) : filteredRuntimes.length === 0 ? (
          <p className="px-5 py-6 text-xs text-zinc-500">No runtimes match this filter.</p>
        ) : (
          <div className="divide-y divide-white/[0.06] px-5">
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
    </section>
  );
}

export default RuntimeManagerCard;
