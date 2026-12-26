import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { discoverSkillsSnapshot, resolveBuiltinSkillsDir } from '../skillsRegistry';
import { runInspectImage, runVerifyHttpService } from '../tools/verifyAndInspectTools';

// Valid 1x1 transparent PNG
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

describe('verifyAndInspectTools & runtime-app-verification skill', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exovon-verify-tools-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('inspectImage reads a PNG inside the workspace, extracts dimensions, and attaches base64', async () => {
    const shotPath = path.join(tmpDir, '.exovon', 'screenshots', 'frame.png');
    fs.mkdirSync(path.dirname(shotPath), { recursive: true });
    fs.writeFileSync(shotPath, Buffer.from(TINY_PNG_BASE64, 'base64'));

    const res = await runInspectImage(tmpDir, { relativePath: '.exovon/screenshots/frame.png' });
    const parsed = JSON.parse(res.text);
    expect(parsed.ok).toBe(true);
    expect(parsed.width).toBe(1);
    expect(parsed.height).toBe(1);
    expect(parsed.mimeType).toBe('image/png');
    expect(res.imageAttachment?.mimeType).toBe('image/png');
    expect(res.imageAttachment?.data).toBe(TINY_PNG_BASE64);
  });

  it('inspectImage rejects path traversal outside the workspace', async () => {
    const res = await runInspectImage(tmpDir, { relativePath: '../../etc/passwd' });
    const parsed = JSON.parse(res.text);
    expect(parsed.ok).toBe(false);
    expect(res.imageAttachment).toBeUndefined();
  });

  it('verifyHttpService probes live HTTP endpoints and checks expectedStatus', async () => {
    const server = http.createServer((req, res) => {
      if (req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok' }));
      } else {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not found');
      }
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address() as { port: number };

    try {
      const okRes = await runVerifyHttpService({
        url: `http://127.0.0.1:${address.port}/health`,
        expectedStatus: 200,
      });
      const okParsed = JSON.parse(okRes.text);
      expect(okParsed.ok).toBe(true);
      expect(okParsed.status).toBe(200);
      expect(okParsed.bodyPreview).toContain('"status":"ok"');

      const badRes = await runVerifyHttpService({
        url: `http://127.0.0.1:${address.port}/missing`,
        expectedStatus: 200,
      });
      const badParsed = JSON.parse(badRes.text);
      expect(badParsed.ok).toBe(false);
      expect(badParsed.status).toBe(404);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('discovers built-in runtime-app-verification skill', () => {
    const builtin = resolveBuiltinSkillsDir();
    const snapshot = discoverSkillsSnapshot(tmpDir, tmpDir, { builtinSkillsDir: builtin });
    const ids = snapshot.skills.map((s) => s.id);
    expect(ids).toContain('runtime-app-verification');
    expect(ids).toContain('verification-before-completion');
  });
});
