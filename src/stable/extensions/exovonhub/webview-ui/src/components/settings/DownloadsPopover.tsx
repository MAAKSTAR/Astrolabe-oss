import type { RefObject } from 'react';

export interface ActiveDownloadEntry {
  model_name: string;
  downloaded_bytes: number;
  total_bytes: number;
  percent: number;
  status: string;
  url?: string;
}

export interface CompletedDownloadEntry {
  id: string;
  displayName: string;
  sizeDisplay: string;
  sizeBytes: number;
  isRuntime: boolean;
  isLoaded: boolean;
  filename: string;
  fullPath?: string;
}

export interface DownloadsPopoverProps {
  trayRef: RefObject<HTMLDivElement | null>;
  activeTab: string;
  downloadsFilterQuery: string;
  setDownloadsFilterQuery: (q: string) => void;
  filteredActiveDownloads: ActiveDownloadEntry[];
  filteredCompletedDownloads: CompletedDownloadEntry[];
  totalActiveCount: number;
  totalCompletedCount: number;
  getSpeedAndEta: (dl: ActiveDownloadEntry) => { speed: string; eta: string };
  resolveFallbackUrl: (filename: string, explicitUrl?: string) => string | undefined;
  onPauseDownload: (filename: string) => void;
  onRetryDownload: (filename: string, url?: string) => void;
  onRequestDelete: (dl: ActiveDownloadEntry) => void;
  onClearCompleted: () => void;
  onQuickLoadModel: (id: string) => void;
  onUnloadModel: () => void;
  onOpenFolder: (path: string) => void;
  localModelsDir: string;
  onOpenDiscover: () => void;
  onClose: () => void;
}

function formatDownloadTitle(filename: string): { title: string; shardLabel?: string } {
  const leaf = filename.split('/').pop() || filename;
  const splitMatch = leaf.match(/^(.*)-(\d{5})-of-(\d{5})\.gguf$/i);
  if (splitMatch) {
    const partNum = parseInt(splitMatch[2], 10);
    const totalNum = parseInt(splitMatch[3], 10);
    return {
      title: splitMatch[1],
      shardLabel: `Shard ${partNum} of ${totalNum}`,
    };
  }
  return { title: leaf.replace(/\.gguf$/i, '') };
}

