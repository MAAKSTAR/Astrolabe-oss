import { describe, expect, it } from 'vitest';
import { buildLiveDateTimeLine, buildSystemDateContext } from '../systemDateContext';

describe('systemDateContext', () => {
  it('produces a daily-stable system date block that does not change across hours on the same day', () => {
    const morning = new Date(2026, 11, 6, 8, 15, 10);
    const night = new Date(2026, 11, 6, 23, 59, 45);

    const morningCtx = buildSystemDateContext(morning);
    const nightCtx = buildSystemDateContext(night);

    expect(morningCtx).toBe(nightCtx);
    expect(morningCtx).toContain('2026-12-06 (Sunday)');
    expect(morningCtx).toContain('Treat this as the authoritative current date');
  });

  it('produces exact local time for the active user turn', () => {
    const moment = new Date(2026, 11, 6, 13, 4, 9);
    const line = buildLiveDateTimeLine(moment);

    expect(line).toContain('Current Local Date & Time: 2026-12-06 13:04:09');
  });
});
