import React from 'react';
import { ToolStepIcon } from './icons/AnimatedToolIcons';
import { resolveToolStepMeta } from '../utils/toolStepMetadata';
import { parseWebSearchResults, type WebSearchResultItem } from '../utils/webSearchResults';
import { stripThoughtWrapperMarkup } from '../utils/timelineBlocks';

export interface TaskProgressMessage {
  id: string;
  text?: string;
  endTime?: number;
  isCancelled?: boolean;
  timeline?: Array<any>;
  planSteps?: Array<any>;
}

export interface TaskProgressCardProps {
  msg: TaskProgressMessage;
  /** Whether to render turn-level terminal tags ("Stopped by user", "Task failed"). Set false for non-final interleaved step blocks. */
  showTerminalStatus?: boolean;
  onSelectLink?: (url: string, event: React.MouseEvent) => void;
  onOpenFile?: (opts: { filePath: string; lineInfo?: string; isEdit?: boolean }) => void;
  onOpenPlan?: (opts: { title?: string; planMarkdown?: string }) => void;
}

function formatToolOutput(text: string): string {
  if (!text) return text;
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object') {
      if (typeof parsed.stdout === 'string' || typeof parsed.stderr === 'string') {
        const out = (parsed.stdout || '').trim();
        const err = (parsed.stderr || '').trim();
        if (out && err) return `${out}\n\n[stderr]:\n${err}`;
        if (out) return out;
        if (err) return `[stderr]:\n${err}`;
        if (parsed.status === 'success' || parsed.exitCode === 0) return 'Command finished with no output.';
      }
      if (parsed.result !== undefined) {
        return typeof parsed.result === 'string' ? parsed.result : JSON.stringify(parsed.result, null, 2);
      }
    }
  } catch { /* fall through */ }
  return text
    .replace(/^File:\s*"[^"]+"\s*\(\d+\s*lines total\)\s*(Showing lines \d+ to \d+:\s*)?/i, '')
    .replace(/^File:\s*'[^']+'\s*\(\d+\s*lines total\)\s*(Showing lines \d+ to \d+:\s*)?/i, '')
    .trimStart();
}

function renderOutputLines(rawText: string) {
  const formatted = formatToolOutput(rawText);
  if (!formatted) return null;
  const lines = formatted.split('\n');
  if (!lines.some((l) => /^\s*\d+\s*\|\s?/.test(l))) {
    return <div className="whitespace-pre font-mono text-[12.5px] leading-relaxed text-zinc-200">{formatted}</div>;
  }
  return (
    <div className="space-y-0.5 font-mono text-[12.5px] leading-relaxed">
      {lines.map((line, idx) => {
        const match = line.match(/^(\s*\d+)\s*\|\s?(.*)$/);
        if (!match) return <div key={idx} className="text-zinc-400 whitespace-pre">{line}</div>;
        return (
          <div key={idx} className="flex hover:bg-white/[0.04] -mx-2 px-2 rounded">
            <span className="text-zinc-500 select-none w-10 text-right pr-2 mr-2 border-r border-white/10 shrink-0">{match[1].trim()}</span>
            <span className="text-zinc-200 whitespace-pre overflow-x-auto">{match[2]}</span>
          </div>
        );
      })}
    </div>
  );
}

function Chevron({ open, groupRotate = false }: { open?: boolean; groupRotate?: boolean }) {
  return (
    <svg
      className={`w-4 h-4 text-zinc-500 shrink-0 transition-transform duration-200 ${
        groupRotate ? '-rotate-90 group-open:rotate-0' : open ? 'rotate-0' : '-rotate-90'
      }`}
      fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}
    >
      <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
    </svg>
  );
}

