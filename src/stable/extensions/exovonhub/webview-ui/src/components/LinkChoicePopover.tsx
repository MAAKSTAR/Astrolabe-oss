import React from 'react';

export interface LinkChoicePopoverProps {
  linkMenu: { url: string; x: number; y: number } | null;
  onClose: () => void;
  onOpenInternal: (url: string) => void;
  onOpenExternal: (url: string) => void;
}

export function LinkChoicePopover({
  linkMenu,
  onClose,
  onOpenInternal,
  onOpenExternal,
}: LinkChoicePopoverProps) {
  const menuRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!linkMenu) return;
    const isInsideMenu = (target: EventTarget | null) =>
      Boolean(menuRef.current && target instanceof Node && menuRef.current.contains(target));

    const onPointerOrMouseDown = (e: Event) => {
      if (!isInsideMenu(e.target)) {
        onClose();
      }
    };
    const onScrollOrWheel = (e: Event) => {
      if (!isInsideMenu(e.target)) {
        onClose();
      }
    };
    const onDismiss = () => onClose();

    window.addEventListener('pointerdown', onPointerOrMouseDown, true);
    window.addEventListener('mousedown', onPointerOrMouseDown, true);
    window.addEventListener('scroll', onScrollOrWheel, true);
    window.addEventListener('wheel', onScrollOrWheel, { capture: true, passive: true });
    window.addEventListener('touchmove', onScrollOrWheel, { capture: true, passive: true });
    window.addEventListener('keydown', onDismiss, true);
    window.addEventListener('blur', onDismiss);
    window.addEventListener('resize', onDismiss);
    return () => {
      window.removeEventListener('pointerdown', onPointerOrMouseDown, true);
      window.removeEventListener('mousedown', onPointerOrMouseDown, true);
      window.removeEventListener('scroll', onScrollOrWheel, true);
      window.removeEventListener('wheel', onScrollOrWheel, true);
      window.removeEventListener('touchmove', onScrollOrWheel, true);
      window.removeEventListener('keydown', onDismiss, true);
      window.removeEventListener('blur', onDismiss);
      window.removeEventListener('resize', onDismiss);
    };
  }, [linkMenu, onClose]);

  if (!linkMenu) return null;

  const menuWidth = 160;
  const menuHeight = 76;
  const maxX = typeof window !== 'undefined' ? Math.max(8, window.innerWidth - menuWidth - 8) : linkMenu.x;
  const maxY = typeof window !== 'undefined' ? Math.max(8, window.innerHeight - menuHeight - 8) : linkMenu.y;
  const left = Math.min(Math.max(8, linkMenu.x), maxX);
  const top = Math.min(Math.max(8, linkMenu.y), maxY);

  return (
    <div
      ref={menuRef}
      style={{ left, top }}
      className="fixed bg-[#141416]/80 backdrop-blur-md border border-white/[0.08] rounded-lg p-1 shadow-xl w-fit min-w-[152px] z-50 text-zinc-100"
    >
      <button
        type="button"
        onClick={() => {
          onOpenInternal(linkMenu.url);
          onClose();
        }}
        className="px-2 py-1 rounded-md flex items-center gap-2 w-full text-[11.5px] font-medium text-zinc-300 hover:text-white hover:bg-white/[0.06] transition-colors text-left cursor-pointer"
      >
        <svg className="w-3 h-3 text-zinc-400 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6}>
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="M3 9h18" />
        </svg>
        <span>Internal Browser</span>
      </button>
      <button
        type="button"
        onClick={() => {
          onOpenExternal(linkMenu.url);
          onClose();
        }}
        className="px-2 py-1 rounded-md flex items-center gap-2 w-full text-[11.5px] font-medium text-zinc-300 hover:text-white hover:bg-white/[0.06] transition-colors text-left cursor-pointer"
      >
        <svg className="w-3 h-3 text-zinc-400 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
        </svg>
        <span>External Browser</span>
      </button>
    </div>
  );
}
