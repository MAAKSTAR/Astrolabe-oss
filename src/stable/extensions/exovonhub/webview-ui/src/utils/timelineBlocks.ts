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