function WebResultRow({ item, onSelectLink }: { item: WebSearchResultItem; onSelectLink?: (url: string, e: React.MouseEvent) => void }) {
  const [imgFailed, setImgFailed] = React.useState(false);
  return (
    <button
      type="button"
      onClick={(e) => onSelectLink?.(item.url, e)}
      className="hover:bg-white/[0.06] rounded-md px-2 py-1 flex items-center gap-2.5 w-full text-left cursor-pointer transition-colors"
    >
      {imgFailed ? (
        <span className="w-4 h-4 rounded-full bg-white/15 shrink-0" />
      ) : (
        <img
          src={`https://www.google.com/s2/favicons?sz=32&domain=${encodeURIComponent(item.host)}`}
          alt=""
          className="w-4 h-4 rounded-sm shrink-0"
          onError={() => setImgFailed(true)}
        />
      )}
      <span className="text-[13.5px] text-zinc-200 truncate flex-1">{item.title}</span>
      <span className="text-[12.5px] font-mono text-zinc-500 shrink-0">{item.host}</span>
    </button>
  );
}

function SingleThinkDisclosure({ timeline, hasAnswerText }: { timeline: Array<any>; hasAnswerText: boolean }) {
  const isActivelyThinking = !hasAnswerText && timeline.some((e) => e.status === 'running');
  const [open, setOpen] = React.useState(isActivelyThinking);
  React.useEffect(() => { setOpen(isActivelyThinking); }, [isActivelyThinking]);

  const combinedThought = timeline
    .map((e) => stripThoughtWrapperMarkup(String(e.content || '')))
    .filter(Boolean)
    .join('\n\n');
  if (!combinedThought && !isActivelyThinking) return null;

  return (
    <div className="mb-3 w-full">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-2 py-1 text-[13.8px] text-zinc-400 hover:text-zinc-200 transition-colors cursor-pointer select-none"
      >
        <Chevron open={open} />
        <ToolStepIcon iconKind="think" status={isActivelyThinking ? 'running' : 'success'} className="w-4 h-4" />
        <span className="font-medium">{isActivelyThinking ? 'Thinking…' : 'Thinking complete'}</span>
      </button>
      {open && combinedThought && (
        <div className="mt-1.5 border-l border-dashed border-white/15 pl-3.5 ml-[8px] text-[13.5px] text-zinc-400 leading-relaxed whitespace-pre-wrap">
          {combinedThought}
        </div>
      )}
    </div>
  );
}

/**
 * Scrollable ~5-row rolling viewport for turn tool steps. Older steps roll
 * smoothly upward behind a 20% top fade mask while users can scroll freely.
 */
function RollingTimelineViewport({
  itemCount,
  hasActiveStep,
  children,
}: {
  itemCount: number;
  hasActiveStep: boolean;
  children: React.ReactNode;
}) {
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const pinnedRef = React.useRef(true);
  const prevCountRef = React.useRef(itemCount);
  const [fadeTop, setFadeTop] = React.useState(false);
  const [fadeBottom, setFadeBottom] = React.useState(false);
  const [hasOpenDetails, setHasOpenDetails] = React.useState(false);

  const syncScrollEdges = React.useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.clientHeight - el.scrollTop;
    pinnedRef.current = distanceFromBottom < 28;
    setFadeTop(el.scrollTop > 4);
    setFadeBottom(distanceFromBottom > 4);
    setHasOpenDetails(Boolean(el.querySelector('details[open]')));
  }, []);

  React.useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const grew = itemCount > prevCountRef.current;
    if (pinnedRef.current && (grew || hasActiveStep)) {
      if (typeof el.scrollTo === 'function') {
        el.scrollTo({ top: el.scrollHeight, behavior: grew && prevCountRef.current > 0 ? 'smooth' : 'auto' });
      } else {
        el.scrollTop = el.scrollHeight;
      }
    }
    prevCountRef.current = itemCount;
    const raf = requestAnimationFrame(syncScrollEdges);
    return () => cancelAnimationFrame(raf);
  }, [itemCount, hasActiveStep, syncScrollEdges]);

  const maskImage = fadeTop && fadeBottom
    ? 'linear-gradient(to bottom, transparent 0%, rgba(0,0,0,0.35) 7%, black 20%, black 88%, rgba(0,0,0,0.5) 100%)'
    : fadeTop
      ? 'linear-gradient(to bottom, transparent 0%, rgba(0,0,0,0.35) 7%, black 20%, black 100%)'
      : fadeBottom
        ? 'linear-gradient(to bottom, black 0%, black 88%, rgba(0,0,0,0.5) 100%)'
        : undefined;

  React.useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const handleToggle = () => {
      requestAnimationFrame(syncScrollEdges);
    };
    el.addEventListener('toggle', handleToggle, true);
    return () => el.removeEventListener('toggle', handleToggle, true);
  }, [syncScrollEdges]);

  return (
    <div
      ref={scrollRef}
      onScroll={syncScrollEdges}
      style={maskImage ? { maskImage, WebkitMaskImage: maskImage } : undefined}
      className={`${hasOpenDetails ? 'max-h-[380px]' : 'max-h-[214px]'} overflow-y-auto overscroll-contain astrolabe-card-scroll px-3.5 py-2.5 space-y-0.5 transition-[max-height] duration-200`}
    >
      {children}
    </div>
  );
}

