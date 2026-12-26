import type { IBrainCoordinator } from '../types/shared';

/**
 * Releases transient inference KV-slot state in `exovon-daemon`/`llama-server`
 * and trims SQLite WAL/page caches after context clears or compactions.
 */
export async function trimModelAndEngineMemory(
  brainCoordinator?: Pick<IBrainCoordinator, 'checkpointAndTrimMemory'> | null,
): Promise<{ clearedDaemonKv: boolean; trimmedBrain: boolean }> {
  let clearedDaemonKv = false;
  let trimmedBrain = false;

  try {
    const res = await fetch('http://127.0.0.1:47990/v1/models/clear_kv', {
      method: 'POST',
      signal: AbortSignal.timeout(1000),
    });
    if (res.ok) {
      clearedDaemonKv = true;
    }
  } catch {
    // Daemon may not be running (e.g. cloud model session)
  }

  if (brainCoordinator && typeof brainCoordinator.checkpointAndTrimMemory === 'function') {
    trimmedBrain = brainCoordinator.checkpointAndTrimMemory();
  }

  return { clearedDaemonKv, trimmedBrain };
}
