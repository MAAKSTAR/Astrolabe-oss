import type { TimelineEvent } from '../types';

export type TimelineRenderBlock =
  | { kind: 'steps'; items: TimelineEvent[] }
  | { kind: 'text'; id: string; content: string; isLastText: boolean };

/**
 * Partitions a message timeline into alternating step-card groups (think/tool/log)
 * and raw-canvas text segments so Thought -> Text -> Tool -> Text renders in exact order.
 */
export function partitionTimelineIntoBlocks(timeline?: TimelineEvent[]): TimelineRenderBlock[] {
  if (!timeline || timeline.length === 0) return [];

  const blocks: TimelineRenderBlock[] = [];
  let currentSteps: TimelineEvent[] = [];

  const flushSteps = () => {
    if (currentSteps.length > 0) {
      blocks.push({ kind: 'steps', items: currentSteps });
      currentSteps = [];
    }
  };

  for (const item of timeline) {
    if (item.type === 'text') {
      const content = String(item.content || '');
      if (!content.trim()) continue;
      flushSteps();
      blocks.push({ kind: 'text', id: item.id, content, isLastText: false });
    } else {
      currentSteps.push(item);
    }
  }
  flushSteps();

  for (let i = blocks.length - 1; i >= 0; i--) {
    if (blocks[i].kind === 'text') {
      blocks[i] = { ...(blocks[i] as Extract<TimelineRenderBlock, { kind: 'text' }>), isLastText: true };
      break;
    }
  }

  return blocks;
}

const STREAM_THOUGHT_PATTERNS: RegExp[] = [
  /<\|?(?:thought|think|reasoning|reason|thinking)(?:\s*\|?>|(?=[ \t]+\S|\r?\n|$))[\s\S]*?(?:<\/(?:thought|think|reasoning|reason|thinking|channel)\s*\|?>|<\|?end_of_thought\|?>|<\|?end_thinking\|?>|<\|?channel\|?>|<channel\|>|<\|?channel>(?:final|model)(?:<\|message\|>)?|$)/gi,
  /<\|?channel\|?>(?:thought|analysis|thinking)[\s\S]*?(?:<\/channel\s*\|?>|<\|?channel\|?>|<channel\|>|<\|?channel>(?:final|model)(?:<\|message\|>)?|$)/gi,
];

/**
 * Strips any leaked LLM thought/channel markup (including malformed `<thought ...`
 * openers missing `>`) before rendering chat text in the webview.
 */
export function stripLeakedThoughtMarkup(rawText: string, trimEdges = true): string {
  let cleaned = rawText || '';
  for (const pattern of STREAM_THOUGHT_PATTERNS) {
    cleaned = cleaned.replace(pattern, '');
  }
  cleaned = cleaned
    .replace(/<\|?channel\|?>(?:thought|analysis|thinking|final|model)(?:<\|message\|>)?/gi, '')
    .replace(/<channel\|thought>/gi, '')
    .replace(/<\|?(?:thought|think|reasoning|reason|thinking)(?:\s*\|?>|(?=[ \t]+\S|\r?\n|$))/gi, '')
    .replace(/<\/(?:thought|think|reasoning|reason|thinking|channel)\s*\|?>/gi, '')
    .replace(/<\|?(?:start_of_thought|begin_of_thought|end_of_thought|start_thinking|end_thinking)\|?>/gi, '')
    .replace(/<channel\|>/gi, '')
    .replace(/<\|?channel\|?>/gi, '');
  return trimEdges ? cleaned.trim() : cleaned;
}

/**
 * Strips only LLM reasoning/channel delimiter tokens inside a Thinking block,
 * preserving HTML, JSX, SVG, and XML tags when a model thinks about code.
 */
export function stripThoughtWrapperMarkup(rawText: string): string {
  if (!rawText) return '';
  return rawText
    .replace(/<\|?channel\|?>(?:thought|analysis|thinking|final|model)(?:<\|message\|>)?/gi, '')
    .replace(/<channel\|thought>/gi, '')
    .replace(/<\/?(?:thought|think|reasoning|reason|thinking|channel)(?:\s*\|?>|(?=[ \t]+\S|\r?\n|$))/gi, '')
    .replace(/<\|(?:thought|think|reasoning|reason|thinking)\|?>/gi, '')
    .replace(/<\|?(?:start_of_thought|begin_of_thought|end_of_thought|start_thinking|end_thinking)\|?>/gi, '')
    .replace(/<channel\|>/gi, '')
    .replace(/<\|?channel\|?>/gi, '')
    .trim();
}
