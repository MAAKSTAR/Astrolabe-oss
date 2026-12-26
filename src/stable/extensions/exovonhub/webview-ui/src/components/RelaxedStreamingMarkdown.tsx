import React from 'react';
import ReactMarkdown from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import rehypeRaw from 'rehype-raw';
import remarkGfm from 'remark-gfm';
import type { VsCodeApi } from '../types';
import { safeMarkdownUrlTransform } from './chatMediaHelpers';
import { buildMarkdownComponents, renderSafeMarkdownLink } from './markdownComponents';
import {
  computeBufferedRevealEnd,
  splitStreamingRevealUnits,
  type StreamingUnitKind,
} from '../utils/markdownBlocks';

export { renderSafeMarkdownLink };

const REVEAL_BEAT_MS = 110;

interface MemoBlockProps {
  text: string;
  kind: StreamingUnitKind;
  isProseContinuation: boolean;
  isFirst: boolean;
  components: ReturnType<typeof buildMarkdownComponents>;
}

const MemoMarkdownBlock = React.memo(function MemoMarkdownBlock({
  text,
  kind,
  isProseContinuation,
  isFirst,
  components,
}: MemoBlockProps) {
  const [swept, setSwept] = React.useState(false);
  React.useEffect(() => {
    const t = setTimeout(() => setSwept(true), 520);
    return () => clearTimeout(t);
  }, []);
  const spacingClass = isFirst
    ? 'mt-0'
    : isProseContinuation
      ? kind === 'list-item' ? 'mt-1.5' : 'mt-0'
      : kind === 'heading' ? 'mt-4' : 'mt-3';
  const tightClass = kind === 'prose'
    ? '[&_p]:mb-0'
    : kind === 'list-item' ? '[&_ul]:my-0 [&_ol]:my-0' : '';

  return (
    <div
      onAnimationEnd={() => setSwept(true)}
      className={`${swept ? '' : 'astrolabe-diagonal-sweep '}[&>*:first-child]:mt-0 [&>*:last-child]:mb-0 ${spacingClass} ${tightClass}`}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeRaw, rehypeHighlight]}
        urlTransform={safeMarkdownUrlTransform}
        components={components as any}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});

export function RelaxedStreamingMarkdown({
  content,
  chatEndRef,
  disableAnimation,
  vscodeApi,
  onSelectLink,
}: {
  content: string;
  chatEndRef?: React.RefObject<HTMLDivElement | null>;
  disableAnimation?: boolean;
  vscodeApi?: VsCodeApi;
  onSelectLink?: (url: string, e: React.MouseEvent) => void;
}) {
  const skipAnimationOnMount = React.useRef(Boolean(disableAnimation));
  const shouldAnimate = !skipAnimationOnMount.current;
  const [displayed, setDisplayed] = React.useState(shouldAnimate ? '' : content);
  const indexRef = React.useRef(shouldAnimate ? 0 : content.length);
  const contentRef = React.useRef(content);
  const disableAnimationRef = React.useRef(Boolean(disableAnimation));
  const lastRevealAtRef = React.useRef(Date.now());
  const chatEndRefRef = React.useRef(chatEndRef);
  const timerRef = React.useRef<ReturnType<typeof setInterval> | null>(null);

  contentRef.current = content;
  disableAnimationRef.current = Boolean(disableAnimation);
  chatEndRefRef.current = chatEndRef;

  const components = React.useMemo(
    () => buildMarkdownComponents(vscodeApi, onSelectLink),
    [vscodeApi, onSelectLink],
  );

  React.useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  React.useEffect(() => {
    if (!shouldAnimate) {
      if (timerRef.current !== null) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
      setDisplayed(content);
      indexRef.current = content.length;
      return;
    }

    if (content.length < indexRef.current) {
      indexRef.current = content.length;
      setDisplayed(content);
    }
    if (indexRef.current >= content.length) {
      setDisplayed(content);
      return;
    }

    const stepReveal = () => {
      const target = contentRef.current;
      const now = Date.now();
      if (indexRef.current < target.length) {
        const nextIdx = computeBufferedRevealEnd(indexRef.current, target.length, target, {
          elapsedMs: now - lastRevealAtRef.current,
          isDraining: disableAnimationRef.current,
        });
        if (nextIdx > indexRef.current) {
          indexRef.current = nextIdx;
          lastRevealAtRef.current = now;
          setDisplayed(target.slice(0, nextIdx));
          chatEndRefRef.current?.current?.scrollIntoView({ behavior: 'auto' });
        }
      }
      if (indexRef.current >= contentRef.current.length && timerRef.current !== null) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
    };

    if (indexRef.current === 0 || (timerRef.current === null && Date.now() - lastRevealAtRef.current >= 100)) {
      stepReveal();
    }
    if (indexRef.current < content.length && timerRef.current === null) {
      timerRef.current = setInterval(stepReveal, REVEAL_BEAT_MS);
    }
  }, [content, shouldAnimate, disableAnimation]);

  const units = React.useMemo(
    () => (shouldAnimate ? splitStreamingRevealUnits(displayed) : []),
    [shouldAnimate, displayed],
  );

  if (!shouldAnimate) {
    return (
      <div className="text-zinc-200">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          rehypePlugins={[rehypeRaw, rehypeHighlight]}
          urlTransform={safeMarkdownUrlTransform}
          components={components as any}
        >
          {content}
        </ReactMarkdown>
      </div>
    );
  }

  return (
    <div className="text-zinc-200">
      {units.map((unit, idx) => (
        <MemoMarkdownBlock
          key={idx}
          text={unit.text}
          kind={unit.kind}
          isProseContinuation={unit.isProseContinuation}
          isFirst={idx === 0}
          components={components}
        />
      ))}
    </div>
  );
}
