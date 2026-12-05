import { useEffect, useState } from 'react';
import {
  formatBackendLabel,
  formatSourceTypeLabel,
  getCapabilityBadges,
  isRuntimeInstallInProgress,
  type InstallRuntimeCommandPayload,
  type RuntimeCatalogEntry,
} from './runtimeTypes';

export interface RuntimeCatalogItemProps {
  entry: RuntimeCatalogEntry;
  isDefault: boolean;
  isActive: boolean;
  isBusy: boolean;
  anyInstallInProgress?: boolean;
  daemonRunning: boolean;
  recommendedBackend?: string;
  onInstall: (payload: InstallRuntimeCommandPayload) => void;
  onSelectDefault: (runtimeId: string, backend?: string) => void;
  onRemove: (runtimeId: string, backend?: string) => void;
}

export function RuntimeCatalogItem({
  entry,
  isDefault,
  isActive,
  isBusy,
  anyInstallInProgress = false,
  daemonRunning,
  recommendedBackend,
  onInstall,
  onSelectDefault,
  onRemove,
}: RuntimeCatalogItemProps) {
  const initialBackend =
    entry.selected_backend ||
    (recommendedBackend && entry.backends.includes(recommendedBackend)
      ? recommendedBackend
      : entry.backends[0] || '');

  const [selectedBackend, setSelectedBackend] = useState<string>(initialBackend);
  const [endpointInput, setEndpointInput] = useState<string>(
    entry.endpoint_url || (entry.source_type === 'external_url' ? entry.repo_or_url : '') || '',
  );
  const [dismissedErrorText, setDismissedErrorText] = useState<string | null>(null);

  useEffect(() => {
    if (entry.selected_backend) {
      setSelectedBackend(entry.selected_backend);
    } else if (selectedBackend && !entry.backends.includes(selectedBackend)) {
      setSelectedBackend(entry.backends[0] || '');
    }
  }, [entry.selected_backend, entry.backends, selectedBackend]);

  useEffect(() => {
    if (entry.endpoint_url) {
      setEndpointInput(entry.endpoint_url);
    }
  }, [entry.endpoint_url]);

  const installedBackends = entry.installed_backends || [];
  const isSelectedBackendInstalled =
    entry.source_type === 'external_url'
      ? entry.installed || Boolean(entry.endpoint_url)
      : selectedBackend
        ? installedBackends.includes(selectedBackend) ||
          (entry.installed && installedBackends.length === 0)
        : entry.installed;

  const installState = entry.install_state;
  const installPercent =
    typeof installState?.percent === 'number'
      ? Math.max(0, Math.min(100, Math.round(installState.percent)))
      : null;
  const isInProgress = isBusy || isRuntimeInstallInProgress(installState?.status);
  const actionsDisabled = !daemonRunning || isInProgress || anyInstallInProgress;
  const visibleCardError =
    !isInProgress &&
    installState?.error &&
    installState.error !== dismissedErrorText
      ? installState.error
      : null;

  const capabilityBadges = getCapabilityBadges(entry.capabilities);
  const isExternal = entry.source_type === 'external_url';

  return (
    <div
      className={`bg-[#18181b] border rounded-xl p-4 space-y-3 transition-colors ${
        isActive || isDefault ? 'border-white/15' : 'border-white/5'
      }`}
    >
      {/* Top Row: Name + Badges + Actions */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex items-center gap-2 flex-wrap">
            <h4 className="text-xs font-semibold text-zinc-100">{entry.name}</h4>
            <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-zinc-900 text-zinc-400 border border-white/5">
              {formatSourceTypeLabel(entry.source_type)}
            </span>
            {entry.recommended_for_hardware && (
              <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-zinc-800 text-zinc-200 border border-white/10">
                Recommended
              </span>
            )}
            {isDefault && (
              <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-white/10 text-zinc-100 border border-white/15">
                Default
              </span>
            )}
            {isActive && (
              <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                Active
              </span>
            )}
            {entry.installed && !isActive && (
              <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-zinc-800 text-zinc-300 border border-white/10">
                Installed
              </span>
            )}
          </div>

          <p className="text-[11px] text-zinc-400 leading-relaxed">{entry.description}</p>

          <div className="flex items-center gap-2 flex-wrap text-[11px] font-mono text-zinc-500 pt-0.5">
            {entry.repo_or_url && (
              <span className="truncate max-w-md" title={entry.repo_or_url}>
                {entry.repo_or_url}
              </span>
            )}
            {entry.active_version && (
              <span className="text-zinc-300 bg-zinc-900/80 px-1.5 py-0.5 rounded border border-white/5">
                {entry.active_version}
              </span>
            )}
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          {!isExternal && (
            <button
              type="button"
              disabled={actionsDisabled}
              onClick={() => {
                setDismissedErrorText(null);
                onInstall({
                  runtimeId: entry.id,
                  ...(selectedBackend ? { backend: selectedBackend } : {}),
                });
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 ${
                isSelectedBackendInstalled
                  ? 'bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-white/10'
                  : 'bg-white hover:bg-zinc-200 text-zinc-950 shadow-sm'
              }`}
            >
              {isInProgress
                ? 'Installing...'
                : isSelectedBackendInstalled
                  ? 'Update'
                  : selectedBackend
                    ? `Install (${formatBackendLabel(selectedBackend)})`
                    : 'Install'}
            </button>
          )}

          {(entry.installed || isExternal) && !isDefault && (
            <button
              type="button"
              disabled={actionsDisabled}
              onClick={() =>
                onSelectDefault(entry.id, selectedBackend || undefined)
              }
              className="px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-200 bg-zinc-800/80 hover:bg-zinc-700 border border-white/10 transition-colors cursor-pointer disabled:opacity-50"
            >
              Set Default
            </button>
          )}

          {isSelectedBackendInstalled && (
            <button
              type="button"
              disabled={actionsDisabled}
              onClick={() => onRemove(entry.id, selectedBackend || undefined)}
              className="px-2.5 py-1.5 rounded-lg text-xs font-medium text-rose-400 bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/20 transition-colors cursor-pointer disabled:opacity-50"
              title={
                selectedBackend
                  ? `Remove ${entry.name} (${selectedBackend})`
                  : `Remove ${entry.name}`
              }
            >
              Remove
            </button>
          )}
        </div>
      </div>

      {/* Backend Selector (for multi-backend runtimes) */}
      {entry.backends.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          <span className="text-[10px] font-mono uppercase tracking-wider text-zinc-500 mr-1">
            Backend:
          </span>
          {entry.backends.length <= 7 ? (
            entry.backends.map((backend) => {
              const selected = selectedBackend === backend;
              const isBackendInstalled = installedBackends.includes(backend);
              return (
                <button
                  key={backend}
                  type="button"
                  onClick={() => setSelectedBackend(backend)}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-mono flex items-center gap-1.5 transition-colors cursor-pointer border ${
                    selected
                      ? 'bg-white text-zinc-950 border-white font-semibold'
                      : 'bg-[#141416] text-zinc-300 hover:text-white border-white/10'
                  }`}
                >
                  {isBackendInstalled && (
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        selected ? 'bg-emerald-600' : 'bg-emerald-400'
                      }`}
                      title="Installed"
                    />
                  )}
                  <span>{formatBackendLabel(backend)}</span>
                </button>
              );
            })
          ) : (
            <select
              value={selectedBackend}
              onChange={(e) => setSelectedBackend(e.target.value)}
              className="bg-[#141416] border border-white/10 rounded-lg px-2.5 py-1 text-xs font-mono text-zinc-100 focus:outline-none focus:border-zinc-500 cursor-pointer"
            >
              {entry.backends.map((b) => (
                <option key={b} value={b}>
                  {formatBackendLabel(b)}
                  {installedBackends.includes(b) ? ' (Installed)' : ''}
                </option>
              ))}
            </select>
          )}
        </div>
      )}

      {/* External Endpoint Configuration Row */}
      {isExternal && (
        <div className="flex flex-col sm:flex-row gap-2 pt-1">
          <input
            type="url"
            value={endpointInput}
            onChange={(e) => setEndpointInput(e.target.value)}
            placeholder="http://127.0.0.1:11434/v1"
            className="flex-1 bg-[#121214] border border-white/10 rounded-lg px-3 py-1.5 text-xs font-mono text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-zinc-500"
          />
          <button
            type="button"
            disabled={actionsDisabled || !endpointInput.trim()}
            onClick={() =>
              onInstall({
                runtimeId: entry.id,
                endpointUrl: endpointInput.trim(),
              })
            }
            className="px-3 py-1.5 rounded-lg text-xs font-semibold text-zinc-950 bg-white hover:bg-zinc-200 disabled:opacity-50 transition-colors cursor-pointer shrink-0"
          >
            {isInProgress ? 'Connecting...' : 'Save Endpoint'}
          </button>
        </div>
      )}

      {/* Binary / Endpoint Path + Formats + Capabilities */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-white/5 text-[10px]">
        <div className="flex flex-wrap items-center gap-1.5">
          {entry.supported_formats.map((fmt) => (
            <span
              key={fmt}
              className="px-1.5 py-0.5 rounded bg-zinc-900 text-zinc-300 font-mono border border-white/5 uppercase"
            >
              {fmt}
            </span>
          ))}
          {capabilityBadges.map((cap) => (
            <span
              key={cap}
              className="px-1.5 py-0.5 rounded bg-[#141416] text-zinc-400 border border-white/5"
            >
              {cap}
            </span>
          ))}
        </div>

        {(entry.binary_path || entry.endpoint_url) && (
          <span
            className="font-mono text-zinc-500 truncate max-w-xs"
            title={entry.binary_path || entry.endpoint_url || undefined}
          >
            {entry.binary_path || entry.endpoint_url}
          </span>
        )}
      </div>

      {/* Live Install Progress */}
      {isInProgress && (
        <div className="space-y-1.5 pt-1">
          <div className="flex items-center justify-between text-[11px] font-mono text-zinc-300">
            <span className="truncate">{installState?.message || 'Preparing runtime...'}</span>
            {installPercent !== null && <span>{installPercent}%</span>}
          </div>
          <div className="w-full h-1.5 bg-zinc-900 rounded-full overflow-hidden">
            <div
              className="h-full bg-white transition-all duration-200 rounded-full"
              style={{ width: `${installPercent ?? 25}%` }}
            />
          </div>
        </div>
      )}

      {visibleCardError && (
        <div className="text-xs text-rose-300 bg-rose-500/10 border border-rose-500/20 rounded-lg px-3 py-2 flex items-start justify-between gap-2">
          <span className="break-words min-w-0">{visibleCardError}</span>
          <button
            type="button"
            onClick={() => setDismissedErrorText(visibleCardError)}
            className="text-rose-300/70 hover:text-rose-200 text-xs leading-none px-1 cursor-pointer shrink-0"
            title="Dismiss error"
            aria-label="Dismiss error"
          >
            ×
          </button>
        </div>
      )}
    </div>
  );
}
