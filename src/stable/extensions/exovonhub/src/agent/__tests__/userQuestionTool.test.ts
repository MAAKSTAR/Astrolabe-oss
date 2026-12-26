import { describe, expect, it } from 'vitest';
import { formatUserQuestionToolResult, normalizeAskUserArgs } from '../tools/userQuestionTool';

describe('userQuestionTool', () => {
  it('normalizes string options and structured recommended choices', () => {
    const res = normalizeAskUserArgs(
      {
        title: 'Build Direction',
        questions: [
          {
            id: 'theme',
            question: 'Which palette should we use?',
            options: [
              { label: 'Dark Editorial', description: 'Warm amber on charcoal', recommended: true },
              'Minimal Light',
            ],
          },
          {
            question: 'Which sections should be included?',
            is_multi_select: true,
            options: ['Hero', 'Work', 'Contact'],
          },
        ],
      },
      'q-123',
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.prompt.title).toBe('Build Direction');
      expect(res.prompt.questions).toHaveLength(2);
      expect(res.prompt.questions[0].options[0]).toEqual({
        label: 'Dark Editorial',
        description: 'Warm amber on charcoal',
        recommended: true,
      });
      expect(res.prompt.questions[1].multiSelect).toBe(true);
      expect(res.prompt.questions[1].id).toBe('q2');
    }
  });

  it('normalizes single top-level question shorthand and rejects invalid payloads', () => {
    const single = normalizeAskUserArgs(
      { question: 'Framework?', choices: ['React', 'Vanilla JS'] },
      'q-1',
    );
    expect(single.ok).toBe(true);
    if (single.ok) {
      expect(single.prompt.questions[0].options.map((o) => o.label)).toEqual(['React', 'Vanilla JS']);
    }

    const bad = normalizeAskUserArgs({ title: 'Empty' }, 'q-2');
    expect(bad.ok).toBe(false);
  });

  it('formats answered and cancelled tool results cleanly', () => {
    const norm = normalizeAskUserArgs(
      { questions: [{ id: 'q1', question: 'Style?', options: ['A', 'B'] }] },
      'q-9',
    );
    if (!norm.ok) throw new Error('Expected valid prompt');

    const answered = JSON.parse(
      formatUserQuestionToolResult(norm.prompt, {
        cancelled: false,
        answers: [{ id: 'q1', question: 'Style?', selected: ['A'] }],
      }),
    );
    expect(answered.status).toBe('answered');
    expect(answered.answers[0].selected).toEqual(['A']);

    const cancelled = JSON.parse(formatUserQuestionToolResult(norm.prompt, null));
    expect(cancelled.status).toBe('cancelled');
  });
});
