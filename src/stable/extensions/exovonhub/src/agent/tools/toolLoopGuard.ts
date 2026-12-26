/**
 * Smart tool loop guard that catches genuine infinite loops (identical tool+args
 * repeated or sustained consecutive failures) without false-positiving on legitimate
 * multi-step verification (e.g., running 25 distinct DPI/test commands in a row).
 */

export type LoopGuardDecision =
  | { action: 'allow'; signature: string }
  | { action: 'nudge'; signature: string; blockedResult: string }
  | { action: 'terminate'; signature: string; reason: string };

const POLLING_TOOLS = new Set(['checkTerminalStatus', 'browserWait', 'setTimer']);
const RECENT_WINDOW_SIZE = 10;

export function stableSerializeArgs(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? String(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableSerializeArgs(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableSerializeArgs(obj[k])}`).join(',')}}`;
}

export class ToolLoopGuard {
  private lastSignature: string | null = null;
  private consecutiveIdenticalCount = 0;
  private recentSignatures: string[] = [];

  private lastFailureTool: string | null = null;
  private consecutiveFailingSameTool = 0;

  public beforeCall(toolName: string, args: unknown): LoopGuardDecision {
    const signature = `${toolName}:${stableSerializeArgs(args ?? {})}`;
    if (signature === this.lastSignature) {
      this.consecutiveIdenticalCount++;
    } else {
      this.lastSignature = signature;
      this.consecutiveIdenticalCount = 1;
    }

    this.recentSignatures.push(signature);
    if (this.recentSignatures.length > RECENT_WINDOW_SIZE) {
      this.recentSignatures.shift();
    }
    const recentSameSigCount = this.recentSignatures.filter((s) => s === signature).length;

    const isPolling = POLLING_TOOLS.has(toolName);
    const nudgeIdenticalAt = isPolling ? 10 : 3;
    const terminateIdenticalAt = isPolling ? 20 : 8;
    const recentAlternatingAt = isPolling ? 12 : 4;

    if (this.consecutiveIdenticalCount >= terminateIdenticalAt) {
      return {
        action: 'terminate',
        signature,
        reason: `Tool "${toolName}" was invoked ${this.consecutiveIdenticalCount} times consecutively with identical arguments after loop warnings.`,
      };
    }

    if (this.consecutiveIdenticalCount >= nudgeIdenticalAt || recentSameSigCount >= recentAlternatingAt) {
      return {
        action: 'nudge',
        signature,
        blockedResult: `Loop Guard intercepted repeated identical call to "${toolName}" (${Math.max(this.consecutiveIdenticalCount, recentSameSigCount)}x with the exact same arguments). Change your arguments, try an alternative approach, or summarize the current blocker instead of repeating the same call.`,
      };
    }

    // Track sustained consecutive failures on the same tool even with slightly different args.
    if (this.lastFailureTool === toolName && this.consecutiveFailingSameTool >= 25) {
      return {
        action: 'terminate',
        signature,
        reason: `Tool "${toolName}" failed ${this.consecutiveFailingSameTool} times consecutively with zero successful calls in between.`,
      };
    }
    if (this.lastFailureTool === toolName && this.consecutiveFailingSameTool >= 12) {
      return {
        action: 'nudge',
        signature,
        blockedResult: `Loop Guard warning: "${toolName}" has failed ${this.consecutiveFailingSameTool} times consecutively without a single success. Inspect the underlying error or change strategy before issuing more "${toolName}" calls.`,
      };
    }

    return { action: 'allow', signature };
  }

  public recordOutcome(toolName: string, isFailure: boolean): void {
    if (!isFailure) {
      this.consecutiveFailingSameTool = 0;
      this.lastFailureTool = null;
      return;
    }
    if (this.lastFailureTool === toolName) {
      this.consecutiveFailingSameTool++;
    } else {
      this.lastFailureTool = toolName;
      this.consecutiveFailingSameTool = 1;
    }
  }
}
