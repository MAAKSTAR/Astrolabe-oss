/**
 * Identifies strictly read-only, side-effect-free tools and partitions a turn's
 * requested tool calls into concurrent read-only waves vs. sequential mutating
 * or UI-blocking steps while preserving exact response ordering.
 */

const PARALLEL_READ_ONLY_TOOLS = new Set<string>([
  'viewFile',
  'multiReadFiles',
  'listDir',
  'grepSearch',
  'semanticSearch',
  'queryGraph',
  'querySemanticVector',
  'getWorkspaceHash',
  'searchWeb',
  'fetchWebPage',
  'getChatHistory',
  'queryConstitution',
  'queryProjectMemory',
  'readCoordination',
  'listAvailableTools',
  'useSkill',
  'browserReadPage',
  'inspectImage',
  'verifyHttpService',
  'searchExtensions',
  'listInstalledExtensions',
]);

export interface IndexedToolCall<T> {
  call: T;
  index: number;
}

export interface ToolExecutionBatch<T> {
  parallel: boolean;
  items: IndexedToolCall<T>[];
}

export function isParallelReadOnlyTool(toolName: string): boolean {
  return PARALLEL_READ_ONLY_TOOLS.has(toolName);
}

/**
 * Groups contiguous read-only tool calls into parallel batches while keeping
 * every mutating, terminal, or interactive call in its own sequential batch.
 */
export function partitionToolCallsForExecution<T>(
  calls: T[],
  resolveToolName: (call: T) => string | null,
): ToolExecutionBatch<T>[] {
  const batches: ToolExecutionBatch<T>[] = [];
  let currentReadBatch: IndexedToolCall<T>[] = [];

  const flushReadBatch = () => {
    if (currentReadBatch.length === 0) return;
    batches.push({
      parallel: currentReadBatch.length > 1,
      items: currentReadBatch,
    });
    currentReadBatch = [];
  };

  for (let index = 0; index < calls.length; index++) {
    const call = calls[index];
    const name = resolveToolName(call);
    if (name && isParallelReadOnlyTool(name)) {
      currentReadBatch.push({ call, index });
    } else {
      flushReadBatch();
      batches.push({
        parallel: false,
        items: [{ call, index }],
      });
    }
  }

  flushReadBatch();
  return batches;
}
