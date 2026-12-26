import React from 'react';
import type { VsCodeApi } from '../types';

export function renderSafeMarkdownLink(
  href: string | undefined,
  children: React.ReactNode,
  vscodeApi?: VsCodeApi,
  onSelectLink?: (url: string, e: React.MouseEvent) => void,
) {
  const trigger = (e: React.MouseEvent | React.KeyboardEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if ('nativeEvent' in e && typeof (e.nativeEvent as Event).stopImmediatePropagation === 'function') {
      (e.nativeEvent as Event).stopImmediatePropagation();
    }
    if (!href) return;
    if (href.startsWith('http://') || href.startsWith('https://')) {
      if (onSelectLink && 'clientX' in e) {
        onSelectLink(href, e);
      } else if (onSelectLink) {
        const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
        onSelectLink(href, { clientX: rect.left, clientY: rect.bottom } as unknown as React.MouseEvent);
      } else {
        vscodeApi?.postMessage({ command: 'openBrowserPreview', url: href });
      }
    } else {
      vscodeApi?.postMessage({ command: 'openFile', path: href });
    }
  };

  return (
    <span
      role="link"
      tabIndex={0}
      data-href={href}
      title={href}
      onClick={trigger}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') trigger(e);
      }}
      className="text-zinc-200 hover:text-white underline underline-offset-2 decoration-zinc-500 hover:decoration-zinc-300 cursor-pointer transition-colors"
    >
      {children}
    </span>
  );
}

export function buildMarkdownComponents(
  vscodeApi?: VsCodeApi,
  onSelectLink?: (url: string, e: React.MouseEvent) => void,
) {
  return {
    img: ({ src, alt, ...props }: React.ComponentPropsWithoutRef<'img'>) => {
      if (!src) return null;
      return (
        <img
          src={src}
          alt={alt || 'Generated image'}
          className="w-full max-w-md rounded-2xl border border-white/10 shadow-xl object-contain my-2 bg-zinc-950/60"
          onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }}
          {...props}
        />
      );
    },
    h1: ({ children }: { children?: React.ReactNode }) => <h1 className="text-[20px] font-bold text-white mt-5 mb-2.5 pb-2 border-b border-white/10">{children}</h1>,
    h2: ({ children }: { children?: React.ReactNode }) => <h2 className="text-[17.5px] font-bold text-white mt-4 mb-2 pb-1 border-b border-white/5">{children}</h2>,
    h3: ({ children }: { children?: React.ReactNode }) => <h3 className="text-[16px] font-semibold text-zinc-100 mt-3.5 mb-1.5">{children}</h3>,
    h4: ({ children }: { children?: React.ReactNode }) => <h4 className="text-[15px] font-semibold text-zinc-200 mt-3 mb-1">{children}</h4>,
    p: ({ children }: { children?: React.ReactNode }) => <p className="text-[15px] leading-[1.6] mb-3 last:mb-0 text-zinc-200 font-sans">{children}</p>,
    ul: ({ children }: { children?: React.ReactNode }) => <ul className="list-disc list-inside space-y-1.5 my-2.5 text-[15px] text-zinc-200 pl-1 leading-[1.6]">{children}</ul>,
    ol: ({ children, start }: React.ComponentPropsWithoutRef<'ol'>) => (
      <ol start={start} className="list-decimal list-inside space-y-1.5 my-2.5 text-[15px] text-zinc-200 pl-1 leading-[1.6]">{children}</ol>
    ),
    li: ({ children }: { children?: React.ReactNode }) => <li className="text-[15px] leading-[1.6] text-zinc-200">{children}</li>,
    blockquote: ({ children }: { children?: React.ReactNode }) => <blockquote className="my-3 border-l-2 border-white/25 bg-zinc-900/60 py-2 px-3.5 rounded-r-lg text-zinc-300 text-[14.5px] leading-relaxed italic">{children}</blockquote>,
    table: ({ children }: { children?: React.ReactNode }) => (
      <div className="my-3 overflow-x-auto rounded-xl border border-white/10 bg-zinc-950/60">
        <table className="w-full text-left text-[13.5px] border-collapse font-sans">{children}</table>
      </div>
    ),
    thead: ({ children }: { children?: React.ReactNode }) => <thead className="bg-zinc-900 border-b border-white/10 text-zinc-200 font-semibold uppercase text-xs tracking-wider">{children}</thead>,
    tbody: ({ children }: { children?: React.ReactNode }) => <tbody className="divide-y divide-white/5 text-zinc-300">{children}</tbody>,
    tr: ({ children }: { children?: React.ReactNode }) => <tr className="hover:bg-white/5 transition-colors">{children}</tr>,
    th: ({ children }: { children?: React.ReactNode }) => <th className="px-3.5 py-2.5 font-medium">{children}</th>,
    td: ({ children }: { children?: React.ReactNode }) => <td className="px-3.5 py-2.5 text-zinc-200">{children}</td>,
    hr: () => <hr className="my-4 border-white/10" />,
    a: ({ href, children }: { href?: string; children?: React.ReactNode }) => renderSafeMarkdownLink(href, children, vscodeApi, onSelectLink),
    code({ inline, className, children, ...props }: React.ComponentPropsWithoutRef<'code'> & { inline?: boolean; node?: unknown }) {
      const match = /language-(\w+)/.exec(className || '');
      if (!inline && match) {
        return (
          <div className="relative group mt-3 mb-3 border border-zinc-800 rounded-xl overflow-hidden bg-zinc-950">
            <div className="flex items-center justify-between bg-zinc-900 border-b border-zinc-800 px-3.5 py-2 select-none">
              <span className="text-[12px] font-mono text-zinc-400 uppercase tracking-wider">{match[1]}</span>
              <button
                onClick={(e) => {
                  navigator.clipboard.writeText(String(children).replace(/\n$/, ''));
                  const btn = e.currentTarget;
                  btn.textContent = 'Copied!';
                  setTimeout(() => (btn.textContent = 'Copy'), 2000);
                }}
                className="text-[11.5px] text-zinc-400 hover:text-zinc-200 font-mono transition-colors cursor-pointer px-2 py-0.5 rounded hover:bg-white/5"
              >
                Copy
              </button>
            </div>
            <div className="p-3.5 overflow-x-auto scrollbar-thin text-[13px] font-mono leading-relaxed text-zinc-200">
              <code className={className} {...props}>{children}</code>
            </div>
          </div>
        );
      }
      const rawText = String(children).trim();
      const isFilePath =
        rawText.length > 2 &&
        (/\.(md|markdown|ts|tsx|js|jsx|json|py|html|css|scss|yaml|yml|rs|go|c|cpp|h|java|png|jpe?g|gif|svg|webp|sh|bash)$/i.test(rawText) ||
          rawText.startsWith('docs/') ||
          rawText.startsWith('./') ||
          rawText.startsWith('/'));

      if (isFilePath) {
        return (
          <code
            onClick={() => vscodeApi?.postMessage({ command: 'openFile', path: rawText })}
            title={`Click to open ${rawText}`}
            className="bg-white/[0.06] hover:bg-white/[0.11] text-zinc-200 hover:text-white px-1.5 py-0.5 rounded font-mono text-[12.5px] cursor-pointer transition-colors inline-block underline decoration-white/25 hover:decoration-white/50 underline-offset-2"
            {...props}
          >
            {children}
          </code>
        );
      }
      return (
        <code className="bg-white/[0.06] px-1.5 py-0.5 rounded text-zinc-200 font-mono text-[12.5px] font-normal" {...props}>
          {children}
        </code>
      );
    },
  };
}
