import { describe, expect, it } from 'vitest';
import { ToolLoopGuard, stableSerializeArgs } from '../tools/toolLoopGuard';

describe('ToolLoopGuard', () => {
  it('allows 30+ consecutive runCommand calls when arguments differ (e.g. DPI preset matrix)', () => {
    const guard = new ToolLoopGuard();
    const presets = Array.from({ length: 35 }, (_, i) => `DPI_SCALE=${(1 + i * 0.1).toFixed(1)} cargo run -- --smoke`);

    for (const cmd of presets) {
      const decision = guard.beforeCall('runCommand', { command: cmd });
      expect(decision.action).toBe('allow');
      guard.recordOutcome('runCommand', false);
    }
  });

  it('nudges on 3rd consecutive identical call and terminates only at 8th ignored repeat', () => {
    const guard = new ToolLoopGuard();
    const args = { relativePath: 'src/main.rs', startLine: 1, endLine: 50 };

    expect(guard.beforeCall('viewFile', args).action).toBe('allow');
    expect(guard.beforeCall('viewFile', args).action).toBe('allow');

    const third = guard.beforeCall('viewFile', args);
    expect(third.action).toBe('nudge');
    if (third.action === 'nudge') {
      expect(third.blockedResult).toContain('Loop Guard');
    }

    for (let i = 4; i <= 7; i++) {
      expect(guard.beforeCall('viewFile', args).action).toBe('nudge');
    }
    expect(guard.beforeCall('viewFile', args).action).toBe('terminate');
  });

  it('tracks key-order-independent canonical signatures and alternating A/B identical repeats', () => {
    expect(stableSerializeArgs({ b: 2, a: 1 })).toBe(stableSerializeArgs({ a: 1, b: 2 }));

    const guard = new ToolLoopGuard();
    const a = { relativePath: 'a.rs', searchBlock: 'x', replaceBlock: 'y' };
    const b = { relativePath: 'b.rs', searchBlock: 'u', replaceBlock: 'v' };

    for (let i = 0; i < 3; i++) {
      expect(guard.beforeCall('applyPatch', a).action).toBe('allow');
      expect(guard.beforeCall('applyPatch', b).action).toBe('allow');
    }
    // 4th identical signature inside recent 10-call window catches alternating A/B loop
    expect(guard.beforeCall('applyPatch', a).action).toBe('nudge');
  });

  it('allows sustained failing retries up to 12 before nudging and resets on success', () => {
    const guard = new ToolLoopGuard();
    for (let i = 0; i < 12; i++) {
      const dec = guard.beforeCall('runCommand', { command: `cargo test --test t${i}` });
      expect(dec.action).toBe('allow');
      guard.recordOutcome('runCommand', true);
    }
    expect(guard.beforeCall('runCommand', { command: 'cargo test --test t12' }).action).toBe('nudge');

    // Recording a success clears the failure streak
    guard.recordOutcome('runCommand', false);
    expect(guard.beforeCall('runCommand', { command: 'cargo test --test t13' }).action).toBe('allow');
  });
});
