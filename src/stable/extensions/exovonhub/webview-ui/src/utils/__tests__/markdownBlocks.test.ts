import { describe, expect, it } from 'vitest';
import {
  computeBufferedRevealEnd,
  computeRelaxedRevealEnd,
  splitStreamingMarkdownBlocks,
  splitStreamingRevealUnits,
} from '../markdownBlocks';

describe('markdownBlocks', () => {
  it('keeps fenced code blocks, stanzas, and lists intact while splitting headings and blank lines', () => {
    const md = [
      '# Overview',
      '',
      'Line one of stanza.',
      'Line two of stanza.',
      'Line three of stanza.',
      'Line four completes stanza.',
      '',
      '```ts',
      'const a = 1;',
      '',
      'const b = 2;',
      '```',
      '',
      '- item 1',
      '- item 2',
    ].join('\n');

    const blocks = splitStreamingMarkdownBlocks(md);
    expect(blocks).toEqual([
      '# Overview',
      'Line one of stanza.\nLine two of stanza.\nLine three of stanza.\nLine four completes stanza.',
      '```ts\nconst a = 1;\n\nconst b = 2;\n```',
      '- item 1\n- item 2',
    ]);
  });

  it('advances reveal cursor smoothly without starving or tearing mid-word', () => {
    const text = 'Hello world this is a relaxed streaming sentence with clean word snaps.';
    const step1 = computeRelaxedRevealEnd(0, text.length, text);
    expect(step1).toBeGreaterThan(10);
    expect(step1).toBeLessThanOrEqual(text.length);
    expect(text[step1 - 1]).toBe(' ');

    let cur = step1;
    for (let i = 0; i < 20 && cur < text.length; i++) {
      cur = computeRelaxedRevealEnd(cur, text.length, text);
    }
    expect(cur).toBe(text.length);
  });

  it('buffers short partial tokens during live streaming until a line break, wrap threshold, or idle flush', () => {
    const partial = 'Sure, let me check that';
    expect(computeBufferedRevealEnd(0, partial.length, partial, { elapsedMs: 45 })).toBe(0);
    expect(computeBufferedRevealEnd(0, partial.length, partial, { elapsedMs: 110 })).toBe(0);

    // Idle flush (~220ms) releases buffered partial token so slow streams never feel stuck
    expect(computeBufferedRevealEnd(0, partial.length, partial, { elapsedMs: 220 })).toBe(partial.length);

    // Once a newline completes, advances cleanly to the line boundary and holds the trailing partial token
    const withNewline = 'Sure, let me check that.\nNext ';
    const afterLine = computeBufferedRevealEnd(0, withNewline.length, withNewline, { elapsedMs: 50 });
    expect(withNewline.slice(0, afterLine)).toBe('Sure, let me check that.\n');
    expect(computeBufferedRevealEnd(afterLine, withNewline.length, withNewline, { elapsedMs: 110 })).toBe(afterLine);
  });

  it('reveals long unwrapped prose in ~80-char word-wrapped phrases and drains calmly when finishing', () => {
    const longProse =
      'Calm streaming buffers incoming tokens until either a full line break arrives or roughly eighty characters accumulate cleanly.';
    const firstWrap = computeBufferedRevealEnd(0, longProse.length, longProse, { elapsedMs: 60 });
    expect(firstWrap).toBeGreaterThanOrEqual(60);
    expect(firstWrap).toBeLessThanOrEqual(81);
    expect(longProse[firstWrap - 1]).toBe(' ');

    // Tail (< 80 chars, no newline) stays buffered before idle timeout, then drains calmly on finish
    expect(computeBufferedRevealEnd(firstWrap, longProse.length, longProse, { elapsedMs: 110 })).toBe(firstWrap);
    expect(computeBufferedRevealEnd(firstWrap, longProse.length, longProse, { elapsedMs: 110, isDraining: true })).toBe(
      longProse.length,
    );

    // Multi-line backlog drains line-by-line rather than jumping abruptly
    const multiLine = 'Line one.\nLine two.\nLine three.\nLine four.\n';
    const drain1 = computeBufferedRevealEnd(0, multiLine.length, multiLine, { elapsedMs: 110, isDraining: true });
    expect(multiLine.slice(0, drain1)).toBe('Line one.\n');
    const drain2 = computeBufferedRevealEnd(drain1, multiLine.length, multiLine, { elapsedMs: 110, isDraining: true });
    expect(multiLine.slice(0, drain2)).toBe('Line one.\nLine two.\n');
  });

  it('splits prose into line units while preserving fences, tables, headings, and inline spans', () => {
    const md = [
      '# Summary',
      '',
      'First line of a paragraph that continues past eighty characters and wraps cleanly around **bold phrase** without splitting it.',
      'Second explicit line in same paragraph.',
      '',
      '| Col A | Col B |',
      '| --- | --- |',
      '| 1 | 2 |',
      '',
      '```ts',
      'const value = 42;',
      'console.log(value);',
      '```',
      '',
      '- Item one',
      '  continuation detail',
      '- Item two',
    ].join('\n');

    const units = splitStreamingRevealUnits(md, 80);
    expect(units[0]).toEqual({ text: '# Summary', kind: 'heading', isProseContinuation: false });

    const proseUnits = units.filter((u) => u.kind === 'prose');
    expect(proseUnits.length).toBe(3);
    expect(proseUnits[0].isProseContinuation).toBe(false);
    expect(proseUnits[1].isProseContinuation).toBe(true);
    expect(proseUnits[1].text).toContain('**bold phrase**');
    expect(proseUnits[2]).toEqual({
      text: 'Second explicit line in same paragraph.',
      kind: 'prose',
      isProseContinuation: true,
    });

    const tableUnit = units.find((u) => u.kind === 'table');
    expect(tableUnit?.text).toBe('| Col A | Col B |\n| --- | --- |\n| 1 | 2 |');

    const fenceUnit = units.find((u) => u.kind === 'fence');
    expect(fenceUnit?.text).toBe('```ts\nconst value = 42;\nconsole.log(value);\n```');

    const listUnits = units.filter((u) => u.kind === 'list-item');
    expect(listUnits).toEqual([
      { text: '- Item one\n  continuation detail', kind: 'list-item', isProseContinuation: false },
      { text: '- Item two', kind: 'list-item', isProseContinuation: true },
    ]);
  });
});
