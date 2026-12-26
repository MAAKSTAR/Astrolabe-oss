import React, { useEffect, useRef, useState } from 'react';
import type { ContextFileItem } from '../utils/dragDropContext';

export interface QueuedPromptItem {
  id: string;
  promptText: string;
  images: string[];
  contextFiles: ContextFileItem[];
  skills: string[];
  createdAt: number;
}

interface QueuedMessagesBarProps {
  queuedMessages: QueuedPromptItem[];
  onEdit?: (id: string, newText: string) => void;
  onRemove: (id: string) => void;
  onClearAll: () => void;
}

export const QueuedMessagesBar: React.FC<QueuedMessagesBarProps> = ({
  queuedMessages,
  onEdit,
  onRemove,
  onClearAll,
}) => {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftText, setDraftText] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (editingId && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [editingId]);

  if (!queuedMessages || queuedMessages.length === 0) return null;

  const startEdit = (item: QueuedPromptItem) => {
    if (!onEdit) return;
    setEditingId(item.id);
    setDraftText(item.promptText);
  };

  const commitEdit = () => {
    if (!editingId) return;
    const trimmed = draftText.trim();
    if (trimmed && onEdit) {
      onEdit(editingId, trimmed);
    }
    setEditingId(null);
    setDraftText('');
  };

  const cancelEdit = () => {
    setEditingId(null);
    setDraftText('');
  };

  return (
    <div className="mb-1.5 pb-1.5 border-b border-white/[0.06]">
      <div className="mb-1 flex items-center justify-between px-1 text-[10.5px] font-mono text-zinc-500 select-none">
        <span>Queued ({queuedMessages.length})</span>
        {queuedMessages.length > 1 && (
          <button
            type="button"
            onClick={onClearAll}
            className="text-zinc-500 hover:text-zinc-200 transition-colors cursor-pointer"
          >
            Clear
          </button>
        )}
      </div>
      <div className="space-y-0.5 max-h-28 overflow-y-auto scrollbar-thin">
        {queuedMessages.map((item, idx) => {
          const isEditing = editingId === item.id;
          return (
            <div
              key={item.id}
              className="group flex items-center gap-2 rounded-lg px-1.5 py-1 hover:bg-white/[0.04] text-xs text-zinc-300 transition-colors"
            >
              <span className="shrink-0 font-mono text-[10.5px] text-zinc-500 tabular-nums">
                {idx + 1}.
              </span>

              {isEditing ? (
                <>
                  <input
                    ref={inputRef}
                    type="text"
                    value={draftText}
                    onChange={(e) => setDraftText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        commitEdit();
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        cancelEdit();
                      }
                    }}
                    className="min-w-0 flex-1 rounded bg-white/[0.06] border border-white/[0.14] px-2 py-0.5 text-xs text-zinc-100 outline-none focus:border-white/[0.28]"
                    aria-label="Edit queued message"
                  />
                  <button
                    type="button"
                    onClick={commitEdit}
                    aria-label="Save queued message"
                    title="Save (Enter)"
                    className="shrink-0 rounded p-0.5 text-emerald-400 hover:bg-white/[0.08] transition-colors cursor-pointer"
                  >
                    <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="20 6 9 17 4 12" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    onClick={cancelEdit}
                    aria-label="Cancel editing queued message"
                    title="Cancel (Esc)"
                    className="shrink-0 rounded px-1 text-zinc-500 hover:text-zinc-200 hover:bg-white/[0.06] transition-colors cursor-pointer leading-none"
                  >
                    ×
                  </button>
                </>
              ) : (
                <>
                  <span
                    className="min-w-0 flex-1 truncate cursor-text"
                    onDoubleClick={() => startEdit(item)}
                    title={onEdit ? 'Double-click to edit' : item.promptText}
                  >
                    {item.promptText}
                  </span>
                  {(item.contextFiles.length > 0 || item.skills.length > 0 || item.images.length > 0) && (
                    <span className="shrink-0 font-mono text-[10px] text-zinc-500">
                      {[
                        item.skills.length > 0 ? `${item.skills.length} skill` : '',
                        item.contextFiles.length > 0 ? `${item.contextFiles.length} file` : '',
                        item.images.length > 0 ? `${item.images.length} img` : '',
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  )}
                  {onEdit && (
                    <button
                      type="button"
                      aria-label="Edit queued message"
                      onClick={() => startEdit(item)}
                      className="shrink-0 rounded p-0.5 text-zinc-500 hover:text-zinc-200 hover:bg-white/[0.06] opacity-70 group-hover:opacity-100 transition-all cursor-pointer"
                      title="Edit queued message"
                    >
                      <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                        <path d="M12 20h9" />
                        <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
                      </svg>
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label="Remove queued message"
                    onClick={() => onRemove(item.id)}
                    className="shrink-0 rounded px-1 text-zinc-500 hover:text-zinc-200 hover:bg-white/[0.06] transition-colors cursor-pointer leading-none"
                    title="Remove from queue"
                  >
                    ×
                  </button>
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
