import * as childProcess from 'child_process';
import * as vscode from 'vscode';
import { classifyCommandSafety } from './commandSafety';

export interface TerminalToolsInterface {
  runCommand(command: string, waitSeconds?: number): Promise<string>;
  sendTerminalInput?(processId: string, input: string, waitSeconds?: number): Promise<string>;
  checkTerminalStatus?(processId: string, waitSeconds?: number): Promise<string>;
  killProcess?(targetId: string): Promise<string>;
  setTimer?(seconds: number, label?: string): Promise<string>;
  cancelTimer?(timerId: string): Promise<string>;
  dispose?(): void;
}

interface ActiveTerminalProcess {
  command: string;
  process: childProcess.ChildProcess;
  stdout: string;
  stderr: string;
  unreadOutput: string;
  startedAt: number;
  hardTimeoutId: NodeJS.Timeout;
  closed: boolean;
  exitCode: number | null;
  errorMessage?: string;
}

interface ActiveTimer {
  timerId: string;
  label: string;
  startedAt: number;
  timeoutId: NodeJS.Timeout;
  cancel: (reason: string) => void;
}

const DEFAULT_RUN_WAIT_MS = 45_000;
const DEFAULT_STATUS_WAIT_MS = 30_000;
const DEFAULT_INPUT_WAIT_MS = 15_000;
const HARD_PROCESS_TIMEOUT_MS = 600_000;
const INTERACTIVE_IDLE_MS = 2_500;
const MAX_OUTPUT_CHARS = 50_000;
const MAX_COMPLETED_CACHE = 20;

function clampWaitMs(waitSeconds: unknown, defaultMs: number, minMs = 2_000, maxMs = 300_000): number {
  const num = Number(waitSeconds);
  if (!Number.isFinite(num) || num <= 0) return defaultMs;
  return Math.min(maxMs, Math.max(minMs, Math.round(num * 1000)));
}

function truncateOutput(text: string, limit = MAX_OUTPUT_CHARS): string {
  const trimmed = text.trim();
  if (trimmed.length <= limit) return trimmed;
  return `[TRUNCATED - Output exceeded ${limit} characters]:\n... ${trimmed.slice(-limit)}`;
}

/**
 * Only treat idle paused output as an interactive stdin prompt when the trailing
 * incomplete line looks like an actual question or password/confirmation request,
 * preventing false positives during silent compute/builds/downloads.
 */
export function looksLikeInteractivePrompt(text: string): boolean {
  if (!text) return false;
  if (text.endsWith('\n') || text.endsWith('\r')) return false;
  const lastLine = (text.split(/[\r\n]/).pop() || '').trim();
  if (!lastLine || lastLine.length > 160) return false;
  return /(?:y\/n\]?|\(y\/n\)|yes\/no|password|passphrase|pin|token|overwrite|proceed|continue|press\s+(?:enter|any\s+key)|enter\s+.+?:)\s*[:?>]*\s*$/i.test(
    lastLine,
  );
}

export class TerminalTools implements TerminalToolsInterface {
  private workspaceRoot: string;
  private targetRoot: string;
  private approvalCallback: (command: string) => Promise<boolean>;
  private isAutoMode: () => boolean;
  private activeProcesses: Map<string, ActiveTerminalProcess> = new Map();
  private activeTimers: Map<string, ActiveTimer> = new Map();
  private completedResults: Map<string, string> = new Map();
  private disposed = false;

  constructor(
    approvalCallback: (command: string) => Promise<boolean>,
    isAutoMode?: () => boolean,
  ) {
    this.workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
    this.targetRoot = this.workspaceRoot;
    this.approvalCallback = approvalCallback;
    this.isAutoMode =
      isAutoMode ??
      (() => Boolean(vscode.workspace?.getConfiguration?.('exovonhub')?.get?.('autonomousMode')));
  }

  public setTargetRoot(rootPath: string) {
    this.targetRoot = rootPath;
  }

  public dispose(): void {
    this.disposed = true;
    for (const [, timerEntry] of this.activeTimers) {
      clearTimeout(timerEntry.timeoutId);
      timerEntry.cancel('cancelled');
    }
    this.activeTimers.clear();
    for (const [, entry] of this.activeProcesses) {
      clearTimeout(entry.hardTimeoutId);
      try {
        entry.process.kill('SIGTERM');
      } catch {
        // Ignore kill failures on already-exited processes
      }
    }
    this.activeProcesses.clear();
  }

