import { describe, expect, it } from 'vitest';
import { isParallelReadOnlyTool, partitionToolCallsForExecution } from '../parallelToolExecution';

describe('parallelToolExecution', () => {
  it('flags pure read-only tools as parallelizable and mutating tools as sequential', () => {
    expect(isParallelReadOnlyTool('viewFile')).toBe(true);
    expect(isParallelReadOnlyTool('multiReadFiles')).toBe(true);
    expect(isParallelReadOnlyTool('grepSearch')).toBe(true);
    expect(isParallelReadOnlyTool('browserReadPage')).toBe(true);

    expect(isParallelReadOnlyTool('applyPatch')).toBe(false);
    expect(isParallelReadOnlyTool('runCommand')).toBe(false);
    expect(isParallelReadOnlyTool('submitPlan')).toBe(false);
    expect(isParallelReadOnlyTool('browserClick')).toBe(false);
    expect(isParallelReadOnlyTool('browserScreenshot')).toBe(false);
    expect(isParallelReadOnlyTool('spawnSubAgent')).toBe(false);
  });

  it('partitions contiguous read-only calls into parallel batches while keeping writes ordered', () => {
    const calls = [
      { name: 'viewFile' },
      { name: 'grepSearch' },
      { name: 'listDir' },
      { name: 'applyPatch' },
      { name: 'viewFile' },
      { name: 'semanticSearch' },
    ];

    const batches = partitionToolCallsForExecution(calls, (c) => c.name);
    expect(batches).toHaveLength(3);
    expect(batches[0].parallel).toBe(true);
    expect(batches[0].items.map((x) => x.index)).toEqual([0, 1, 2]);
    expect(batches[1].parallel).toBe(false);
    expect(batches[1].items.map((x) => x.index)).toEqual([3]);
    expect(batches[2].parallel).toBe(true);
    expect(batches[2].items.map((x) => x.index)).toEqual([4, 5]);
  });
});
