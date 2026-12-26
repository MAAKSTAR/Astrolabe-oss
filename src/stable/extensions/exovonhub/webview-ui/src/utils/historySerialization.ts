import type { Message, TimelineEvent } from '../types';

export interface HistoryTurnPayload {
  id: string;
  sender: 'user' | 'agent';
  text: string;
  timestamp: string;
}

const MAX_TIMELINE_ACTIONS = 24;
const FULL_DIGEST_RECENT_STEPS = 8;
const MAX_ACTION_LOG_CHARS = 2000;
const MAX_THINK_SNIPPET_CHARS = 450;

const DIGEST_ELIGIBLE_TOOLS = new Set([
  'runcommand',
  'checkterminalstatus',
  'verifyhttpservice',
  'browserreadpage',
  'browserscreenshot',
  'captureappwindow',
  'inspectimage',
  'applypatch',
  'multireplacefiles',
  'multireplacefilecontent',
  'replacefilecontent',
  'createfile',
  'askuser',
]);

function compactOneLine(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

function extractCompactToolDigest(ev: TimelineEvent): string | null {
  const raw = typeof ev.output === 'string' ? ev.output.trim() : '';
  if (!raw) return null;

  const toolKey = (ev.toolName || ev.actionVerb || '').toLowerCase().replace(/[-_]/g, '');
  const isFailure = ev.status === 'failed';

  // Never bloat history with bulk file-read or grep dumps; targetDisplay + lineInfo suffice unless it failed.
  if (!isFailure && !DIGEST_ELIGIBLE_TOOLS.has(toolKey)) {
    return null;
  }

  // Try extracting concise structured status from JSON tool outputs (browser/http/image tools).
  if (raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        const parts: string[] = [];
        if (typeof parsed.status === 'number') parts.push(`HTTP ${parsed.status}`);
        if (typeof parsed.exitCode === 'number') parts.push(`exit ${parsed.exitCode}`);
        if (typeof parsed.ok === 'boolean' && !parsed.ok && parsed.error) {
          parts.push(compactOneLine(String(parsed.error), 130));
        }
        if (Array.isArray(parsed.consoleErrors) && parsed.consoleErrors.length > 0) {
          parts.push(`${parsed.consoleErrors.length} console err(s): ${compactOneLine(String(parsed.consoleErrors[0]), 90)}`);
        } else if (toolKey === 'browserreadpage' && parsed.ok !== false) {
          parts.push(`url=${compactOneLine(String(parsed.url || ''), 50)}, consoleErrors=0`);
        }
        if (parsed.relativePath) parts.push(`saved=${parsed.relativePath}`);
        if (typeof parsed.width === 'number' && typeof parsed.height === 'number') {
          parts.push(`${parsed.width}x${parsed.height}`);
        }
        if (!isFailure && parsed.error && !parts.length) {
          parts.push(compactOneLine(String(parsed.error), 130));
        }
        if (parts.length > 0) {
          return compactOneLine(parts.join('; '), 150);
        }
      }
    } catch {
      // Fall through to plain-text line extraction
    }
  }

  const lines = raw
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^\[IDE Diagnostics:\s*Clean/i.test(l));
  if (lines.length === 0) return null;

  if (isFailure) {
    const errLine = lines.find((l) => /error|failed|panic|exception|not found|not unique|invalid/i.test(l)) || lines[0];
    return compactOneLine(errLine, 160);
  }

  // On successful runCommand / edits with diagnostics errors, keep only high-signal diagnostic or exit summary.
  const diagErr = lines.find((l) => /^\[IDE Diagnostics:\s*\d+\s*error|^-\s*Line\s+\d+:/i.test(l));
  if (diagErr) return compactOneLine(diagErr, 140);

  if (toolKey === 'runcommand' || toolKey === 'checkterminalstatus') {
    const summaryLine =
      [...lines].reverse().find((l) => /passed|failed|exit code|listening|compiled|finished/i.test(l)) ||
      lines[lines.length - 1];
    return compactOneLine(summaryLine, 120);
  }

  return null;
}