export function DownloadsPopover({
  trayRef,
  activeTab,
  downloadsFilterQuery,
  setDownloadsFilterQuery,
  filteredActiveDownloads,
  filteredCompletedDownloads,
  totalActiveCount,
  totalCompletedCount,
  getSpeedAndEta,
  resolveFallbackUrl,
  onPauseDownload,
  onRetryDownload,
  onRequestDelete,
  onClearCompleted,
  onQuickLoadModel,
  onUnloadModel,
  onOpenFolder,
  localModelsDir,
  onOpenDiscover,
  onClose,
}: DownloadsPopoverProps) {
  const showFilter = totalActiveCount + totalCompletedCount > 4 || Boolean(downloadsFilterQuery);

  return (
    <div
      ref={trayRef}
      className={`absolute ${
        activeTab === 'Models' ? 'left-3 top-3' : 'right-6 top-16'
      } w-[420px] max-w-[calc(100vw-2rem)] max-h-[520px] bg-[#141416] border border-white/10 rounded-xl shadow-2xl z-50 flex flex-col overflow-hidden text-zinc-100 animate-in fade-in zoom-in-95 duration-150`}
    >
      {/* Header */}
      <div className="px-4 py-3 border-b border-white/10 flex items-center justify-between shrink-0 bg-white/[0.02]">
        <h3 className="text-xs font-semibold text-zinc-100 tracking-wide">Downloads</h3>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onOpenDiscover}
            className="p-1 text-zinc-400 hover:text-white rounded hover:bg-white/10 transition-colors cursor-pointer"
            title="Discover Models on Hub"
          >
            <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
            </svg>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-zinc-400 hover:text-white rounded hover:bg-white/10 transition-colors cursor-pointer"
            title="Close"
          >
            <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      </div>

      {/* Filter Box (only when > 4 items) */}
      {showFilter && (
        <div className="p-3 border-b border-white/5">
          <div className="relative">
            <input
              type="text"
              value={downloadsFilterQuery}
              onChange={(e) => setDownloadsFilterQuery(e.target.value)}
              placeholder="Filter downloads..."
              className="w-full bg-zinc-900/90 border border-white/10 rounded-lg pl-3 pr-7 py-1.5 text-xs text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-white/25 transition-all"
            />
            {downloadsFilterQuery && (
              <button
                type="button"
                onClick={() => setDownloadsFilterQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-300 text-xs cursor-pointer"
              >
                ×
              </button>
            )}
          </div>
        </div>
      )}

      {/* List */}
      <div className="flex-1 overflow-y-auto p-3 space-y-4">
        {filteredActiveDownloads.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[11px] font-semibold text-zinc-400 uppercase tracking-wide">
              <span>Active</span>
              <span className="text-[10px] font-mono text-zinc-300 tabular-nums">{filteredActiveDownloads.length}</span>
            </div>
            <div className="space-y-2">
              {filteredActiveDownloads.map((dl, i) => {
                const { speed, eta } = getSpeedAndEta(dl);
                const isDownloading = dl.status === 'downloading' || dl.status === 'starting';
                const isPaused = dl.status === 'paused';
                const isError = dl.status.includes('error');
                const isFinished = dl.status === 'finished';
                const downloadedGb = ((dl.downloaded_bytes || 0) / (1024 * 1024 * 1024)).toFixed(2);
                const totalGb = ((dl.total_bytes || 0) / (1024 * 1024 * 1024)).toFixed(2);
                const fallbackUrl = resolveFallbackUrl(dl.model_name, dl.url);
                const { title, shardLabel } = formatDownloadTitle(dl.model_name);
                const rightStatus = speed || (isPaused ? 'Paused' : isError ? 'Interrupted' : isFinished ? 'Completed' : 'Connecting...');

                return (
                  <div key={`${dl.model_name}-${i}`} className="bg-zinc-900/70 border border-white/10 p-3 rounded-xl space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-xs font-medium text-zinc-100 truncate" title={dl.model_name}>
                          {title}
                        </span>
                        {shardLabel && (
                          <span className="px-1.5 py-0.5 rounded bg-zinc-800 border border-white/10 text-[10px] font-mono text-zinc-300 shrink-0">
                            {shardLabel}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        {isDownloading && (
                          <button
                            type="button"
                            onClick={() => onPauseDownload(dl.model_name)}
                            className="p-1 text-zinc-400 hover:text-white rounded hover:bg-white/10 transition-colors cursor-pointer"
                            title="Pause download"
                          >
                            <svg className="w-3 h-3" viewBox="0 0 24 24" fill="currentColor">
                              <rect x="6" y="4" width="4" height="16" rx="1" />
                              <rect x="14" y="4" width="4" height="16" rx="1" />
                            </svg>
                          </button>
                        )}
                        {(isPaused || isError) && (
                          <button
                            type="button"
                            onClick={() => onRetryDownload(dl.model_name, fallbackUrl)}
                            className={`p-1 rounded hover:bg-white/10 transition-colors cursor-pointer ${isError ? 'text-amber-400 hover:text-amber-300' : 'text-zinc-200 hover:text-white'}`}
                            title={isError ? 'Retry download' : 'Resume download'}
                          >
                            {isError ? (
                              <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                                <path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67" />
                              </svg>
                            ) : (
                              <svg className="w-3 h-3" viewBox="0 0 24 24" fill="currentColor">
                                <polygon points="5 3 19 12 5 21 5 3" />
                              </svg>
                            )}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onRequestDelete(dl)}
                          className="p-1 text-zinc-400 hover:text-rose-400 rounded hover:bg-rose-500/10 transition-colors cursor-pointer"
                          title="Cancel and delete"
                        >
                          <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                          </svg>
                        </button>
                      </div>
                    </div>

                    <div className="w-full bg-zinc-800 rounded-full h-1.5 overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${
                          isFinished ? 'bg-emerald-500' : isError ? 'bg-rose-500' : isPaused ? 'bg-amber-400' : 'bg-sky-500'
                        }`}
                        style={{ width: `${Math.min(100, Math.max(0, dl.percent))}%` }}
                      />
                    </div>

                    <div className="flex justify-between items-center text-[10px] font-mono text-zinc-400 tabular-nums gap-2">
                      <span>{dl.percent.toFixed(1)}% · {downloadedGb} / {totalGb} GB</span>
                      <span className="truncate">{rightStatus}{eta ? ` · ETA ${eta}` : ''}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Completed Section */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-[11px] font-semibold text-zinc-400 uppercase tracking-wide">
            <span>Completed</span>
            {filteredCompletedDownloads.length > 0 && (
              <button
                type="button"
                onClick={onClearCompleted}
                className="text-[11px] text-zinc-400 hover:text-white transition-colors cursor-pointer capitalize font-normal"
              >
                Clear
              </button>
            )}
          </div>

          {filteredCompletedDownloads.length === 0 && filteredActiveDownloads.length === 0 ? (
            <div className="py-8 text-center text-xs text-zinc-500">
              {downloadsFilterQuery ? 'No matching downloads.' : 'No downloads yet.'}
            </div>
          ) : (
            <div className="space-y-1">
              {filteredCompletedDownloads.map((item) => (
                <div
                  key={item.id}
                  className="group flex items-center justify-between gap-2.5 py-2 px-2 hover:bg-white/[0.04] rounded-xl transition-all"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium text-zinc-100 truncate" title={item.displayName}>
                      {item.displayName}
                    </div>
                    <div className="text-[10px] text-zinc-400 flex items-center gap-1.5 mt-0.5 font-mono tabular-nums">
                      <span>{item.sizeDisplay}</span>
                      {item.isLoaded && (
                        <>
                          <span>·</span>
                          <span className="text-emerald-400 font-semibold">Loaded</span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    {!item.isRuntime && (
                      <button
                        type="button"
                        onClick={() => (item.isLoaded ? onUnloadModel() : onQuickLoadModel(item.id))}
                        className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                          item.isLoaded
                            ? 'text-emerald-400 hover:text-emerald-300 hover:bg-emerald-500/15'
                            : 'text-zinc-400 hover:text-white hover:bg-white/10'
                        }`}
                        title={item.isLoaded ? 'Unload model' : 'Load into Engine'}
                      >
                        {item.isLoaded ? (
                          <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor">
                            <rect x="6" y="6" width="12" height="12" rx="1.5" />
                          </svg>
                        ) : (
                          <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor">
                            <polygon points="6 4 20 12 6 20 6 4" />
                          </svg>
                        )}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => onOpenFolder(item.fullPath || localModelsDir)}
                      className="p-1.5 text-zinc-400 hover:text-white rounded-lg hover:bg-white/10 transition-colors cursor-pointer"
                      title="Show in file manager"
                    >
                      <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" />
                      </svg>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        onRequestDelete({
                          model_name: item.displayName,
                          downloaded_bytes: item.sizeBytes || 0,
                          total_bytes: item.sizeBytes || 0,
                          percent: 100,
                          status: 'finished',
                          ...(item.filename ? { filename: item.filename } : {}),
                        } as ActiveDownloadEntry)
                      }
                      className="p-1.5 text-zinc-400 hover:text-rose-400 rounded-lg hover:bg-white/10 transition-colors cursor-pointer"
                      title="Delete from disk"
                    >
                      <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor">
                        <circle cx="12" cy="12" r="1.5" />
                        <circle cx="12" cy="5" r="1.5" />
                        <circle cx="12" cy="19" r="1.5" />
                      </svg>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Footer */}
      <div className="border-t border-white/10 px-4 py-2.5 bg-white/[0.02] flex items-center justify-end">
        <button
          type="button"
          onClick={() => onOpenFolder(localModelsDir)}
          className="text-xs text-zinc-400 hover:text-zinc-200 flex items-center gap-1.5 transition-colors cursor-pointer font-medium"
        >
          <span>Open downloads directory</span>
          <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M7 17L17 7M17 7H8M17 7v9" />
          </svg>
        </button>
      </div>
    </div>
  );
}
