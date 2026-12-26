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

function compactEndpoint(raw?: string | null): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.host + (u.pathname && u.pathname !== '/' ? u.pathname : '');
  } catch {
    return raw.replace(/^https?:\/\//i, '');
  }
}

function cleanDescription(desc: string, endpointUrl?: string | null): string {
  if (!desc) return '';
  let out = desc;
  if (endpointUrl) {
    out = out.replace(` (${endpointUrl})`, '').replace(endpointUrl, '');
  }
  return out.replace(/\s+\./g, '.').trim();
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
  const [expanded, setExpanded] = useState(false);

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
  const isExternal = entry.source_type === 'external_url';
  const isSelectedBackendInstalled = isExternal
    ? entry.installed || Boolean(entry.endpoint_url)
    : selectedBackend
      ? installedBackends.includes(selectedBackend) ||
        (entry.installed && installedBackends.length === 0)
      : entry.installed;

  const hasKnownUpdate = Boolean(
    isSelectedBackendInstalled &&
      (entry.update_available ||
        (entry.latest_version &&
          entry.active_version &&
          entry.latest_version !== entry.active_version)),
  );

  const installState = entry.install_state;
  const installPercent =
    typeof installState?.percent === 'number'
      ? Math.max(0, Math.min(100, Math.round(installState.percent)))
      : null;
  const isInProgress = isBusy || isRuntimeInstallInProgress(installState?.status);
  const actionsDisabled = !daemonRunning || isInProgress || anyInstallInProgress;
  const visibleCardError =
    !isInProgress && installState?.error && installState.error !== dismissedErrorText
      ? installState.error
      : null;

  const capabilityBadges = getCapabilityBadges(entry.capabilities);
  const endpointLabel = compactEndpoint(entry.endpoint_url || (isExternal ? entry.repo_or_url : null));
  const summaryText = cleanDescription(entry.description, entry.endpoint_url || entry.repo_or_url);
  const isConfigured = isSelectedBackendInstalled || entry.installed;
  const metaLabel = isExternal
    ? endpointLabel
    : [entry.active_version, selectedBackend ? formatBackendLabel(selectedBackend) : null]
        .filter(Boolean)
        .join(' · ');

  return (
    <div className="py-3">
      {/* Compact Primary Row (max 2 lines collapsed) */}
      <div className="flex items-center justify-between gap-4">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          className="min-w-0 flex-1 text-left group cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/30 rounded"
        >
          <div className="flex items-center gap-2 min-w-0 flex-wrap">
            <span
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                isActive
                  ? 'bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.45)]'
                  : isConfigured
                    ? 'bg-zinc-400'
                    : 'bg-zinc-700'
              }`}
            />
            <span className="text-[13px] font-medium text-zinc-100 group-hover:text-white truncate">
              {entry.name}
            </span>
            {metaLabel && (
              <span className="text-[11px] font-mono text-zinc-500 truncate">{metaLabel}</span>
            )}
            {isActive ? (
              <span className="text-[11px] font-mono text-emerald-400">Active</span>
            ) : isDefault ? (
              <span className="text-[11px] font-mono text-zinc-400">Default</span>
            ) : hasKnownUpdate ? (
              <span className="text-[11px] font-mono text-amber-300">
                Update {entry.latest_version || ''}
              </span>
            ) : entry.recommended_for_hardware ? (
              <span className="text-[11px] font-mono text-sky-400/90">Recommended</span>
            ) : null}
          </div>
          {summaryText && (
            <p className="text-xs text-zinc-500 truncate mt-0.5 pl-3.5">{summaryText}</p>
          )}
        </button>

        {/* Quiet Right-Aligned Actions (max 2 controls) */}
        <div className="flex items-center gap-1.5 shrink-0">
          {hasKnownUpdate ? (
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
              className="px-2.5 py-1 rounded-md text-xs font-medium text-zinc-950 bg-emerald-400 hover:bg-emerald-300 disabled:opacity-50 transition-colors cursor-pointer"
            >
              Update
            </button>
          ) : !isConfigured && !isExternal ? (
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
              className="px-2.5 py-1 rounded-md text-xs font-medium text-zinc-950 bg-zinc-100 hover:bg-white disabled:opacity-50 transition-colors cursor-pointer"
            >
              {isInProgress ? 'Installing...' : 'Install'}
            </button>
          ) : !isDefault ? (
            <button
              type="button"
              disabled={actionsDisabled}
              onClick={() => onSelectDefault(entry.id, selectedBackend || undefined)}
              className="px-2.5 py-1 rounded-md text-xs text-zinc-300 hover:text-white hover:bg-white/[0.07] disabled:opacity-50 transition-colors cursor-pointer"
            >
              Set Default
            </button>
          ) : null}

          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            aria-expanded={expanded}
            aria-label={expanded ? `Hide ${entry.name} details` : `Configure ${entry.name}`}
            className="px-2 py-1 rounded-md text-xs text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06] transition-colors cursor-pointer flex items-center gap-1"
          >
            <span>{isExternal ? 'Edit' : 'Details'}</span>
            <svg
              className={`w-3.5 h-3.5 transition-transform duration-150 ${expanded ? 'rotate-180' : ''}`}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <polyline points="6 9 12 15 18 9" />
            </svg>
          </button>
        </div>
      </div>

      {/* Live Install Progress (visible even when collapsed) */}
      {isInProgress && (
        <div className="space-y-1 pt-2.5 pl-3.5 max-w-lg">
          <div className="flex items-center justify-between text-[11px] font-mono text-zinc-300">
            <span className="truncate">{installState?.message || 'Preparing runtime...'}</span>
            {installPercent !== null && <span className="tabular-nums">{installPercent}%</span>}
          </div>
          <div className="w-full h-1 bg-white/[0.08] rounded-full overflow-hidden">
            <div
              className="h-full bg-sky-400 transition-all duration-200 rounded-full"
              style={{ width: `${installPercent ?? 25}%` }}
            />
          </div>
        </div>
      )}

      {/* Error Notice (visible even when collapsed) */}
      {visibleCardError && (
        <div className="mt-2.5 ml-3.5 text-xs text-rose-300 bg-rose-500/10 rounded-md px-3 py-2 flex items-start justify-between gap-2">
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

      {/* Progressive Disclosure Drawer */}
      {expanded && (
        <div className="mt-3 ml-3.5 p-3.5 rounded-lg bg-black/20 border border-white/[0.06] space-y-3">
          {/* Source & Path */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[11px] font-mono">
            <div>
              <span className="text-zinc-500 block">Source</span>
              <span className="text-zinc-300 break-all">
                {formatSourceTypeLabel(entry.source_type)}
                {entry.repo_or_url && !isExternal ? ` · ${entry.repo_or_url}` : ''}
              </span>
            </div>
            {(entry.binary_path || entry.endpoint_url) && (
              <div>
                <span className="text-zinc-500 block">
                  {isExternal ? 'Endpoint' : 'Binary Path'}
                </span>
                <span className="text-zinc-300 truncate block" title={entry.binary_path || entry.endpoint_url || undefined}>
                  {entry.binary_path || entry.endpoint_url}
                </span>
              </div>
            )}
          </div>

          {/* Backend Picker */}
          {!isExternal && entry.backends.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-zinc-500 mr-1">Backend:</span>
              {entry.backends.length <= 7 ? (
                entry.backends.map((backend) => {
                  const selected = selectedBackend === backend;
                  const isBackendInstalled = installedBackends.includes(backend);
                  return (
                    <button
                      key={backend}
                      type="button"
                      onClick={() => setSelectedBackend(backend)}
                      className={`px-2 py-0.5 rounded text-[11px] font-mono flex items-center gap-1.5 transition-colors cursor-pointer ${
                        selected
                          ? 'bg-white/[0.14] text-white font-medium'
                          : 'text-zinc-400 hover:text-zinc-200 bg-white/[0.03] hover:bg-white/[0.07]'
                      }`}
                    >
                      {isBackendInstalled && (
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" title="Installed" />
                      )}
                      <span>{formatBackendLabel(backend)}</span>
                    </button>
                  );
                })
              ) : (
                <select
                  value={selectedBackend}
                  onChange={(e) => setSelectedBackend(e.target.value)}
                  className="bg-white/[0.05] border border-white/[0.08] rounded-md px-2.5 py-1 text-xs font-mono text-zinc-100 focus:outline-none focus:border-zinc-500 cursor-pointer"
                >
                  {entry.backends.map((b) => (
                    <option key={b} value={b} className="bg-[#232327]">
                      {formatBackendLabel(b)}
                      {installedBackends.includes(b) ? ' (Installed)' : ''}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}

          {/* External Endpoint Form */}
          {isExternal && (
            <div className="flex flex-col sm:flex-row gap-2 max-w-xl">
              <input
                type="url"
                value={endpointInput}
                onChange={(e) => setEndpointInput(e.target.value)}
                placeholder="http://127.0.0.1:11434/v1"
                className="flex-1 bg-black/30 border border-white/[0.09] rounded-md px-3 py-1.5 text-xs font-mono text-zinc-100 placeholder-zinc-500 focus:outline-none focus:border-white/25"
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
                className="px-3 py-1.5 rounded-md text-xs font-semibold text-zinc-950 bg-zinc-100 hover:bg-white disabled:opacity-50 transition-colors cursor-pointer shrink-0"
              >
                {isInProgress ? 'Saving...' : 'Save Endpoint'}
              </button>
            </div>
          )}

          {/* Footer: Formats/Caps + Secondary Destructive Actions */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-2 border-t border-white/[0.05]">
            <div className="text-[10.5px] font-mono text-zinc-500 truncate">
              {[...entry.supported_formats.map((f) => f.toUpperCase()), ...capabilityBadges].join(' · ')}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {!isExternal && isSelectedBackendInstalled && (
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
                  className="px-2.5 py-1 rounded-md text-xs text-zinc-300 hover:text-white bg-white/[0.05] hover:bg-white/[0.1] disabled:opacity-50 transition-colors cursor-pointer"
                >
                  Reinstall
                </button>
              )}
              {isSelectedBackendInstalled && (
                <button
                  type="button"
                  disabled={actionsDisabled}
                  onClick={() => onRemove(entry.id, selectedBackend || undefined)}
                  className="px-2.5 py-1 rounded-md text-xs text-rose-400 hover:text-rose-300 hover:bg-rose-500/10 disabled:opacity-50 transition-colors cursor-pointer"
                >
                  Remove
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