function formatToolActionLine(ev: TimelineEvent, includeDigest: boolean): string {
  const name = ev.toolName || ev.actionVerb || ev.title || 'tool';
  const target = [ev.targetDisplay || ev.filePath, ev.lineInfo].filter(Boolean).join(' ').trim();
  const label = target ? `${name}(${target})` : name;
  if (ev.status === 'stopped' || ev.status === 'running' || ev.isPreparing) {
    const kb = typeof ev.bytesStreamed === 'number' && ev.bytesStreamed > 0
      ? ` (~${(ev.bytesStreamed / 1024).toFixed(1)} KB streamed before stop)`
      : '';
    return `- ${label} -> INTERRUPTED${kb}`;
  }
  const status = ev.status || 'done';
  if (includeDigest) {
    const digest = extractCompactToolDigest(ev);
    if (digest) {
      return `- ${label} -> ${status} (${digest})`;
    }
  }
  return `- ${label} -> ${status}`;
}

function detectPlanStatusLine(timeline: TimelineEvent[], adjacentPlanMsgText?: string): string | null {
  let sawPlanTool = false;
  let approved = false;
  let revisionsRequested = false;
  let rejected = false;

  for (const ev of timeline) {
    const toolName = (ev.toolName || '').toLowerCase();
    const title = (ev.title || '').toLowerCase();
    const output = (ev.output || '').toLowerCase();
    if (toolName === 'submitplan' || toolName === 'submit_plan') {
      sawPlanTool = true;
    }
    if (ev.type === 'log') {
      if (title.includes('plan approved')) approved = true;
      if (title.includes('plan revisions requested')) revisionsRequested = true;
      if (title.includes('plan rejected')) rejected = true;
    }
    if (output.includes('plan approved by user')) approved = true;
    if (output.includes('requested the following changes')) revisionsRequested = true;
    if (output.includes('plan rejected by user')) rejected = true;
  }

  const adjLower = (adjacentPlanMsgText || '').toLowerCase();
  if (adjLower.includes('plan approved')) approved = true;
  if (adjLower.includes('plan was rejected') || adjLower.includes('plan rejected')) rejected = true;

  if (approved) {
    return 'Plan Status: APPROVED BY USER — do NOT call submitPlan again unless the user explicitly asks for a new/revised plan; continue executing the approved changes.';
  }
  if (revisionsRequested) {
    return 'Plan Status: User requested revisions to the submitted plan.';
  }
  if (rejected) {
    return 'Plan Status: Rejected by user.';
  }
  if (sawPlanTool) {
    return 'Plan Status: Plan submitted (awaiting or completed review).';
  }
  return null;
}

/**
 * Serializes any single conversation turn (`user` or `agent`) for LLM history
 * without dropping interrupted / stopped turns whose `text` is empty while
 * their `timeline`, `toolCalls`, `reasoning`, or approved-plan logs hold state.
 */
