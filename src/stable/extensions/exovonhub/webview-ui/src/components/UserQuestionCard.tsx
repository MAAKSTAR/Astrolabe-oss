import React from 'react';
import type { UserQuestionAnswer, UserQuestionPrompt } from '../types';

interface UserQuestionCardProps {
  prompt: UserQuestionPrompt;
  status?: 'pending' | 'answered' | 'dismissed';
  resolvedAnswers?: UserQuestionAnswer[];
  onSubmit: (questionId: string, answers: UserQuestionAnswer[]) => void;
  onDismiss: (questionId: string) => void;
}

export function UserQuestionCard({
  prompt,
  status = 'pending',
  resolvedAnswers,
  onSubmit,
  onDismiss,
}: UserQuestionCardProps) {
  const questions = prompt.questions || [];
  const [activeIdx, setActiveIdx] = React.useState(0);
  const [selections, setSelections] = React.useState<Record<string, string[]>>({});
  const [customActive, setCustomActive] = React.useState<Record<string, boolean>>({});
  const [customTexts, setCustomTexts] = React.useState<Record<string, string>>({});

  if (status === 'answered' || status === 'dismissed') {
    const answeredList = resolvedAnswers || [];
    return (
      <div className="mt-2 w-full bg-white/[0.025] border border-white/[0.08] px-3 py-2.5 rounded-xl space-y-1.5 select-none">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-zinc-200 min-w-0">
            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${status === 'answered' ? 'bg-emerald-400' : 'bg-zinc-500'}`} />
            <span className="text-xs font-medium truncate">
              {prompt.title || (status === 'answered' ? 'Preferences submitted' : 'Questions skipped')}
            </span>
          </div>
          <span className="text-[10.5px] font-mono text-zinc-500 shrink-0">
            {status === 'answered' ? 'Answered' : 'Skipped'}
          </span>
        </div>
        {status === 'answered' && answeredList.length > 0 && (
          <div className="space-y-1 pt-0.5">
            {answeredList.map((ans) => {
              const summaryParts = [...(ans.selected || [])];
              if (ans.customText?.trim()) summaryParts.push(ans.customText.trim());
              return (
                <div key={ans.id} className="text-[11.5px] text-zinc-400 flex items-baseline gap-1.5">
                  <span className="text-zinc-500 truncate max-w-[48%]">{ans.question}:</span>
                  <span className="text-zinc-200 font-medium truncate">
                    {summaryParts.length > 0 ? summaryParts.join(', ') : 'None'}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  const currentQ = questions[Math.min(activeIdx, Math.max(0, questions.length - 1))];
  if (!currentQ) return null;

  const qSel = selections[currentQ.id] || [];
  const isCustomOn = Boolean(customActive[currentQ.id]);
  const currentCustomText = customTexts[currentQ.id] || '';

  const hasAnswerForQuestion = (qId: string): boolean => {
    const sel = selections[qId] || [];
    const cText = (customTexts[qId] || '').trim();
    return sel.length > 0 || (Boolean(customActive[qId]) && cText.length > 0);
  };

  const allAnswered = questions.every((q) => hasAnswerForQuestion(q.id));

  const toggleOption = (label: string) => {
    setSelections((prev) => {
      const existing = prev[currentQ.id] || [];
      if (currentQ.multiSelect) {
        const next = existing.includes(label)
          ? existing.filter((x) => x !== label)
          : [...existing, label];
        return { ...prev, [currentQ.id]: next };
      }
      setCustomActive((c) => ({ ...c, [currentQ.id]: false }));
      return { ...prev, [currentQ.id]: [label] };
    });
  };

  const toggleCustom = () => {
    if (!currentQ.multiSelect) {
      setSelections((prev) => ({ ...prev, [currentQ.id]: [] }));
    }
    setCustomActive((prev) => ({ ...prev, [currentQ.id]: !prev[currentQ.id] }));
  };

  const handleSubmitAll = () => {
    const answers: UserQuestionAnswer[] = questions.map((q) => {
      const sel = selections[q.id] || [];
      const cText = customActive[q.id] ? (customTexts[q.id] || '').trim() : '';
      return {
        id: q.id,
        question: q.question,
        selected: sel,
        ...(cText ? { customText: cText } : {}),
      };
    });
    onSubmit(prompt.questionId, answers);
  };

  return (
    <div className="mt-2 w-full bg-white/[0.035] backdrop-blur-md border border-white/[0.1] p-3.5 rounded-xl space-y-3 select-none shadow-[0_4px_16px_rgba(0,0,0,0.2)]">
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <svg className="w-3.5 h-3.5 text-[#38bdf8] shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
            <circle cx="12" cy="12" r="10" />
            <path strokeLinecap="round" strokeLinejoin="round" d="M9.09 9a3 3 0 015.83 1c0 2-3 3-3 3" />
            <circle cx="12" cy="17" r="0.6" fill="currentColor" />
          </svg>
          <span className="text-xs font-medium text-zinc-100 truncate">
            {prompt.title || 'Quick clarification'}
          </span>
        </div>
        {questions.length > 1 ? (
          <div className="flex items-center gap-1 shrink-0">
            {questions.map((q, idx) => {
              const done = hasAnswerForQuestion(q.id);
              const active = idx === activeIdx;
              return (
                <button
                  key={q.id}
                  type="button"
                  onClick={() => setActiveIdx(idx)}
                  aria-label={`Question ${idx + 1}`}
                  className={`w-5 h-5 rounded-md text-[10.5px] font-mono transition-colors cursor-pointer ${
                    active
                      ? 'bg-white text-zinc-950 font-semibold'
                      : done
                        ? 'bg-sky-400/20 text-[#38bdf8] border border-sky-400/30'
                        : 'bg-white/[0.05] text-zinc-400 hover:bg-white/[0.1] border border-white/[0.08]'
                  }`}
                >
                  {idx + 1}
                </button>
              );
            })}
          </div>
        ) : (
          <span className="text-[10.5px] text-zinc-400 shrink-0">
            {currentQ.multiSelect ? 'Select all that apply' : 'Choose one'}
          </span>
        )}
      </div>

      {/* Question prompt */}
      <div className="text-[12.5px] font-medium text-zinc-100 leading-snug">
        {currentQ.question}
        {questions.length > 1 && (
          <span className="ml-1.5 text-[10.5px] font-normal text-zinc-400">
            ({currentQ.multiSelect ? 'multi-select' : 'single choice'})
          </span>
        )}
      </div>

      {/* Options */}
      <div className="space-y-1.5">
        {currentQ.options.map((opt, oIdx) => {
          const checked = qSel.includes(opt.label);
          return (
            <button
              key={opt.label}
              type="button"
              onClick={() => toggleOption(opt.label)}
              className={`w-full text-left px-2.5 py-2 rounded-lg border transition-all flex items-start gap-2.5 cursor-pointer ${
                checked
                  ? 'bg-white/[0.1] border-[#38bdf8]/60 text-white'
                  : 'bg-white/[0.025] hover:bg-white/[0.06] border-white/[0.07] text-zinc-300 hover:text-white'
              }`}
            >
              <span
                className={`mt-0.5 w-4 h-4 shrink-0 flex items-center justify-center border transition-colors ${
                  currentQ.multiSelect ? 'rounded-[4px]' : 'rounded-full'
                } ${
                  checked
                    ? 'bg-[#38bdf8] border-[#38bdf8] text-zinc-950'
                    : 'border-white/25 bg-black/20 text-transparent'
                }`}
              >
                {checked && (
                  currentQ.multiSelect ? (
                    <svg className="w-2.5 h-2.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3}>
                      <polyline points="20 6 9 17 4 12" />
                    </svg>
                  ) : (
                    <span className="w-1.5 h-1.5 rounded-full bg-zinc-950" />
                  )
                )}
              </span>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-[10.5px] font-mono text-zinc-500">{oIdx + 1}.</span>
                  <span className="text-xs font-medium">{opt.label}</span>
                  {opt.recommended && (
                    <span className="text-[9.5px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded bg-sky-400/15 text-[#38bdf8] border border-sky-400/25">
                      Recommended
                    </span>
                  )}
                </div>
                {opt.description && (
                  <p className="text-[11px] text-zinc-400 leading-relaxed mt-0.5">{opt.description}</p>
                )}
              </div>
            </button>
          );
        })}

        {currentQ.allowCustom && (
          <div className="space-y-1.5">
            <button
              type="button"
              onClick={toggleCustom}
              className={`w-full text-left px-2.5 py-2 rounded-lg border transition-all flex items-center gap-2.5 cursor-pointer ${
                isCustomOn
                  ? 'bg-white/[0.1] border-[#38bdf8]/60 text-white'
                  : 'bg-white/[0.025] hover:bg-white/[0.06] border-white/[0.07] text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <span
                className={`w-4 h-4 shrink-0 flex items-center justify-center border transition-colors ${
                  currentQ.multiSelect ? 'rounded-[4px]' : 'rounded-full'
                } ${
                  isCustomOn
                    ? 'bg-[#38bdf8] border-[#38bdf8] text-zinc-950'
                    : 'border-white/25 bg-black/20 text-transparent'
                }`}
              >
                {isCustomOn && <span className="w-1.5 h-1.5 rounded-full bg-zinc-950" />}
              </span>
              <span className="text-xs font-medium">Other (custom answer)</span>
            </button>
            {isCustomOn && (
              <input
                type="text"
                autoFocus
                value={currentCustomText}
                onChange={(e) => setCustomTexts((prev) => ({ ...prev, [currentQ.id]: e.target.value }))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && allAnswered) {
                    e.preventDefault();
                    handleSubmitAll();
                  }
                }}
                placeholder="Type your preference..."
                className="w-full bg-black/30 border border-white/[0.12] focus:border-[#38bdf8]/60 rounded-lg px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500 outline-none select-text"
              />
            )}
          </div>
        )}
      </div>

      {/* Footer actions */}
      <div className="flex items-center justify-between gap-2 pt-0.5">
        <button
          type="button"
          onClick={() => onDismiss(prompt.questionId)}
          className="px-3 py-1.5 rounded-lg text-[11.5px] font-medium bg-white/[0.05] hover:bg-white/[0.1] text-zinc-300 hover:text-white border border-white/[0.08] transition-colors cursor-pointer"
        >
          Skip
        </button>

        <div className="flex items-center gap-2">
          {questions.length > 1 && activeIdx < questions.length - 1 && (
            <button
              type="button"
              onClick={() => setActiveIdx((i) => Math.min(questions.length - 1, i + 1))}
              className="px-3 py-1.5 rounded-lg text-[11.5px] font-medium bg-white/[0.06] hover:bg-white/[0.12] text-zinc-200 border border-white/[0.1] transition-colors cursor-pointer"
            >
              Next
            </button>
          )}
          <button
            type="button"
            disabled={!allAnswered}
            onClick={handleSubmitAll}
            className="px-3.5 py-1.5 rounded-lg text-[11.5px] font-semibold bg-white hover:bg-zinc-200 disabled:opacity-40 disabled:cursor-not-allowed text-zinc-950 shadow-sm transition-colors inline-flex items-center gap-1.5 cursor-pointer"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="20 6 9 17 4 12" />
            </svg>
            Submit{questions.length > 1 ? ` (${questions.filter((q) => hasAnswerForQuestion(q.id)).length}/${questions.length})` : ''}
          </button>
        </div>
      </div>
    </div>
  );
}