export function TaskProgressCard({ msg, showTerminalStatus = true, onSelectLink, onOpenFile, onOpenPlan }: TaskProgressCardProps) {
  const isCancelled = Boolean(msg.isCancelled);
  const timeline = msg.timeline || [];

  if (timeline.length > 0 && timeline.every((e) => e.type === 'think')) {
    return <SingleThinkDisclosure timeline={timeline} hasAnswerText={Boolean(msg.text)} />;
  }

  const hasTimeline = timeline.length > 0;
  const hasFailedPlanStep = Boolean(!isCancelled && msg.planSteps?.some((s) => s.status === 'failed'));
  if (!hasTimeline && !isCancelled && !hasFailedPlanStep) return null;

  const hasActiveStep = timeline.some((e) => (e.status || 'running') === 'running' || e.status === 'pending');

  return (
    <div className="mb-3.5 w-full bg-white/[0.025] backdrop-blur-sm border border-white/[0.08] rounded-xl overflow-hidden">
      {hasTimeline && (
        <RollingTimelineViewport itemCount={timeline.length} hasActiveStep={hasActiveStep}>
          {timeline.map((event, idx) => {
            const status = event.status || 'running';
            const isRunning = status === 'running' || status === 'pending';
            const isStepFailed = status === 'failed' || status === 'error';
            const stepMeta = resolveToolStepMeta(event);
            const { canonicalToolName, actionVerb, targetDisplay, lineInfo, isCommand, commandText } = stepMeta;
            const isSearchWeb = event.type === 'tool' && canonicalToolName === 'searchWeb';
            const isCompactStep = event.type === 'tool' && canonicalToolName === 'compactContext';
            const isPreparing = Boolean(event.type === 'tool' && event.isPreparing);
            const preparingLabel = (() => {
              switch (canonicalToolName) {
                case 'createDoc': return 'Writing document…';
                case 'createFile': return 'Writing file…';
                case 'applyPatch':
                case 'multiReplaceFileContent':
                case 'multiReplaceFiles': return 'Editing file…';
                case 'runCommand': return 'Drafting command…';
                case 'viewFile':
                case 'multiReadFiles': return 'Reading file…';
                case 'browserNavigate':
                case 'openBrowserPreview': return 'Opening browser…';
                case 'browserClick':
                case 'browserType':
                case 'browserMoveCursor':
                case 'browserScroll':
                case 'browserPressKey':
                case 'browserReadPage': return 'Driving browser…';
                case 'browserScreenshot': return 'Capturing screenshot…';
                case 'renderHtml': return 'Rendering HTML…';
                case 'searchWeb': return 'Preparing web search…';
                case 'fetchWebPage': return 'Preparing fetch…';
                default: return 'Preparing…';
              }
            })();
            const bytesLabel = typeof event.bytesStreamed === 'number' && event.bytesStreamed > 0
              ? (event.bytesStreamed >= 1024 ? `${(event.bytesStreamed / 1024).toFixed(1)} KB` : `${event.bytesStreamed} B`)
              : '';
            const webResults = isSearchWeb && event.output ? parseWebSearchResults(event.output) : [];
            const batchFiles = stepMeta.fileItems ?? [];
            const isFileEditorStep =
              event.type === 'tool' &&
              (Boolean(stepMeta.filePath) || batchFiles.length > 0) &&
              (canonicalToolName === 'viewFile' ||
                canonicalToolName === 'multiReadFiles' ||
                canonicalToolName === 'createFile' ||
                canonicalToolName === 'applyPatch' ||
                canonicalToolName === 'multiReplaceFileContent' ||
                canonicalToolName === 'multiReplaceFiles' ||
                canonicalToolName === 'createDoc');
            const isEditStep =
              canonicalToolName === 'createFile' ||
              canonicalToolName === 'applyPatch' ||
              canonicalToolName === 'multiReplaceFileContent' ||
              canonicalToolName === 'multiReplaceFiles' ||
              canonicalToolName === 'createDoc';
            const canOpenFileStep = Boolean(isFileEditorStep && !isPreparing && stepMeta.filePath);
            const isPlanStep = event.type === 'tool' && canonicalToolName === 'submitPlan' && !isPreparing;
            const planPayload = stepMeta.parsedPayload || {};
            const planMarkdownArg = String(
              planPayload.plan ?? planPayload.content ?? planPayload.markdown ?? planPayload.planMarkdown ?? ''
            );
            const planTitleArg = String(planPayload.title || stepMeta.targetDisplay || 'Implementation Plan').trim();
            const canOpenPlanStep = Boolean(isPlanStep && onOpenPlan && !isStepFailed);
            const hasExpandable =
              event.type === 'think' ||
              event.type === 'log' ||
              (event.type === 'tool' && (isFileEditorStep || isPlanStep ? isStepFailed : (isCommand || Boolean(event.output))));

            const isBatchReadInline = Boolean(
              event.type === 'tool' &&
              !isPreparing &&
              !isStepFailed &&
              canonicalToolName === 'multiReadFiles' &&
              batchFiles.length > 1,
            );
            const rowContent = (
              <div className={`flex items-center gap-2.5 py-1 px-1.5 rounded-md hover:bg-white/[0.04] transition-colors flex-1 min-w-0 ${(canOpenFileStep || canOpenPlanStep) && !hasExpandable ? 'group/fileRow' : ''}`}>
                <ToolStepIcon
                  iconKind={stepMeta.iconKind}
                  status={status}
                  className={`w-[18px] h-[18px] shrink-0 ${isRunning ? 'text-zinc-100' : 'text-zinc-400'}`}
                />
                {event.type === 'tool' ? (
                  isPreparing ? (
                    <div className="flex items-center gap-2 flex-1 min-w-0">
                      <span className="text-[13.8px] font-medium text-zinc-100 shrink-0">{preparingLabel}</span>
                      {(event.targetDisplay || targetDisplay) && (
                        <span className="text-[13.8px] font-mono text-zinc-400 truncate">
                          {event.targetDisplay || targetDisplay}
                        </span>
                      )}
                      {bytesLabel && (
                        <span className="text-[12.5px] font-mono text-zinc-500 tabular-nums shrink-0 ml-auto">
                          {bytesLabel}
                        </span>
                      )}
                    </div>
                  ) : isSearchWeb && isRunning ? (
                    <span className="text-[13.8px] font-medium text-zinc-100 truncate">Searching web…</span>
                  ) : isSearchWeb && webResults.length > 0 ? (
                    <span className="text-[13.8px] font-medium text-zinc-300 truncate">
                      Found {webResults.length} {webResults.length === 1 ? 'web page' : 'web pages'}
                    </span>
                  ) : isCompactStep && isRunning ? (
                    <span className="text-[13.8px] font-medium text-zinc-100 truncate">Compacting context…</span>
                  ) : isBatchReadInline ? (
                    <div className="flex items-baseline flex-wrap gap-x-1.5 gap-y-0.5 flex-1 min-w-0 leading-snug">
                      <span className={`text-[13.8px] font-medium shrink-0 ${isRunning ? 'text-zinc-100' : 'text-zinc-300'}`}>
                        Read
                      </span>
                      <span className="text-[13.8px] font-mono text-zinc-400 min-w-0 break-words">
                        {batchFiles.map((bf, bfIdx) => (
                          <React.Fragment key={`${bf.filePath}:${bf.lineInfo || ''}`}>
                            {bfIdx > 0 && <span className="text-zinc-600">, </span>}
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenFile?.({
                                  filePath: bf.filePath,
                                  lineInfo: bf.lineInfo,
                                  isEdit: isEditStep,
                                });
                              }}
                              title={`Open ${bf.filePath}${bf.lineInfo ? ` (${bf.lineInfo})` : ''} in editor`}
                              className="text-zinc-400 hover:text-zinc-100 hover:underline decoration-white/30 underline-offset-2 transition-colors cursor-pointer"
                            >
                              {bf.baseName}
                            </button>
                            {bf.lineInfo && (
                              <span className="text-[12.5px] text-zinc-500 ml-1">{bf.lineInfo}</span>
                            )}
                          </React.Fragment>
                        ))}
                      </span>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 flex-1 min-w-0">
                      <span className={`text-[13.8px] font-medium ${isCompactStep || isCommand ? '' : 'capitalize '}shrink-0 ${isStepFailed ? 'text-rose-300' : isRunning ? 'text-zinc-100' : 'text-zinc-300'}`}>
                        {actionVerb}
                      </span>
                      {targetDisplay && (
                        <span className="text-[13.8px] font-mono text-zinc-400 truncate" title={stepMeta.rawTarget || stepMeta.filePath || targetDisplay}>
                          {targetDisplay}
                        </span>
                      )}
                      {lineInfo && <span className="text-[12.5px] font-mono text-zinc-500 shrink-0">{lineInfo}</span>}
                      {isStepFailed && <span className="text-[12.5px] font-mono text-rose-400 shrink-0">· Failed</span>}
                      {(canOpenFileStep || canOpenPlanStep) && !hasExpandable && (
                        <svg className="w-3.5 h-3.5 text-zinc-500 opacity-0 group-hover/fileRow:opacity-100 transition-opacity ml-auto shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
                        </svg>
                      )}
                    </div>
                  )
                ) : event.type === 'think' ? (
                  <span className={`text-[13.8px] font-medium flex-1 ${isRunning ? 'text-zinc-100' : 'text-zinc-400'}`}>
                    {isRunning ? 'Thinking…' : 'Thinking complete'}
                  </span>
                ) : (
                  <span className={`text-[13.8px] font-medium truncate flex-1 ${isStepFailed ? 'text-rose-300' : 'text-zinc-300'}`}>
                    {event.title || event.content?.substring(0, 40)}
                  </span>
                )}
              </div>
            );

            return (
              <div key={event.id} className="astrolabe-step-roll">
                {idx > 0 && <div className="w-px h-2.5 bg-white/15 ml-[8px] my-0.5" />}
                {!hasExpandable ? (
                  canOpenPlanStep && onOpenPlan ? (
                    <button
                      type="button"
                      onClick={() =>
                        onOpenPlan({
                          title: planTitleArg,
                          planMarkdown: planMarkdownArg,
                        })
                      }
                      title={`Open "${planTitleArg}" in right editor pane`}
                      className="pl-[20px] w-full text-left cursor-pointer block"
                    >
                      {rowContent}
                    </button>
                  ) : isBatchReadInline ? (
                    <div className="pl-[20px]">{rowContent}</div>
                  ) : canOpenFileStep && onOpenFile ? (
                    <div className="pl-[20px]">
                      <button
                        type="button"
                        onClick={() =>
                          onOpenFile({
                            filePath: stepMeta.filePath,
                            lineInfo: lineInfo || undefined,
                            isEdit: isEditStep,
                          })
                        }
                        title={`Open ${stepMeta.filePath}${lineInfo ? ` (${lineInfo})` : ''} in editor`}
                        className="w-full text-left cursor-pointer block"
                      >
                        {rowContent}
                      </button>
                      {batchFiles.length > 1 && (
                        <div className="mt-0.5 ml-7 flex flex-wrap items-baseline gap-x-1 gap-y-0.5 text-[12.5px] font-mono text-zinc-400">
                          {batchFiles.map((bf, bfIdx) => (
                            <React.Fragment key={`${bf.filePath}:${bf.lineInfo || ''}`}>
                              {bfIdx > 0 && <span className="text-zinc-600">,</span>}
                              <button
                                type="button"
                                onClick={() =>
                                  onOpenFile({
                                    filePath: bf.filePath,
                                    lineInfo: bf.lineInfo,
                                    isEdit: isEditStep,
                                  })
                                }
                                title={`Open ${bf.filePath}${bf.lineInfo ? ` (${bf.lineInfo})` : ''} in editor`}
                                className="hover:text-zinc-100 hover:underline decoration-white/30 underline-offset-2 transition-colors cursor-pointer"
                              >
                                {bf.baseName}
                                {bf.lineInfo && <span className="text-zinc-500 ml-1">{bf.lineInfo}</span>}
                              </button>
                            </React.Fragment>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="pl-[20px]">{rowContent}</div>
                  )
                ) : (
                  <details className="group" open={status === 'running'}>
                    <summary className="list-none cursor-pointer select-none flex items-center gap-1">
                      <Chevron groupRotate />
                      {rowContent}
                    </summary>
                    <div className="pb-2 pt-1 pl-7">
                      {event.type === 'think' ? (
                        <div className="border-l border-dashed border-white/15 pl-3.5 text-[13.5px] leading-relaxed text-zinc-400 whitespace-pre-wrap break-words font-mono">
                          {stripThoughtWrapperMarkup(String(event.content || ''))}
                        </div>
                      ) : event.type === 'log' ? (
                        <div
                          className={`border-l pl-3.5 text-[13px] font-mono overflow-x-auto whitespace-pre-wrap ${
                            !isCancelled &&
                            !event.content?.includes('stopped') &&
                            !event.content?.includes('aborted') &&
                            (isStepFailed || event.content?.includes('❌') || event.content?.includes('Failed') || event.content?.includes('SYNTAX ERROR'))
                              ? 'border-rose-500/40 text-rose-200'
                              : 'border-white/10 text-zinc-300'
                          }`}
                        >
                          {event.content}
                        </div>
                      ) : webResults.length > 0 ? (
                        <div className="space-y-0.5">
                          {webResults.map((item) => (
                            <WebResultRow key={item.url} item={item} onSelectLink={onSelectLink} />
                          ))}
                        </div>
                      ) : isCompactStep ? (
                        <div className="border-l border-white/10 pl-3.5 max-h-80 overflow-y-auto scrollbar-thin select-text">
                          <div className={`whitespace-pre-wrap text-[13.5px] leading-relaxed font-sans ${isStepFailed ? 'text-rose-200' : 'text-zinc-200'}`}>
                            {event.output}
                          </div>
                        </div>
                      ) : (
                        <div className="border-l border-white/10 pl-3.5 font-mono space-y-2">
                          {isCommand && commandText && (
                            <div className="flex items-start justify-between gap-2 text-[12.5px] text-zinc-200">
                              <div className="flex items-start gap-1.5 min-w-0 flex-1 select-all">
                                <span className="text-zinc-500 font-bold select-none shrink-0">$</span>
                                <span className="whitespace-pre-wrap break-all">{commandText}</span>
                              </div>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  navigator.clipboard.writeText(commandText);
                                }}
                                className="text-[11.5px] text-zinc-400 hover:text-white px-1.5 py-0.5 rounded hover:bg-white/10 transition-colors shrink-0 cursor-pointer"
                              >
                                Copy
                              </button>
                            </div>
                          )}
                          {event.output && (
                            <div className="max-h-72 overflow-y-auto overflow-x-auto scrollbar-thin select-all">
                              {renderOutputLines(event.output)}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </details>
                )}
              </div>
            );
          })}
        </RollingTimelineViewport>
      )}

      {showTerminalStatus && isCancelled && <div className="px-3.5 pb-2.5 pt-1 text-[12.5px] font-mono text-amber-400">Stopped by user</div>}
      {showTerminalStatus && !isCancelled && !hasTimeline && hasFailedPlanStep && <div className="px-3.5 py-2.5 text-[12.5px] font-mono text-rose-400">Task failed</div>}
    </div>
  );
}
