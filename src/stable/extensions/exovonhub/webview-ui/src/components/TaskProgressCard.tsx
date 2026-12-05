import React from 'react';
import { ToolStepIcon } from './icons/AnimatedToolIcons';
import { resolveToolStepMeta } from '../utils/toolStepMetadata';
import { parseWebSearchResults, type WebSearchResultItem } from '../utils/webSearchResults';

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
  onSelectLink?: (url: string, event: React.MouseEvent) => void;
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
    return <div className="whitespace-pre font-mono text-[11px] leading-relaxed text-zinc-200">{formatted}</div>;
  }
  return (
    <div className="space-y-0.5 font-mono text-[11px] leading-relaxed">
      {lines.map((line, idx) => {
        const match = line.match(/^(\s*\d+)\s*\|\s?(.*)$/);
        if (!match) return <div key={idx} className="text-zinc-400 whitespace-pre">{line}</div>;
        return (
          <div key={idx} className="flex hover:bg-white/[0.04] -mx-2 px-2 rounded">
            <span className="text-zinc-500 select-none w-9 text-right pr-2 mr-2 border-r border-white/10 shrink-0">{match[1].trim()}</span>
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
      className={`w-3.5 h-3.5 text-zinc-500 shrink-0 transition-transform duration-200 ${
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
        <span className="w-3.5 h-3.5 rounded-full bg-white/15 shrink-0" />
      ) : (
        <img
          src={`https://www.google.com/s2/favicons?sz=32&domain=${encodeURIComponent(item.host)}`}
          alt=""
          className="w-3.5 h-3.5 rounded-sm shrink-0"
          onError={() => setImgFailed(true)}
        />
      )}
      <span className="text-xs text-zinc-200 truncate flex-1">{item.title}</span>
      <span className="text-[11px] font-mono text-zinc-500 shrink-0">{item.host}</span>
    </button>
  );
}

function SingleThinkDisclosure({ timeline, hasAnswerText }: { timeline: Array<any>; hasAnswerText: boolean }) {
  const isActivelyThinking = !hasAnswerText && timeline.some((e) => e.status === 'running');
  const [open, setOpen] = React.useState(isActivelyThinking);
  React.useEffect(() => { setOpen(isActivelyThinking); }, [isActivelyThinking]);

  const combinedThought = timeline
    .map((e) => String(e.content || '').replace(/<\/?[a-zA-Z0-9_|-]+[^>]*>/gi, '').trim())
    .filter(Boolean)
    .join('\n\n');
  if (!combinedThought && !isActivelyThinking) return null;

  return (
    <div className="mb-2.5 w-full">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1.5 py-1 text-xs text-zinc-400 hover:text-zinc-200 transition-colors cursor-pointer select-none"
      >
        <Chevron open={open} />
        <ToolStepIcon iconKind="think" status={isActivelyThinking ? 'running' : 'success'} className="w-3.5 h-3.5" />
        <span className="font-medium">{isActivelyThinking ? 'Thinking…' : 'Thinking complete'}</span>
      </button>
      {open && combinedThought && (
        <div className="mt-1.5 border-l border-dashed border-white/15 pl-3 ml-[7px] text-[12px] text-zinc-400 leading-relaxed whitespace-pre-wrap">
          {combinedThought}
        </div>
      )}
    </div>
  );
}

export function TaskProgressCard({ msg, onSelectLink }: TaskProgressCardProps) {
  const isCancelled = Boolean(msg.isCancelled);
  const timeline = msg.timeline || [];

  if (timeline.length > 0 && timeline.every((e) => e.type === 'think')) {
    return <SingleThinkDisclosure timeline={timeline} hasAnswerText={Boolean(msg.text)} />;
  }

  const hasTimeline = timeline.length > 0;
  const hasFailedPlanStep = Boolean(!isCancelled && msg.planSteps?.some((s) => s.status === 'failed'));
  if (!hasTimeline && !isCancelled && !hasFailedPlanStep) return null;

  return (
    <div className="mb-3 w-full bg-white/[0.025] backdrop-blur-sm border border-white/[0.08] rounded-xl px-3.5 py-2.5">
      {hasTimeline && (
        <div className="space-y-0.5">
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
                case 'multiReplaceFileContent': return 'Editing file…';
                case 'runCommand': return 'Drafting command…';
                case 'viewFile': return 'Reading file…';
                case 'searchWeb': return 'Preparing web search…';
                case 'fetchWebPage': return 'Preparing fetch…';
                default: return 'Preparing…';
              }
            })();
            const bytesLabel = typeof event.bytesStreamed === 'number' && event.bytesStreamed > 0
              ? (event.bytesStreamed >= 1024 ? `${(event.bytesStreamed / 1024).toFixed(1)} KB` : `${event.bytesStreamed} B`)
              : '';
            const webResults = isSearchWeb && event.output ? parseWebSearchResults(event.output) : [];
            const hasExpandable =
              event.type === 'think' ||
              event.type === 'log' ||
              (event.type === 'tool' && (isCommand || Boolean(event.output)));

            const rowContent = (
              <div className="flex items-center gap-2 py-0.5 px-1 rounded-md hover:bg-white/[0.03] transition-colors flex-1 min-w-0">
                <ToolStepIcon
                  iconKind={stepMeta.iconKind}
                  status={status}
                  className={`w-4 h-4 shrink-0 ${isRunning ? 'text-zinc-100' : 'text-zinc-400'}`}
                />
                {event.type === 'tool' ? (
                  isPreparing ? (
                    <div className="flex items-center gap-1.5 flex-1 min-w-0">
                      <span className="text-xs font-medium text-zinc-100 shrink-0">{preparingLabel}</span>
                      {(event.targetDisplay || targetDisplay) && (
                        <span className="text-xs font-mono text-zinc-400 truncate">
                          {event.targetDisplay || targetDisplay}
                        </span>
                      )}
                      {bytesLabel && (
                        <span className="text-[11px] font-mono text-zinc-500 tabular-nums shrink-0 ml-auto">
                          {bytesLabel}
                        </span>
                      )}
                    </div>
                  ) : isSearchWeb && isRunning ? (
                    <span className="text-xs font-medium text-zinc-100 truncate">Searching web…</span>
                  ) : isSearchWeb && webResults.length > 0 ? (
                    <span className="text-xs font-medium text-zinc-300 truncate">
                      Found {webResults.length} {webResults.length === 1 ? 'web page' : 'web pages'}
                    </span>
                  ) : isCompactStep && isRunning ? (
                    <span className="text-xs font-medium text-zinc-100 truncate">Compacting context…</span>
                  ) : (
                    <div className="flex items-center gap-1.5 flex-1 min-w-0">
                      <span className={`text-xs font-medium ${isCompactStep || isCommand ? '' : 'capitalize '}shrink-0 ${isStepFailed ? 'text-rose-300' : isRunning ? 'text-zinc-100' : 'text-zinc-300'}`}>
                        {actionVerb}
                      </span>
                      {targetDisplay && (
                        <span className="text-xs font-mono text-zinc-400 truncate" title={stepMeta.rawTarget || stepMeta.filePath || targetDisplay}>
                          {targetDisplay}
                        </span>
                      )}
                      {lineInfo && <span className="text-[11px] font-mono text-zinc-500 shrink-0">{lineInfo}</span>}
                      {isStepFailed && <span className="text-[11px] font-mono text-rose-400 shrink-0">· Failed</span>}
                    </div>
                  )
                ) : event.type === 'think' ? (
                  <span className={`text-xs font-medium flex-1 ${isRunning ? 'text-zinc-100' : 'text-zinc-400'}`}>
                    {isRunning ? 'Thinking…' : 'Thinking complete'}
                  </span>
                ) : (
                  <span className={`text-xs font-medium truncate flex-1 ${isStepFailed ? 'text-rose-300' : 'text-zinc-300'}`}>
                    {event.title || event.content?.substring(0, 40)}
                  </span>
                )}
              </div>
            );

            return (
              <React.Fragment key={event.id}>
                {idx > 0 && <div className="w-px h-2 bg-white/15 ml-[7px] my-0.5" />}
                {!hasExpandable ? (
                  <div className="pl-[18px]">{rowContent}</div>
                ) : (
                  <details className="group" open={status === 'running'}>
                    <summary className="list-none cursor-pointer select-none flex items-center gap-1">
                      <Chevron groupRotate />
                      {rowContent}
                    </summary>
                    <div className="pb-1.5 pt-1 pl-6">
                      {event.type === 'think' ? (
                        <div className="border-l border-dashed border-white/15 pl-3 text-[12px] leading-relaxed text-zinc-400 whitespace-pre-wrap">
                          {event.content?.replace(/<\/?[a-zA-Z0-9_|-]+[^>]*>/gi, '').trim()}
                        </div>
                      ) : event.type === 'log' ? (
                        <div
                          className={`border-l pl-3 text-[11.5px] font-mono overflow-x-auto whitespace-pre-wrap ${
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
                        <div className="border-l border-white/10 pl-3 max-h-80 overflow-y-auto scrollbar-thin select-text">
                          <div className={`whitespace-pre-wrap text-[12px] leading-relaxed font-sans ${isStepFailed ? 'text-rose-200' : 'text-zinc-200'}`}>
                            {event.output}
                          </div>
                        </div>
                      ) : (
                        <div className="border-l border-white/10 pl-3 font-mono space-y-2">
                          {isCommand && commandText && (
                            <div className="flex items-start justify-between gap-2 text-[11px] text-zinc-200">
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
                                className="text-[10px] text-zinc-400 hover:text-white px-1.5 py-0.5 rounded hover:bg-white/10 transition-colors shrink-0 cursor-pointer"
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
              </React.Fragment>
            );
          })}
        </div>
      )}

      {isCancelled && <div className="pt-1.5 text-[11px] font-mono text-amber-400">Stopped by user</div>}
      {!isCancelled && !hasTimeline && hasFailedPlanStep && <div className="pt-1.5 text-[11px] font-mono text-rose-400">Task failed</div>}
    </div>
  );
}
