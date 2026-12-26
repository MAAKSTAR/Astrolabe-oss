import { describe, expect, it } from 'vitest';
import type { Message } from '../../types';
import {
  cleanupResolvedOrPendingUserQuestions,
  formatUserQuestionOutput,
  formatUserQuestionSummary,
  resolveUserQuestionInMessages,
} from '../userQuestionTimeline';

describe('userQuestionTimeline', () => {
  it('merges answered question into the parent agent askUser step and removes the floating card', () => {
    const messages: Message[] = [
      { id: 'u1', sender: 'user', text: 'Build minecraft' },
      {
        id: 'a1',
        sender: 'agent',
        text: '',
        timeline: [
          {
            id: 't1',
            type: 'tool',
            toolName: 'askUser',
            iconKind: 'plan',
            actionVerb: 'Ask User',
            targetDisplay: 'Minecraft-rs: next step',
            status: 'running',
          },
          {
            id: 't2',
            type: 'tool',
            toolName: 'viewFile',
            iconKind: 'file',
            actionVerb: 'Read',
            targetDisplay: 'mesher.rs',
            status: 'success',
          },
        ],
      },
      {
        id: 'user-question-q1',
        sender: 'agent',
        text: '',
        parentMessageId: 'a1',
        isUserQuestion: true,
        userQuestionStatus: 'pending',
        userQuestionPrompt: {
          questionId: 'q1',
          title: 'Minecraft-rs: next step',
          questions: [
            {
              question: 'How far should I take minecraft-rs now?',
              options: ['Full playable game', 'Minimal prototype'],
            },
          ],
        },
      },
    ];

    const updated = resolveUserQuestionInMessages(messages, {
      questionId: 'q1',
      cancelled: false,
      answers: [
        {
          question: 'How far should I take minecraft-rs now?',
          selected: ['Full playable game'],
        },
      ],
    });

    expect(updated.some((m) => m.isUserQuestion)).toBe(false);
    expect(updated).toHaveLength(2);
    const step = updated[1].timeline?.[0];
    expect(step?.status).toBe('success');
    expect(step?.lineInfo).toBe('Full playable game');
    expect(step?.output).toContain('Full playable game');
  });

  it('appends an askUser step when missing and cleans up multiple stale cards', () => {
    const messages: Message[] = [
      { id: 'u1', sender: 'user', text: 'Go' },
      { id: 'a1', sender: 'agent', text: 'Done.', timeline: [] },
      {
        id: 'user-question-q1',
        sender: 'agent',
        text: '',
        parentMessageId: 'a1',
        isUserQuestion: true,
        userQuestionStatus: 'answered',
        userQuestionAnswers: [{ question: 'Mode?', selected: ['Fast'] }],
        userQuestionPrompt: {
          questionId: 'q1',
          title: 'Scope',
          questions: [{ question: 'Mode?', options: ['Fast', 'Safe'] }],
        },
      },
      {
        id: 'user-question-q2',
        sender: 'agent',
        text: '',
        parentMessageId: 'a1',
        isUserQuestion: true,
        userQuestionStatus: 'pending',
        userQuestionPrompt: {
          questionId: 'q2',
          title: 'Unanswered',
          questions: [{ question: 'Proceed?', options: ['Yes', 'No'] }],
        },
      },
    ];

    const cleaned = cleanupResolvedOrPendingUserQuestions(messages);
    expect(cleaned.some((m) => m.isUserQuestion)).toBe(false);
    expect(cleaned[1].timeline).toHaveLength(2);
    expect(cleaned[1].timeline?.[0]).toMatchObject({
      toolName: 'askUser',
      status: 'success',
      lineInfo: 'Fast',
    });
    expect(cleaned[1].timeline?.[1]).toMatchObject({
      toolName: 'askUser',
      status: 'stopped',
      lineInfo: 'Skipped',
    });
  });

  it('formats compact summaries and multi-line output', () => {
    expect(
      formatUserQuestionSummary([{ question: 'Q', selected: ['Option A'], customText: 'extra' }]),
    ).toBe('Option A, extra');
    expect(formatUserQuestionOutput(undefined, [], true)).toBe('Skipped by user.');
  });
});