export function serializeMessageForHistory(
  message: Message,
  adjacentPlanMsgText?: string,
): HistoryTurnPayload | null {
  if (!message || message.id === 'welcome' || message.contextMarkerType) {
    return null;
  }

  const trimmedText = typeof message.text === 'string' ? message.text.trim() : '';
  if (message.sender === 'user') {
    if (!trimmedText) return null;
    return {
      id: message.id,
      sender: 'user',
      text: trimmedText,
      timestamp: message.timestamp,
    };
  }

  const timeline = Array.isArray(message.timeline) ? message.timeline : [];
  const legacyTools = Array.isArray(message.toolCalls) ? message.toolCalls : [];
  const planStatusLine = detectPlanStatusLine(timeline, adjacentPlanMsgText);

  const toolEvents = timeline.filter((e) => e.type === 'tool');
  const textEvents = timeline
    .filter((e) => e.type === 'text' && (e.content || '').trim())
    .map((e) => (e.content || '').trim());
  const thinkEvents = timeline
    .filter((e) => e.type === 'think' && (e.content || '').trim())
    .map((e) => (e.content || '').trim());

  const actionLines: string[] = [];
  if (toolEvents.length > 0) {
    const sliced = toolEvents.slice(-MAX_TIMELINE_ACTIONS);
    if (toolEvents.length > MAX_TIMELINE_ACTIONS) {
      actionLines.push(`- (... ${toolEvents.length - MAX_TIMELINE_ACTIONS} earlier tool step(s) omitted)`);
    }
    const recentThreshold = Math.max(0, sliced.length - FULL_DIGEST_RECENT_STEPS);
    for (let i = 0; i < sliced.length; i++) {
      actionLines.push(formatToolActionLine(sliced[i], i >= recentThreshold));
    }
    // Enforce balanced per-turn action log budget by stripping digests from oldest-to-newest if needed.
    let totalChars = actionLines.reduce((sum, l) => sum + l.length + 1, 0);
    if (totalChars > MAX_ACTION_LOG_CHARS) {
      const offset = toolEvents.length > MAX_TIMELINE_ACTIONS ? 1 : 0;
      for (let i = 0; i < sliced.length && totalChars > MAX_ACTION_LOG_CHARS; i++) {
        const plain = formatToolActionLine(sliced[i], false);
        const lineIdx = i + offset;
        if (actionLines[lineIdx].length > plain.length) {
          totalChars -= actionLines[lineIdx].length - plain.length;
          actionLines[lineIdx] = plain;
        }
      }
    }
  } else if (legacyTools.length > 0) {
    for (const tc of legacyTools.slice(-MAX_TIMELINE_ACTIONS)) {
      actionLines.push(`- ${tc.name} -> ${tc.status || 'done'}`);
    }
  }

  const hasInterruptedStep = Boolean(
    message.isCancelled ||
    toolEvents.some((e) => e.status === 'stopped' || e.status === 'running' || e.isPreparing) ||
    legacyTools.some((t) => t.status === 'stopped' || t.status === 'running'),
  );

  // If this turn has neither final text nor any execution state / reasoning / interruption, skip empty placeholder.
  if (!trimmedText && actionLines.length === 0 && textEvents.length === 0 && thinkEvents.length === 0 && !planStatusLine && !hasInterruptedStep && !(message.reasoning || '').trim()) {
    return null;
  }

  const parts: string[] = [];
  if (trimmedText) {
    parts.push(trimmedText);
  } else if (textEvents.length > 0) {
    parts.push(textEvents.join('\n\n'));
  }

  const hasRecord = Boolean(planStatusLine || actionLines.length > 0 || hasInterruptedStep);
  if (hasRecord) {
    const recordLines: string[] = ['[TURN EXECUTION RECORD]'];
    if (planStatusLine) {
      recordLines.push(planStatusLine);
    }
    if (actionLines.length > 0) {
      recordLines.push('Tool Steps Already Executed:');
      recordLines.push(...actionLines);
    }
    if (!trimmedText && textEvents.length === 0) {
      const fallbackThought = (thinkEvents[thinkEvents.length - 1] || message.reasoning || '').trim();
      if (fallbackThought) {
        const snippet = fallbackThought.length > MAX_THINK_SNIPPET_CHARS
          ? `...${fallbackThought.slice(-MAX_THINK_SNIPPET_CHARS)}`
          : fallbackThought;
        recordLines.push(`Last Working Thought Before Stop:\n${snippet}`);
      }
    }
    if (hasInterruptedStep && !trimmedText) {
      recordLines.push(
        'Turn Status: STOPPED MID-EXECUTION before final response. Resume from the progress above; do NOT re-submit an already-approved plan or unnecessarily re-read files just inspected.',
      );
    }
    parts.push(recordLines.join('\n'));
  } else if (!trimmedText && (thinkEvents.length > 0 || (message.reasoning || '').trim())) {
    const fallbackThought = (thinkEvents[thinkEvents.length - 1] || message.reasoning || '').trim();
    const snippet = fallbackThought.length > MAX_THINK_SNIPPET_CHARS
      ? `...${fallbackThought.slice(-MAX_THINK_SNIPPET_CHARS)}`
      : fallbackThought;
    parts.push(`[Previous Turn Interrupted After Reasoning]\n${snippet}`);
  }

  return {
    id: message.id,
    sender: 'agent',
    text: parts.join('\n\n'),
    timestamp: message.timestamp,
  };
}
