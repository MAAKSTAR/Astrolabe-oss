import { describe, it, expect } from 'vitest';
import {
  extractPartialToolTarget,
  extractToolNameCalls,
  StreamingToolProgressTracker,
} from '../streamingToolProgress';
import { ThoughtAnswerStreamRouter } from '../openAiStreamHelpers';

describe('extractPartialToolTarget', () => {
  it('extracts partial targets from incomplete JSON or key=value arguments', () => {
    expect(extractPartialToolTarget('{"title":"Exovon vs Voroa')).toBe('Exovon vs Voroa');
    expect(extractPartialToolTarget('relativePath="src/App.tsx", content="hello')).toBe('src/App.tsx');
    expect(extractPartialToolTarget('{"content":"only body so far"}')).toBeUndefined();
  });
});

describe('StreamingToolProgressTracker', () => {
  it('emits structured toolPreparing updates on first sight, target change, and byte/time threshold', () => {
    const tracker = new StreamingToolProgressTracker();

    const first = tracker.observeStructuredCalls(
      [{ index: 0, id: 'call_1', name: 'createFile', arguments: '{"relativePath":"src/' }],
      1000,
    );
    expect(first).toEqual([
      {
        streamToolKey: 'call_1',
        toolName: 'createFile',
        partialTarget: 'src/',
        bytesStreamed: 21,
      },
    ]);

    // Target changed -> emits immediately even within throttle window
    const targetUpdated = tracker.observeStructuredCalls(
      [{ index: 0, id: 'call_1', name: 'createFile', arguments: '{"relativePath":"src/index.ts","content":"a' }],
      1050,
    );
    expect(targetUpdated).toHaveLength(1);
    expect(targetUpdated[0].partialTarget).toBe('src/index.ts');

    // Too few bytes / too soon -> throttled
    expect(
      tracker.observeStructuredCalls(
        [{ index: 0, id: 'call_1', name: 'createFile', arguments: '{"relativePath":"src/index.ts","content":"ab' }],
        1100,
      ),
    ).toEqual([]);

    // >= 280 bytes and >= 250ms -> emits progress
    const largeArgs = '{"relativePath":"src/index.ts","content":"' + 'x'.repeat(320);
    const progressed = tracker.observeStructuredCalls(
      [{ index: 0, id: 'call_1', name: 'createFile', arguments: largeArgs }],
      1400,
    );
    expect(progressed).toHaveLength(1);
    expect(progressed[0].bytesStreamed).toBe(largeArgs.length);
  });

  it('tracks text-embedded <call:createDoc(...)> partial target and byte progress', () => {
    const tracker = new StreamingToolProgressTracker();

    const initial = tracker.observeTextStream(
      '<thought>Plan</thought>\n<call:createDoc(title="Exovon vs Voroa", content="Intro',
      2000,
    );
    expect(initial).toMatchObject({
      toolName: 'createDoc',
      partialTarget: 'Exovon vs Voroa',
    });
    expect(initial!.bytesStreamed).toBeGreaterThan(20);

    const next = tracker.observeTextStream(
      '<thought>Plan</thought>\n<call:createDoc(title="Exovon vs Voroa", content="' + 'a'.repeat(350),
      2300,
    );
    expect(next).not.toBeNull();
    expect(next!.bytesStreamed).toBeGreaterThan(350);
  });

  it('extracts <tool_name> calls with nested braces and suppresses them during streaming', () => {
    const raw =
      '<tool_name>listDir</tool_name>{"relativePath": "docs"}\n' +
      '<tool_name>runCommand</tool_name>{"command": "echo {hello}"}';
    const extracted = extractToolNameCalls(raw);
    expect(extracted.calls).toEqual([
      { name: 'listDir', args: { relativePath: 'docs' } },
      { name: 'runCommand', args: { command: 'echo {hello}' } },
    ]);
    expect(extracted.cleanedText).toBe('');

    const tracker = new StreamingToolProgressTracker();
    const prep = tracker.observeTextStream('<tool_name>createFile</tool_name>{"relativePath":"src/a.ts","content":"x', 3000);
    expect(prep).toMatchObject({ toolName: 'createFile', partialTarget: 'src/a.ts' });

    const router = new ThoughtAnswerStreamRouter();
    expect(router.push('<thought>Thinking</thought>\n<tool_n')).toEqual({ reasoning: 'Thinking', answer: '' });
    expect(router.push('ame>listDir</tool_name>{"relativePath":"docs"}')).toEqual({ reasoning: '', answer: '' });
    expect(router.flush()).toEqual({ reasoning: '', answer: '' });
  });
});
