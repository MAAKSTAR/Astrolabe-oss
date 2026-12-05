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
});
