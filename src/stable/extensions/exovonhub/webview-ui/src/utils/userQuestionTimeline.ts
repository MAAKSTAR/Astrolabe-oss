import type { Message, TimelineEvent, UserQuestionAnswer, UserQuestionPrompt } from '../types';

export interface ResolveQuestionParams {
  questionId: string;
  cancelled?: boolean;
  answers?: UserQuestionAnswer[];
  parentMessageId?: string;
}

function truncateLabel(text: string, maxLen = 42): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

/** Build a compact one-line summary of submitted answers for the inline timeline badge. */
export function formatUserQuestionSummary(
  answers: UserQuestionAnswer[] = [],
  cancelled = false,
): string {
  if (cancelled) return 'Skipped';
  const parts: string[] = [];
  for (const ans of answers) {
    const chosen = [...(ans.selected || [])];
    if (ans.customText?.trim()) chosen.push(ans.customText.trim());
    if (chosen.length > 0) parts.push(chosen.join(', '));
  }
  if (parts.length === 0) return 'Answered';
  return truncateLabel(parts.join(' · '), 42);
}

/** Build a readable multi-line Q&A record stored on the timeline step for inspection. */
export function formatUserQuestionOutput(
  prompt: UserQuestionPrompt | undefined,
  answers: UserQuestionAnswer[] = [],
  cancelled = false,
): string {
  if (cancelled) {
    const heading = prompt?.title ? `${prompt.title} — ` : '';
    return `${heading}Skipped by user.`;
  }
  const lines: string[] = [];
  if (prompt?.title) lines.push(prompt.title);
  for (const ans of answers) {
    const chosen = [...(ans.selected || [])];
    if (ans.customText?.trim()) chosen.push(ans.customText.trim());
    lines.push(`${ans.question}: ${chosen.length > 0 ? chosen.join(', ') : 'None'}`);
  }
  return lines.join('\n') || 'Answered by user.';
}

function isAskUserStep(ev: TimelineEvent): boolean {
  const name = (ev.toolName || '').toLowerCase().replace(/[-_]/g, '');
  return (
    ev.type === 'tool' &&
    (name === 'askuser' ||
      name === 'askuserquestion' ||
      name === 'askuserquestions' ||
      name === 'askquestion' ||
      name === 'multiplechoice' ||
      name === 'mcq' ||
      ev.actionVerb === 'Ask User')
  );
}

function findParentAgentIndex(
  messages: Message[],
  questionMsgIdx: number,
  explicitParentId?: string,
): number {
  if (explicitParentId) {
    const idx = messages.findIndex((m) => m.id === explicitParentId);
    if (idx !== -1) return idx;
  }
  const upperBound = questionMsgIdx !== -1 ? questionMsgIdx : messages.length;
  for (let i = upperBound - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.sender === 'agent' && !m.isUserQuestion && m.timeline?.some(isAskUserStep)) {
      return i;
    }
  }
  for (let i = upperBound - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.sender === 'agent' && !m.isUserQuestion && !m.isCommandApproval && !m.isFileApproval && !m.isPlanReview) {
      return i;
    }
  }
  return -1;
}

/**
 * Merges a resolved `askUser` response into the parent agent turn's chronological
 * timeline and removes the standalone floating prompt card so answered question cards
 * never accumulate at the bottom of the chat session.
 */
export function resolveUserQuestionInMessages(
  messages: Message[],
  params: ResolveQuestionParams,
): Message[] {
  const { questionId, cancelled = false, answers = [], parentMessageId } = params;
  const qIdx = messages.findIndex(
    (m) => m.isUserQuestion && (m.userQuestionPrompt?.questionId === questionId || m.id === questionId),
  );
  const qMsg = qIdx !== -1 ? messages[qIdx] : undefined;
  const effectiveParentId = parentMessageId || qMsg?.parentMessageId;
  const parentIdx = findParentAgentIndex(messages, qIdx, effectiveParentId);

  if (parentIdx === -1) {
    if (qIdx === -1) return messages;
    const copy = [...messages];
    copy[qIdx] = {
      ...copy[qIdx],
      userQuestionStatus: cancelled ? 'dismissed' : 'answered',
      userQuestionAnswers: cancelled ? [] : answers,
    };
    return copy;
  }

  const summary = formatUserQuestionSummary(answers, cancelled);
  const fullOutput = formatUserQuestionOutput(qMsg?.userQuestionPrompt, answers, cancelled);
  const parentMsg = messages[parentIdx];
  const timeline = [...(parentMsg.timeline || [])];

  let stepIdx = -1;
  const targetStepId = `askuser-${questionId}`;
  for (let i = timeline.length - 1; i >= 0; i--) {
    if (isAskUserStep(timeline[i]) && timeline[i].id === targetStepId) {
      stepIdx = i;
      break;
    }
  }
  if (stepIdx === -1) {
    for (let i = timeline.length - 1; i >= 0; i--) {
      if (isAskUserStep(timeline[i]) && timeline[i].status === 'running') {
        stepIdx = i;
        break;
      }
    }
  }
  if (stepIdx === -1) {
    for (let i = timeline.length - 1; i >= 0; i--) {
      const ev = timeline[i];
      if (isAskUserStep(ev) && !ev.id?.startsWith('askuser-') && !ev.output) {
        stepIdx = i;
        break;
      }
    }
  }

  if (stepIdx !== -1) {
    timeline[stepIdx] = {
      ...timeline[stepIdx],
      id: timeline[stepIdx].id || targetStepId,
      status: cancelled ? 'stopped' : 'success',
      lineInfo: summary,
      output: fullOutput,
    };
  } else {
    timeline.push({
      id: targetStepId,
      type: 'tool',
      toolName: 'askUser',
      iconKind: 'plan',
      actionVerb: 'Ask User',
      targetDisplay: truncateLabel(qMsg?.userQuestionPrompt?.title || 'Clarification', 35),
      lineInfo: summary,
      status: cancelled ? 'stopped' : 'success',
      output: fullOutput,
    });
  }

  const updated = messages.map((m, idx) =>
    idx === parentIdx ? { ...m, timeline } : m,
  );
  return updated.filter(
    (m) => !(m.isUserQuestion && (m.userQuestionPrompt?.questionId === questionId || m.id === questionId)),
  );
}

/** Removes any stale floating `UserQuestionCard` items when an agent turn ends or cancels. */
export function cleanupResolvedOrPendingUserQuestions(messages: Message[]): Message[] {
  let next = messages;
  const staleCards = messages.filter((m) => m.isUserQuestion);
  for (const card of staleCards) {
    const qId = card.userQuestionPrompt?.questionId || card.id;
    next = resolveUserQuestionInMessages(next, {
      questionId: qId,
      cancelled: card.userQuestionStatus !== 'answered',
      answers: card.userQuestionAnswers || [],
      parentMessageId: card.parentMessageId,
    });
  }
  return next;
}