  private buildCompletedPayload(entry: ActiveTerminalProcess, code: number | null, errMsg?: string): string {
    const elapsedSeconds = Math.round(((Date.now() - entry.startedAt) / 1000) * 10) / 10;
    const stdout = truncateOutput(entry.stdout);
    const stderr = truncateOutput(entry.stderr);
    if (errMsg || (code !== null && code !== 0)) {
      return JSON.stringify(
        {
          status: 'failed',
          exitCode: code ?? -1,
          elapsedSeconds,
          cwd: this.workspaceRoot,
          error: errMsg || `Process exited with code ${code}`,
          stderr,
          stdout,
        },
        null,
        2,
      );
    }
    return JSON.stringify(
      {
        status: 'success',
        exitCode: 0,
        elapsedSeconds,
        cwd: this.workspaceRoot,
        stdout,
        stderr,
      },
      null,
      2,
    );
  }

  private waitForProcessWindow(
    processId: string,
    entry: ActiveTerminalProcess,
    waitMs: number,
  ): Promise<string> {
    if (entry.closed) {
      const done = this.completedResults.get(processId) || this.buildCompletedPayload(entry, entry.exitCode, entry.errorMessage);
      this.activeProcesses.delete(processId);
      return Promise.resolve(done);
    }

    return new Promise((resolve) => {
      let settled = false;
      let waitTimer: NodeJS.Timeout | undefined;
      let promptTimer: NodeJS.Timeout | undefined;

      const cleanup = () => {
        if (waitTimer) clearTimeout(waitTimer);
        if (promptTimer) clearTimeout(promptTimer);
        entry.process.stdout?.off('data', onData);
        entry.process.stderr?.off('data', onData);
        entry.process.off('close', onClose);
        entry.process.off('error', onError);
      };

      const finish = (payload: string) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(payload);
      };

      const schedulePromptCheck = () => {
        if (promptTimer) clearTimeout(promptTimer);
        promptTimer = setTimeout(() => {
          if (!entry.closed && looksLikeInteractivePrompt(entry.unreadOutput || entry.stdout)) {
            const elapsedSeconds = Math.round(((Date.now() - entry.startedAt) / 1000) * 10) / 10;
            const out = truncateOutput(entry.unreadOutput || entry.stdout);
            entry.unreadOutput = '';
            finish(
              JSON.stringify(
                {
                  status: 'interactive_prompt',
                  processId,
                  elapsedSeconds,
                  stdout: out,
                  note: 'Process paused at an interactive prompt. Call sendTerminalInput(processId, input) or checkTerminalStatus(processId) after replying.',
                },
                null,
                2,
              ),
            );
          }
        }, INTERACTIVE_IDLE_MS);
      };

      const onData = () => {
        schedulePromptCheck();
      };

      const onClose = (code: number | null) => {
        const done = this.completedResults.get(processId) || this.buildCompletedPayload(entry, code);
        this.activeProcesses.delete(processId);
        finish(done);
      };

      const onError = (err: Error) => {
        const done = this.completedResults.get(processId) || this.buildCompletedPayload(entry, -1, err.message);
        this.activeProcesses.delete(processId);
        finish(done);
      };

      entry.process.stdout?.on('data', onData);
      entry.process.stderr?.on('data', onData);
      entry.process.once('close', onClose);
      entry.process.once('error', onError);
      schedulePromptCheck();

      waitTimer = setTimeout(() => {
        if (entry.closed) {
          const done = this.completedResults.get(processId) || this.buildCompletedPayload(entry, entry.exitCode, entry.errorMessage);
          this.activeProcesses.delete(processId);
          finish(done);
          return;
        }
        const elapsedSeconds = Math.round(((Date.now() - entry.startedAt) / 1000) * 10) / 10;
        const unread = truncateOutput(entry.unreadOutput);
        entry.unreadOutput = '';
        finish(
          JSON.stringify(
            {
              status: 'running',
              processId,
              elapsedSeconds,
              ...(unread ? { newOutput: unread } : { stdoutTail: truncateOutput(entry.stdout, 8000) }),
              ...(entry.stderr ? { stderrTail: truncateOutput(entry.stderr, 4000) } : {}),
              note: `Script is still running after ${elapsedSeconds}s. Call checkTerminalStatus(processId="${processId}", waitSeconds=30) to block until completion (no rapid polling needed).`,
            },
            null,
            2,
          ),
        );
      }, waitMs);
    });
  }

  public async sendTerminalInput(processId: string, input: string, waitSeconds?: number): Promise<string> {
    const active = this.activeProcesses.get(processId);
    if (!active) {
      const done = this.completedResults.get(processId);
      if (done) return done;
      return `Error: No active process found with ID ${processId}. It may have exited.`;
    }
    active.unreadOutput = '';
    active.process.stdin?.write(`${input}\n`);
    return this.waitForProcessWindow(processId, active, clampWaitMs(waitSeconds, DEFAULT_INPUT_WAIT_MS));
  }

  /**
   * Executes a workspace command after obtaining user approval and waits
   * cleanly for completion (up to `waitSeconds`, default 45s) before waking the model.
   */
  public async runCommand(command: string, waitSeconds?: number): Promise<string> {
    try {
      if (!this.workspaceRoot) {
        return 'Error: No open workspace folder found. There is currently no open project folder in Astrolabe. Please tell the user to open a workspace folder using "Open Folder" (or File > Open Folder). Terminal commands cannot execute without a workspace.';
      }

      const safety = classifyCommandSafety(command);
      if (safety.level === 'blocked') {
        return JSON.stringify(
          {
            success: false,
            error: 'Command blocked for security reasons.',
            reason: safety.reason || 'Destructive command is strictly prohibited.',
            suggestion: 'Destructive commands are blocked. Ask the user to run this manually if genuinely intended.',
          },
          null,
          2,
        );
      }

      const autoApproveSafe = safety.level === 'safe' && this.isAutoMode();
      if (!autoApproveSafe) {
        const isApproved = await this.approvalCallback(command);
        if (this.disposed) {
          throw new Error('AbortError: Agent execution cancelled while awaiting command approval.');
        }
        if (!isApproved) {
          return 'Error: Command execution rejected by user.';
        }
      }

      const child = childProcess.spawn(command, {
        cwd: this.workspaceRoot,
        shell: true,
        env: {
          ...process.env,
          ASTROLABE_WORKSPACE: this.workspaceRoot,
          WORKSPACE_ROOT: this.workspaceRoot,
        },
      });

      const processId = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const entry: ActiveTerminalProcess = {
        command,
        process: child,
        stdout: '',
        stderr: '',
        unreadOutput: '',
        startedAt: Date.now(),
        closed: false,
        exitCode: null,
        hardTimeoutId: setTimeout(() => {
          if (!entry.closed) {
            entry.stderr += `\n[ASTROLABE TIMEOUT] Process exceeded ${HARD_PROCESS_TIMEOUT_MS / 1000}s hard limit and was terminated.`;
            try {
              child.kill('SIGTERM');
              setTimeout(() => {
                if (!entry.closed) {
                  try { child.kill('SIGKILL'); } catch { /* ignore */ }
                }
              }, 2000);
            } catch {
              // Ignore kill failures
            }
          }
        }, HARD_PROCESS_TIMEOUT_MS),
      };
      this.activeProcesses.set(processId, entry);

      child.stdout?.on('data', (data) => {
        const chunk = data.toString();
        entry.stdout += chunk;
        entry.unreadOutput += chunk;
      });

      child.stderr?.on('data', (data) => {
        const chunk = data.toString();
        entry.stderr += chunk;
        entry.unreadOutput += chunk;
      });

      child.once('error', (error) => {
        entry.closed = true;
        entry.exitCode = -1;
        entry.errorMessage = error.message;
        clearTimeout(entry.hardTimeoutId);
        this.recordCompletedResult(processId, this.buildCompletedPayload(entry, -1, error.message));
      });

      child.once('close', (code) => {
        entry.closed = true;
        entry.exitCode = code;
        clearTimeout(entry.hardTimeoutId);
        this.recordCompletedResult(processId, this.buildCompletedPayload(entry, code));
      });

      return await this.waitForProcessWindow(
        processId,
        entry,
        clampWaitMs(waitSeconds, DEFAULT_RUN_WAIT_MS),
      );
    } catch (error: any) {
      if (this.disposed || /AbortError/i.test(String(error?.message || ''))) {
        throw error;
      }
      return `Error executing command: ${error.message}`;
    }
  }

  /**
   * Event-driven wait on a still-running command: blocks until the process
   * finishes or `waitSeconds` (default 30s) elapses so models never need busy loops.
   */
  public async checkTerminalStatus(processId: string, waitSeconds?: number): Promise<string> {
    const completed = this.completedResults.get(processId);
    if (completed) {
      this.activeProcesses.delete(processId);
      return completed;
    }

    const active = this.activeProcesses.get(processId);
    if (!active) {
      return `Error: No active process found with ID ${processId}. It may have exited.`;
    }

    return this.waitForProcessWindow(
      processId,
      active,
      clampWaitMs(waitSeconds, DEFAULT_STATUS_WAIT_MS),
    );
  }

  /**
   * Terminates a started terminal process (SIGTERM -> SIGKILL) or cancels an active timer.
   */
  public async killProcess(targetId: string): Promise<string> {
    const cleanId = String(targetId || '').trim();
    if (!cleanId) {
      return 'Error: processId (or timerId) is required.';
    }

    if (this.activeTimers.has(cleanId)) {
      return this.cancelTimer(cleanId);
    }

    const active = this.activeProcesses.get(cleanId);
    if (!active) {
      if (this.completedResults.has(cleanId)) {
        return JSON.stringify({ status: 'already_exited', processId: cleanId }, null, 2);
      }
      return JSON.stringify(
        {
          status: 'not_found',
          processId: cleanId,
          activeProcessIds: Array.from(this.activeProcesses.keys()),
          activeTimerIds: Array.from(this.activeTimers.keys()),
        },
        null,
        2,
      );
    }

    const elapsedSeconds = Math.round(((Date.now() - active.startedAt) / 1000) * 10) / 10;
    clearTimeout(active.hardTimeoutId);
    try {
      active.process.kill('SIGTERM');
      setTimeout(() => {
        if (!active.closed) {
          try {
            active.process.kill('SIGKILL');
          } catch {
            // ignore
          }
        }
      }, 1500);
    } catch {
      // ignore already-exited errors
    }
    active.closed = true;
    this.activeProcesses.delete(cleanId);
    const payload = JSON.stringify(
      {
        status: 'killed',
        processId: cleanId,
        command: active.command,
        elapsedSeconds,
      },
      null,
      2,
    );
    this.recordCompletedResult(cleanId, payload);
    return payload;
  }

  /**
   * Cancellable delay timer (`1..300` seconds) for waiting cleanly on background servers/tasks.
   */
  public async setTimer(seconds: number, label?: string): Promise<string> {
    const numeric = Number(seconds);
    if (!Number.isFinite(numeric) || numeric <= 0) {
      return 'Error: seconds must be a positive number (1..300).';
    }
    const clampedSec = Math.min(300, Math.max(1, numeric));
    const timerId = `timer_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const cleanLabel = String(label || 'Wait timer').trim();
    const startedAt = Date.now();

    return new Promise((resolve) => {
      let settled = false;
      const finish = (status: 'elapsed' | 'cancelled') => {
        if (settled) return;
        settled = true;
        this.activeTimers.delete(timerId);
        const elapsedSeconds = Math.round(((Date.now() - startedAt) / 1000) * 10) / 10;
        resolve(
          JSON.stringify(
            {
              status,
              timerId,
              label: cleanLabel,
              requestedSeconds: clampedSec,
              elapsedSeconds,
            },
            null,
            2,
          ),
        );
      };

      const timeoutId = setTimeout(() => finish('elapsed'), Math.round(clampedSec * 1000));
      this.activeTimers.set(timerId, {
        timerId,
        label: cleanLabel,
        startedAt,
        timeoutId,
        cancel: () => finish('cancelled'),
      });
    });
  }

  /**
   * Cancels an active timer started by `setTimer`.
   */
  public async cancelTimer(timerId: string): Promise<string> {
    const cleanId = String(timerId || '').trim();
    const entry = this.activeTimers.get(cleanId);
    if (!entry) {
      return JSON.stringify(
        {
          status: 'not_found',
          timerId: cleanId,
          activeTimerIds: Array.from(this.activeTimers.keys()),
        },
        null,
        2,
      );
    }
    clearTimeout(entry.timeoutId);
    entry.cancel('cancelled');
    return JSON.stringify(
      {
        status: 'cancelled',
        timerId: cleanId,
        label: entry.label,
      },
      null,
      2,
    );
  }

  private recordCompletedResult(processId: string, payload: string): void {
    this.completedResults.set(processId, payload);
    if (this.completedResults.size > MAX_COMPLETED_CACHE) {
      const oldestKey = this.completedResults.keys().next().value;
      if (oldestKey) this.completedResults.delete(oldestKey);
    }
  }
}
