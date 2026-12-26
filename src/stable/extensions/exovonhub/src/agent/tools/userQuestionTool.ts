export interface UserQuestionOption {
  label: string;
  description?: string;
  recommended?: boolean;
}

export interface UserQuestionItem {
  id: string;
  question: string;
  multiSelect: boolean;
  allowCustom: boolean;
  options: UserQuestionOption[];
}

export interface UserQuestionPrompt {
  questionId: string;
  title?: string;
  questions: UserQuestionItem[];
}

export interface UserQuestionAnswer {
  id: string;
  question: string;
  selected: string[];
  customText?: string;
}

export interface UserQuestionResponse {
  cancelled: boolean;
  answers: UserQuestionAnswer[];
}

export const ASK_USER_ALIASES: Record<string, string> = {
  askuser: 'askUser',
  ask_user: 'askUser',
  askuserquestion: 'askUser',
  ask_user_question: 'askUser',
  askuserquestions: 'askUser',
  ask_user_questions: 'askUser',
  askquestion: 'askUser',
  ask_question: 'askUser',
  multiplechoice: 'askUser',
  multiple_choice: 'askUser',
  mcq: 'askUser',
};

export const ASK_USER_REGISTRY_ENTRY = {
  name: 'askUser',
  category: 'planning',
  description: 'Displays a native interactive multiple-choice question card (single or multi-select + optional custom input) in Astrolabe UI and waits for the user selection.',
};

export const ASK_USER_DECLARATION = {
  name: 'askUser',
  description: 'Ask the user 1-4 concise multiple-choice questions in the native Astrolabe UI and wait for their selection. Use when genuine requirements, architecture choices, or aesthetic preferences are ambiguous.',
  parameters: {
    type: 'OBJECT' as any,
    properties: {
      title: {
        type: 'STRING' as any,
        description: 'Optional short heading shown at the top of the question card (e.g., "Design Preferences").',
      },
      questions: {
        type: 'ARRAY' as any,
        description: 'List of 1 to 4 questions with clickable options.',
        items: {
          type: 'OBJECT' as any,
          properties: {
            id: { type: 'STRING' as any, description: 'Optional stable identifier for this question.' },
            question: { type: 'STRING' as any, description: 'Clear, concise question text for the user.' },
            multiSelect: { type: 'BOOLEAN' as any, description: 'If true, user can select multiple options (default false).' },
            allowCustom: { type: 'BOOLEAN' as any, description: 'If true (default), includes a custom text option.' },
            options: {
              type: 'ARRAY' as any,
              description: '2 to 6 clickable options (strings or { label, description?, recommended? }).',
              items: {
                type: 'OBJECT' as any,
                properties: {
                  label: { type: 'STRING' as any, description: 'Short option label.' },
                  description: { type: 'STRING' as any, description: 'Optional brief explanation.' },
                  recommended: { type: 'BOOLEAN' as any, description: 'Mark true for the recommended choice.' },
                },
                required: ['label'],
              },
            },
          },
          required: ['question', 'options'],
        },
      },
    },
    required: ['questions'],
  },
};

function normalizeOption(raw: unknown): UserQuestionOption | null {
  if (typeof raw === 'string') {
    const label = raw.trim();
    return label ? { label } : null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const label = String(rec.label ?? rec.title ?? rec.value ?? rec.text ?? '').trim();
  if (!label) return null;
  const description = typeof rec.description === 'string' && rec.description.trim()
    ? rec.description.trim()
    : undefined;
  const recommended = Boolean(rec.recommended || /^\(recommended\)/i.test(label));
  return { label, ...(description ? { description } : {}), ...(recommended ? { recommended: true } : {}) };
}

function normalizeQuestionItem(raw: unknown, idx: number): UserQuestionItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const question = String(rec.question ?? rec.prompt ?? rec.title ?? '').trim();
  if (!question) return null;

  let rawOptions = rec.options ?? rec.choices;
  if (typeof rawOptions === 'string') {
    try { rawOptions = JSON.parse(rawOptions); } catch { /* ignore */ }
  }
  if (!Array.isArray(rawOptions)) return null;

  const options: UserQuestionOption[] = [];
  const seen = new Set<string>();
  for (const opt of rawOptions) {
    const parsed = normalizeOption(opt);
    if (parsed && !seen.has(parsed.label)) {
      seen.add(parsed.label);
      options.push(parsed);
    }
    if (options.length >= 8) break;
  }
  if (options.length === 0) return null;

  const id = String(rec.id || `q${idx + 1}`).trim() || `q${idx + 1}`;
  const multiSelect = Boolean(rec.multiSelect ?? rec.multi_select ?? rec.is_multi_select ?? rec.multiple);
  const allowCustom = rec.allowCustom === undefined ? true : Boolean(rec.allowCustom);
  return { id, question, multiSelect, allowCustom, options };
}

export function normalizeAskUserArgs(
  rawArgs: Record<string, unknown> | undefined,
  questionId: string,
): { ok: true; prompt: UserQuestionPrompt } | { ok: false; error: string } {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
  const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim() : undefined;

  let rawList: unknown = args.questions;
  if (typeof rawList === 'string') {
    try { rawList = JSON.parse(rawList); } catch { /* ignore */ }
  }
  if (!Array.isArray(rawList) && typeof args.question === 'string') {
    rawList = [args];
  }
  if (!Array.isArray(rawList) || rawList.length === 0) {
    return {
      ok: false,
      error: 'askUser requires a non-empty `questions` array with `{ question, options: [...] }`.',
    };
  }

  const questions: UserQuestionItem[] = [];
  for (let i = 0; i < rawList.length && questions.length < 4; i++) {
    const item = normalizeQuestionItem(rawList[i], questions.length);
    if (item) questions.push(item);
  }
  if (questions.length === 0) {
    return {
      ok: false,
      error: 'askUser received no valid questions with non-empty `question` text and `options` list.',
    };
  }

  return { ok: true, prompt: { questionId, ...(title ? { title } : {}), questions } };
}

export function formatUserQuestionToolResult(
  prompt: UserQuestionPrompt,
  response: UserQuestionResponse | null,
): string {
  if (!response || response.cancelled) {
    return JSON.stringify({
      status: 'cancelled',
      questionId: prompt.questionId,
      message: 'User dismissed the question prompt without submitting answers.',
    }, null, 2);
  }
  return JSON.stringify({
    status: 'answered',
    questionId: prompt.questionId,
    answers: response.answers,
  }, null, 2);
}
