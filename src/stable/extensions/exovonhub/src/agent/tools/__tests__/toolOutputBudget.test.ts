import { describe, expect, it } from 'vitest';
import { budgetToolResponsePayload } from '../toolOutputBudget';

describe('budgetToolResponsePayload', () => {
  it('returns small payloads unchanged', () => {
    const raw = { result: 'Line 1\nLine 2' };
    expect(budgetToolResponsePayload('viewFile', raw, 6000)).toBe(JSON.stringify(raw));
  });

  it('preserves valid JSON envelope when trimming large text tool outputs', () => {
    const lines = Array.from({ length: 400 }, (_, i) => `${i + 1}: const value_${i} = "${'x'.repeat(25)}";`).join('\n');
    const serialized = budgetToolResponsePayload('viewFile', { result: lines }, 6000);
    expect(serialized.length).toBeLessThanOrEqual(6000);
    const parsed = JSON.parse(serialized);
    expect(parsed.result).toContain('1: const value_0');
    expect(parsed.result).toContain('400: const value_399');
    expect(parsed.result).toContain('truncated for context budget');
  });

  it('trims structured JSON results such as browserReadPage without invalidating JSON', () => {
    const bigPage = JSON.stringify({
      ok: true,
      url: 'http://localhost:3000',
      title: 'App',
      interactiveElements: Array.from({ length: 120 }, (_, i) => ({
        index: i,
        tag: 'button',
        text: `Action Button Number ${i} With Extra Description ${'y'.repeat(40)}`,
      })),
      visibleText: 'Hello world\n'.repeat(500),
    });

    const serialized = budgetToolResponsePayload('browserReadPage', { result: bigPage }, 4000);
    expect(serialized.length).toBeLessThanOrEqual(4000);
    const outer = JSON.parse(serialized);
    const inner = JSON.parse(outer.result);
    expect(inner.ok).toBe(true);
    expect(inner.url).toBe('http://localhost:3000');
    expect(inner.interactiveElements.length).toBeLessThanOrEqual(25);
  });
});
