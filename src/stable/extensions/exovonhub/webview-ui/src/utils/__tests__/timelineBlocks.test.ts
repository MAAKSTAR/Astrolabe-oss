import { describe, expect, it } from 'vitest';
import {
  partitionTimelineIntoBlocks,
  stripLeakedThoughtMarkup,
  stripThoughtWrapperMarkup,
} from '../timelineBlocks';
import type { TimelineEvent } from '../../types';

describe('partitionTimelineIntoBlocks', () => {
  it('interleaves Thought -> Text -> Tool -> Text chronologically', () => {
    const timeline: TimelineEvent[] = [
      { id: 't1', type: 'think', status: 'success', content: 'Checking workspace...' },
      { id: 'txt1', type: 'text', status: 'success', content: 'Let me inspect the directory first.' },
      { id: 'tool1', type: 'tool', status: 'success', toolName: 'listDir', content: '{"relativePath":"."}' },
      { id: 'tool2', type: 'tool', status: 'success', toolName: 'viewFile', content: '{"relativePath":"package.json"}' },
      { id: 'txt2', type: 'text', status: 'success', content: 'Here is what I found in package.json.' },
    ];

    const blocks = partitionTimelineIntoBlocks(timeline);
    expect(blocks).toHaveLength(4);
    expect(blocks[0]).toMatchObject({ kind: 'steps', items: [timeline[0]] });
    expect(blocks[1]).toMatchObject({
      kind: 'text',
      id: 'txt1',
      content: 'Let me inspect the directory first.',
      isLastText: false,
    });
    expect(blocks[2]).toMatchObject({ kind: 'steps', items: [timeline[2], timeline[3]] });
    expect(blocks[3]).toMatchObject({
      kind: 'text',
      id: 'txt2',
      content: 'Here is what I found in package.json.',
      isLastText: true,
    });
  });

  it('skips whitespace-only text segments and returns steps-only for legacy timelines', () => {
    const legacy: TimelineEvent[] = [
      { id: 't1', type: 'think', status: 'success', content: 'Plan' },
      { id: 'txt-empty', type: 'text', status: 'success', content: '   \n  ' },
      { id: 'tool1', type: 'tool', status: 'success', toolName: 'searchWeb', content: '{}' },
    ];
    const blocks = partitionTimelineIntoBlocks(legacy);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].kind).toBe('steps');
    if (blocks[0].kind === 'steps') {
      expect(blocks[0].items).toHaveLength(2);
    }
  });
});

describe('stripLeakedThoughtMarkup', () => {
  it('removes malformed <thought and Gemma channel thought leaks while preserving real answer', () => {
    expect(stripLeakedThoughtMarkup('<thought I will create horse_desert.html')).toBe('');
    expect(stripLeakedThoughtMarkup('<|channel>thought\nPlan<channel|>  Ready!')).toBe('Ready!');
    expect(stripLeakedThoughtMarkup(' <thoughtful> world', false)).toBe(' <thoughtful> world');
  });
});

describe('stripThoughtWrapperMarkup', () => {
  it('preserves HTML, CSS, SVG, and script tags when thinking about code while stripping thought delimiters', () => {
    const raw = [
      '<thought>',
      'Let me think about the structure:',
      '```html',
      '<!DOCTYPE html>',
      '<html>',
      '<head><style>body { color: cyan; }</style></head>',
      '<body><div id="app"><svg><circle cx="10" cy="10" r="5" /></svg></div><script>console.log(1)</script></body>',
      '</html>',
      '```',
      '</thought>',
    ].join('\n');

    const cleaned = stripThoughtWrapperMarkup(raw);
    expect(cleaned).not.toContain('<thought>');
    expect(cleaned).not.toContain('</thought>');
    expect(cleaned).toContain('<!DOCTYPE html>');
    expect(cleaned).toContain('<head><style>body { color: cyan; }</style></head>');
    expect(cleaned).toContain('<div id="app"><svg><circle cx="10" cy="10" r="5" /></svg></div>');
    expect(cleaned).toContain('<script>console.log(1)</script>');
  });
});
