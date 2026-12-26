/**
 * Deterministic FIFO pairing for OpenAI-compatible multi-tool calls & responses
 * so emitting multiple calls to the same tool (or aliased tool names) in one turn
 * never overwrites or orphans `tool_call_id` values.
 */

export interface RegisteredToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export class ToolCallIdTracker {
  private readonly queuesByName = new Map<string, string[]>();
  private readonly orderedQueue: string[] = [];
  private readonly activeIds = new Set<string>();
  private turnSeq = 0;

  public registerAssistantCalls(funcCalls: any[]): RegisteredToolCall[] {
    const turnIdx = this.turnSeq++;
    const registered: RegisteredToolCall[] = [];

    for (let fcIdx = 0; fcIdx < funcCalls.length; fcIdx++) {
      const rawCall = funcCalls[fcIdx]?.functionCall ?? funcCalls[fcIdx];
      const name = String(rawCall?.name || '');
      const baseId =
        typeof rawCall?.id === 'string' && rawCall.id.trim().length > 0
          ? rawCall.id.trim()
          : `${name}_call_${turnIdx}_${fcIdx}`;
      const id = this.activeIds.has(baseId) ? `${baseId}_${fcIdx}` : baseId;

      this.activeIds.add(id);
      this.orderedQueue.push(id);
      const list = this.queuesByName.get(name) ?? [];
      list.push(id);
      this.queuesByName.set(name, list);

      registered.push({
        id,
        type: 'function',
        function: {
          name,
          arguments: JSON.stringify(rawCall?.args ?? {}),
        },
      });
    }

    return registered;
  }

  public consumeResponseCallId(fnResponse: { id?: string; name?: string }): string {
    const explicitId = typeof fnResponse?.id === 'string' && fnResponse.id.trim().length > 0
      ? fnResponse.id.trim()
      : undefined;
    const name = String(fnResponse?.name || '');

    if (explicitId && this.activeIds.has(explicitId)) {
      this.removeId(explicitId);
      return explicitId;
    }

    const byName = this.queuesByName.get(name);
    if (byName && byName.length > 0) {
      const nextId = byName.shift()!;
      this.removeFromOrderedAndActive(nextId);
      return nextId;
    }

    // Alias fallback (e.g., model called `read_file`, response normalized to `viewFile`)
    if (this.orderedQueue.length > 0) {
      const nextId = this.orderedQueue.shift()!;
      this.removeFromNameQueues(nextId);
      this.activeIds.delete(nextId);
      return nextId;
    }

    return explicitId || `${name || 'tool'}_call`;
  }

  private removeId(id: string): void {
    this.removeFromOrderedAndActive(id);
    this.removeFromNameQueues(id);
  }

  private removeFromOrderedAndActive(id: string): void {
    this.activeIds.delete(id);
    const idx = this.orderedQueue.indexOf(id);
    if (idx !== -1) this.orderedQueue.splice(idx, 1);
  }

  private removeFromNameQueues(id: string): void {
    for (const [k, q] of this.queuesByName.entries()) {
      const idx = q.indexOf(id);
      if (idx !== -1) {
        q.splice(idx, 1);
        if (q.length === 0) this.queuesByName.delete(k);
        return;
      }
    }
  }
}
