import { describe, expect, it } from 'vitest';
import { buildEffectiveHistory } from '../dragDropContext';
import type { Message } from '../../types';

describe('historySerialization & stopped turn recovery', () => {
  it('preserves interrupted agent turns with empty text, approved plan state, and tool steps', () => {
    const messages: Message[] = [
      { id: 'u1', sender: 'user', text: 'Fix the horse normals bug', timestamp: '01:55 PM' },
      {
        id: 'a1',
        sender: 'agent',
        text: '',
        isCancelled: true,
        timestamp: '01:57 PM',
        timeline: [
          { id: 't1', type: 'tool', toolName: 'viewFile', targetDisplay: 'src/horse.js', lineInfo: '200-260', status: 'success' },
          { id: 't2', type: 'tool', toolName: 'submitPlan', targetDisplay: 'Horse Normals Flip', status: 'success' },
          { id: 'l1', type: 'log', status: 'success', title: 'Plan approved. Executing changes...' },
          { id: 't3', type: 'tool', toolName: 'viewFile', targetDisplay: 'src/horse.js', lineInfo: '505-570', status: 'success' },
          { id: 'k1', type: 'think', status: 'success', content: 'Ready to flip capLatheEnds normals in buildLeg().' },
          { id: 't4', type: 'tool', toolName: 'applyPatch', targetDisplay: 'src/horse.js', status: 'stopped', bytesStreamed: 2867 },
        ],
      },
    ];

    const eff = buildEffectiveHistory(messages);
    expect(eff.previousMessages).toHaveLength(2);
    expect(eff.previousMessages[0].sender).toBe('user');
    expect(eff.previousMessages[1].sender).toBe('agent');
    expect(eff.previousMessages[1].text).toContain('Plan Status: APPROVED BY USER');
    expect(eff.previousMessages[1].text).toContain('do NOT call submitPlan again');
    expect(eff.previousMessages[1].text).toContain('viewFile(src/horse.js 200-260) -> success');
    expect(eff.previousMessages[1].text).toContain('applyPatch(src/horse.js) -> INTERRUPTED (~2.8 KB streamed before stop)');
    expect(eff.previousMessages[1].text).toContain('buildLeg()');
    expect(eff.previousMessages[1].text).toContain('STOPPED MID-EXECUTION');
  });

  it('skips completely empty placeholder agent turns with no activity', () => {
    const messages: Message[] = [
      { id: 'u1', sender: 'user', text: 'Hello', timestamp: '01:00 PM' },
      { id: 'a-empty', sender: 'agent', text: '', timestamp: '01:00 PM' },
    ];
    const eff = buildEffectiveHistory(messages);
    expect(eff.previousMessages).toHaveLength(1);
    expect(eff.previousMessages[0].id).toBe('u1');
  });

  it('preserves compact digests for recent failed/runtime steps without bloating viewFile history or context budget', () => {
    const bulkReadOutput = '1 | '.repeat(800);
    const messages: Message[] = [
      { id: 'u1', sender: 'user', text: 'Run tests and fix compile error', timestamp: '01:00 PM' },
      {
        id: 'a1',
        sender: 'agent',
        text: 'Checking errors.',
        timestamp: '01:01 PM',
        timeline: [
          {
            id: 't1',
            type: 'tool',
            toolName: 'viewFile',
            targetDisplay: 'src/lib.rs',
            lineInfo: '1-100',
            status: 'success',
            output: bulkReadOutput,
          },
          {
            id: 't2',
            type: 'tool',
            toolName: 'runCommand',
            targetDisplay: 'cargo test',
            status: 'failed',
            output: 'Compiling app v0.1.0\nerror[E0425]: cannot find value `chunk` in this scope\n  --> src/lib.rs:42:9',
          },
          {
            id: 't3',
            type: 'tool',
            toolName: 'verifyHttpService',
            targetDisplay: 'GET http://127.0.0.1:3000/health',
            status: 'success',
            output: JSON.stringify({ ok: true, status: 200, url: 'http://127.0.0.1:3000/health' }),
          },
        ],
      },
    ];

    const eff = buildEffectiveHistory(messages);
    expect(eff.previousMessages).toHaveLength(2);
    const serialized = eff.previousMessages[1].text;
    expect(serialized).toContain('viewFile(src/lib.rs 1-100) -> success');
    expect(serialized).not.toContain('1 | 1 | 1 |');
    expect(serialized).toContain('cannot find value `chunk`');
    expect(serialized).toContain('HTTP 200');
  });

  it('caps total per-turn action log length within context budget', () => {
    const timeline = Array.from({ length: 24 }, (_, idx) => ({
      id: `t-${idx}`,
      type: 'tool' as const,
      toolName: 'runCommand',
      targetDisplay: `cmd-${idx}`,
      status: 'failed' as const,
      output: `Error detail ${idx}: ${'x'.repeat(250)}`,
    }));
    const eff = buildEffectiveHistory([
      { id: 'u1', sender: 'user', text: 'Go', timestamp: '01:00 PM' },
      { id: 'a1', sender: 'agent', text: 'Ran checks.', timestamp: '01:01 PM', timeline },
    ]);
    expect(eff.previousMessages[1].text.length).toBeLessThan(2600);
  });
});
