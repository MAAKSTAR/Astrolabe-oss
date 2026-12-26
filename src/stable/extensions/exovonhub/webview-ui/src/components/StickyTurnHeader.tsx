import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

export interface StickyTurnHeaderProps {
  promptContent: ReactNode;
}

const COLLAPSED_MAX_PX = 82; // ~3.5–4 lines of prompt text

/**
 * Soft-pinned (sticky) user prompt header matching Astrolabe's neutral card surface.
 * Automatically collapses prompts >3–4 lines with a subtle fade (click to expand/collapse).
 */
export function StickyTurnHeader({ promptContent }: StickyTurnHeaderProps) {
  const contentRef = useRef<HTMLDivElement | null>(null);
  const [isOverflowing, setIsOverflowing] = useState(false);
  const [expanded, setExpanded] = useState(false);

  useLayoutEffect(() => {
    const el = contentRef.current;
    if (!el) return;
    const measure = () => {
      setIsOverflowing(el.scrollHeight > COLLAPSED_MAX_PX + 6);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [promptContent]);

  const showCollapsedFade = isOverflowing && !expanded;

  return (
    <div className="sticky top-0 z-20 -mx-2 px-2 pt-2">
      {/* Opaque sidebar background strictly inside the card silhouette prevents text bleed without a black apron underneath */}
      <div className="rounded-xl bg-[var(--vscode-sideBar-background,#181818)]">
        <div className="rounded-xl bg-white/[0.025] border border-white/[0.08] overflow-hidden">
          <div className="relative">
            <div
              ref={contentRef}
              className={`px-3.5 py-2.5 text-[14px] leading-[1.55] font-sans text-zinc-100 select-text ${
                expanded
                  ? 'max-h-[42vh] overflow-y-auto astrolabe-card-scroll'
                  : isOverflowing
                    ? 'max-h-[82px] overflow-hidden'
                    : ''
              }`}
            >
              {promptContent}
            </div>

            {showCollapsedFade && (
              <button
                type="button"
                onClick={() => setExpanded(true)}
                aria-label="Expand prompt"
                className="absolute inset-x-0 bottom-0 h-11 flex items-end justify-center pb-1 cursor-pointer group bg-gradient-to-t from-[var(--vscode-sideBar-background,#181818)] via-[var(--vscode-sideBar-background,#181818)]/90 to-transparent"
              >
                <span className="text-[10.5px] font-medium text-zinc-400 group-hover:text-zinc-100 transition-colors px-2 py-0.5 rounded-full">
                  Show more
                </span>
              </button>
            )}

            {isOverflowing && expanded && (
              <div className="flex justify-center pb-1.5 pt-0.5 border-t border-white/[0.06]">
                <button
                  type="button"
                  onClick={() => setExpanded(false)}
                  aria-label="Collapse prompt"
                  className="text-[10.5px] font-medium text-zinc-400 hover:text-zinc-100 transition-colors cursor-pointer px-2 py-0.5"
                >
                  Show less
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
