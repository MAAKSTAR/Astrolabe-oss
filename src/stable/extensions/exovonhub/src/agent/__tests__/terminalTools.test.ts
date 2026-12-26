import * as os from 'os';
import { describe, expect, it, vi } from 'vitest';

vi.mock('vscode', () => ({
  workspace: {
    workspaceFolders: [{ uri: { fsPath: os.tmpdir() } }],
  },
}));

import { looksLikeInteractivePrompt, TerminalTools } from '../tools/TerminalTools';

describe('TerminalTools event-driven waiting', () => {
  it('distinguishes real interactive prompts from normal script output', () => {
    expect(looksLikeInteractivePrompt('Downloading packages...\n')).toBe(false);
    expect(looksLikeInteractivePrompt('Step 3 of 10 compiling')).toBe(false);
    expect(looksLikeInteractivePrompt('Proceed with install? [y/N] ')).toBe(true);
    expect(looksLikeInteractivePrompt('Enter passphrase for key: ')).toBe(true);
  });

  it('waits past 3s for normal quiet scripts without returning interactive_prompt prematurely', async () => {
    const term = new TerminalTools(async () => true);
    const out = await term.runCommand('node -e "setTimeout(() => console.log(\'done-quiet\'), 3300)"', 10);
    const parsed = JSON.parse(out);
    expect(parsed.status).toBe('success');
    expect(parsed.stdout).toContain('done-quiet');
    term.dispose();
  }, 15000);

  it('returns status=running after waitSeconds and lets checkTerminalStatus block until completion', async () => {
    const term = new TerminalTools(async () => true);
    const first = await term.runCommand('node -e "setTimeout(() => console.log(\'finished-later\'), 3200)"', 2);
    const firstParsed = JSON.parse(first);
    expect(firstParsed.status).toBe('running');
    expect(firstParsed.processId).toBeTruthy();

    const second = await term.checkTerminalStatus(firstParsed.processId, 10);
    const secondParsed = JSON.parse(second);
    expect(secondParsed.status).toBe('success');
    expect(secondParsed.stdout).toContain('finished-later');
    term.dispose();
  }, 15000);

  it('supports killProcess on background commands', async () => {
    const term = new TerminalTools(async () => true);
    const started = JSON.parse(await term.runCommand('node -e "setInterval(() => {}, 1000)"', 2));
    expect(started.status).toBe('running');
    const killed = JSON.parse(await term.killProcess(started.processId));
    expect(killed.status).toBe('killed');
    expect(killed.processId).toBe(started.processId);
    term.dispose();
  }, 15000);

  it('supports setTimer and cancelTimer', async () => {
    const term = new TerminalTools(async () => true);
    const quick = JSON.parse(await term.setTimer(1, 'short-wait'));
    expect(quick.status).toBe('elapsed');
    expect(quick.label).toBe('short-wait');

    const longTimerPromise = term.setTimer(30, 'cancellable');
    await new Promise((r) => setTimeout(r, 40));
    const probe = JSON.parse(await term.cancelTimer('probe-id'));
    expect(probe.status).toBe('not_found');
    expect(probe.activeTimerIds.length).toBe(1);

    const activeId = probe.activeTimerIds[0];
    const cancelled = JSON.parse(await term.cancelTimer(activeId));
    expect(cancelled.status).toBe('cancelled');
    const awaited = JSON.parse(await longTimerPromise);
    expect(awaited.status).toBe('cancelled');
    term.dispose();
  }, 15000);

  it('auto-runs safe commands in Safe Auto mode, prompts on sensitive, and blocks destructive', async () => {
    const approvalCalls: string[] = [];
    const term = new TerminalTools(
      async (cmd) => {
        approvalCalls.push(cmd);
        return false;
      },
      () => true,
    );

    const safeRes = JSON.parse(await term.runCommand('node -e "console.log(42)"', 5));
    expect(safeRes.status).toBe('success');
    expect(safeRes.stdout).toContain('42');
    expect(approvalCalls).toHaveLength(0);

    const sensitiveRes = await term.runCommand('git reset --hard HEAD');
    expect(approvalCalls).toEqual(['git reset --hard HEAD']);
    expect(sensitiveRes).toContain('rejected by user');

    const blockedRes = JSON.parse(await term.runCommand('rm -rf /'));
    expect(blockedRes.error).toContain('blocked');
    expect(approvalCalls).toHaveLength(1);
    term.dispose();
  }, 15000);

  it('throws AbortError instead of false rejection when disposed while awaiting approval', async () => {
    const term = new TerminalTools(
      () => new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 200)),
      () => false,
    );
    const pending = term.runCommand('rm -i foo.txt');
    setTimeout(() => term.dispose(), 20);
    await expect(pending).rejects.toThrow(/AbortError/);
  });
});
