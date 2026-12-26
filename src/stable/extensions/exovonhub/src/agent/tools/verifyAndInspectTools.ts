import { execFile } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import * as os from 'os';
import * as path from 'path';
import { readPngDimensions } from '../browser/nativePixelCapture';
import { normalizeWorkspaceAgentPath, resolveSafeWorkspacePath } from './workspacePath';

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_HTTP_BODY_PREVIEW = 1800;

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

export interface VerifyInspectToolResult {
  text: string;
  imageAttachment?: {
    mimeType: string;
    data: string;
    relativePath: string;
  };
}

export const VERIFY_INSPECT_ALIASES: Record<string, string> = {
  inspectimage: 'inspectImage',
  inspect_image: 'inspectImage',
  viewimage: 'inspectImage',
  view_image: 'inspectImage',
  readimage: 'inspectImage',
  read_image: 'inspectImage',
  verifyhttpservice: 'verifyHttpService',
  verify_http_service: 'verifyHttpService',
  verifyhttp: 'verifyHttpService',
  verify_http: 'verifyHttpService',
  checkhttp: 'verifyHttpService',
  check_http: 'verifyHttpService',
  probeurl: 'verifyHttpService',
  probe_url: 'verifyHttpService',
  captureappwindow: 'captureAppWindow',
  capture_app_window: 'captureAppWindow',
  capturescreen: 'captureAppWindow',
  capture_screen: 'captureAppWindow',
  screenshotwindow: 'captureAppWindow',
  screenshot_window: 'captureAppWindow',
};

export const VERIFY_INSPECT_TOOL_NAMES = new Set([
  'inspectImage',
  'verifyHttpService',
  'captureAppWindow',
]);

export const VERIFY_INSPECT_REGISTRY_ENTRIES = [
  {
    name: 'inspectImage',
    category: 'verify',
    description: 'Reads a workspace image (.png/.jpg/.webp/.gif), reports dimensions, and attaches pixels for visual inspection.',
  },
  {
    name: 'verifyHttpService',
    category: 'verify',
    description: 'Sends a live HTTP/HTTPS request to a running local server/API and returns status, latency, headers, and body preview.',
  },
  {
    name: 'captureAppWindow',
    category: 'verify',
    description: 'Captures a desktop GUI/game window screenshot (when OS capture CLI is available) and attaches pixels for vision review.',
  },
];

export const VERIFY_INSPECT_DECLARATIONS = [
  {
    name: 'inspectImage',
    description: 'Read a workspace image file (.png, .jpg, .webp, .gif) — such as rendered game frames, charts, or screenshots — and attach pixels for visual inspection.',
    parameters: {
      type: 'OBJECT' as any,
      properties: {
        relativePath: { type: 'STRING' as any, description: 'Workspace-relative path to the image file (e.g. ".exovon/screenshots/frame.png")' },
      },
      required: ['relativePath'],
    },
  },
  {
    name: 'verifyHttpService',
    description: 'Probe a live local or remote HTTP/HTTPS server endpoint (website, REST API, health check) and inspect real status code, headers, latency, and response body.',
    parameters: {
      type: 'OBJECT' as any,
      properties: {
        url: { type: 'STRING' as any, description: 'Target HTTP/HTTPS URL (e.g. "http://127.0.0.1:3000/api/health")' },
        method: { type: 'STRING' as any, description: 'HTTP method (default "GET")' },
        expectedStatus: { type: 'INTEGER' as any, description: 'Optional expected HTTP status code (e.g. 200)' },
        body: { type: 'STRING' as any, description: 'Optional request body string (JSON or plain text)' },
        headers: { type: 'OBJECT' as any, description: 'Optional key/value request headers' },
        timeoutMs: { type: 'INTEGER' as any, description: 'Request timeout in milliseconds (default 5000, max 30000)' },
      },
      required: ['url'],
    },
  },
  {
    name: 'captureAppWindow',
    description: 'Capture a screenshot of a running native GUI/game window on desktop (when OS capture utilities exist) to inspect visual output.',
    parameters: {
      type: 'OBJECT' as any,
      properties: {
        windowTitle: { type: 'STRING' as any, description: 'Optional window title substring hint to target when supported' },
        delaySeconds: { type: 'NUMBER' as any, description: 'Optional wait seconds before capturing (0-30s)' },
        savePath: { type: 'STRING' as any, description: 'Optional workspace-relative PNG output path (defaults to .exovon/screenshots/)' },
      },
      required: [],
    },
  },
];

function execFileAsync(cmd: string, args: string[], timeoutMs: number): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
      });
    });
  });
}

async function commandExists(bin: string): Promise<boolean> {
  const probe = process.platform === 'win32' ? 'where' : 'which';
  const res = await execFileAsync(probe, [bin], 2000);
  return res.ok && res.stdout.trim().length > 0;
}

export async function runInspectImage(
  workspaceRoot: string,
  args: Record<string, any>,
): Promise<VerifyInspectToolResult> {
  const rawPath = String(args.relativePath || args.path || args.filePath || '').trim();
  if (!rawPath) {
    return { text: JSON.stringify({ ok: false, error: 'Missing relativePath for inspectImage.' }) };
  }
  if (!workspaceRoot) {
    return { text: JSON.stringify({ ok: false, error: 'No workspace folder is open in Astrolabe.' }) };
  }

  let absPath: string;
  let relPath: string;
  try {
    const cleanRel = normalizeWorkspaceAgentPath(rawPath, workspaceRoot);
    absPath = resolveSafeWorkspacePath(workspaceRoot, cleanRel, workspaceRoot);
    relPath = path.relative(workspaceRoot, absPath).replace(/\\/g, '/');
  } catch (err: any) {
    return { text: JSON.stringify({ ok: false, error: err?.message || 'Invalid workspace path.' }) };
  }

  if (!fs.existsSync(absPath) || fs.statSync(absPath).isDirectory()) {
    return { text: JSON.stringify({ ok: false, error: `Image not found: "${relPath}".` }) };
  }

  const ext = path.extname(absPath).toLowerCase();
  const mimeType = IMAGE_MIME_BY_EXT[ext];
  if (!mimeType) {
    return {
      text: JSON.stringify({
        ok: false,
        error: `Unsupported image format "${ext || '(none)'}" for "${relPath}". Supported: .png, .jpg, .jpeg, .webp, .gif.`,
      }),
    };
  }

  const buf = fs.readFileSync(absPath);
  if (buf.length > MAX_IMAGE_BYTES) {
    return {
      text: JSON.stringify({
        ok: false,
        error: `Image "${relPath}" is ${(buf.length / (1024 * 1024)).toFixed(1)} MB (limit 8 MB). Resize or crop before inspecting.`,
      }),
    };
  }

  const dims = ext === '.png' ? readPngDimensions(buf) : null;
  const meta: Record<string, any> = {
    ok: true,
    relativePath: relPath,
    mimeType,
    bytes: buf.length,
    ...(dims ? { width: dims.width, height: dims.height } : {}),
  };

  return {
    text: JSON.stringify(meta, null, 2),
    imageAttachment: {
      mimeType,
      data: buf.toString('base64'),
      relativePath: relPath,
    },
  };
}

export async function runVerifyHttpService(args: Record<string, any>): Promise<VerifyInspectToolResult> {
  const rawUrl = String(args.url || '').trim();
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { text: JSON.stringify({ ok: false, error: `Invalid URL: "${rawUrl}".` }) };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { text: JSON.stringify({ ok: false, error: `Unsupported protocol "${parsed.protocol}". Use http:// or https://.` }) };
  }

  const method = String(args.method || 'GET').trim().toUpperCase() || 'GET';
  const expectedStatus = args.expectedStatus !== undefined ? Number(args.expectedStatus) : undefined;
  const timeoutMs = Math.max(500, Math.min(30000, Number(args.timeoutMs ?? 5000) || 5000));
  const rawHeaders: Record<string, string> = {};
  if (args.headers && typeof args.headers === 'object') {
    for (const [k, v] of Object.entries(args.headers)) {
      if (v !== undefined && v !== null) rawHeaders[k] = String(v);
    }
  }
  const reqBody = args.body !== undefined && args.body !== null
    ? (typeof args.body === 'string' ? args.body : JSON.stringify(args.body))
    : undefined;
  if (reqBody && !Object.keys(rawHeaders).some((k) => k.toLowerCase() === 'content-type')) {
    rawHeaders['Content-Type'] = 'application/json';
  }

  const startedAt = Date.now();
  return new Promise((resolve) => {
    const client = parsed.protocol === 'https:' ? https : http;
    const req = client.request(
      parsed,
      { method, headers: rawHeaders, timeout: timeoutMs },
      (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          if (total < MAX_HTTP_BODY_PREVIEW * 2) {
            chunks.push(chunk);
            total += chunk.length;
          }
        });
        res.on('end', () => {
          const elapsedMs = Date.now() - startedAt;
          const status = res.statusCode ?? 0;
          const rawText = Buffer.concat(chunks).toString('utf8');
          const truncated = rawText.length > MAX_HTTP_BODY_PREVIEW;
          const bodyPreview = truncated
            ? `${rawText.slice(0, MAX_HTTP_BODY_PREVIEW)}\n... [truncated]`
            : rawText;
          const statusMatches = expectedStatus !== undefined ? status === expectedStatus : status >= 200 && status < 400;
          resolve({
            text: JSON.stringify(
              {
                ok: statusMatches,
                url: parsed.toString(),
                method,
                status,
                statusMessage: res.statusMessage || '',
                expectedStatus,
                elapsedMs,
                contentType: res.headers['content-type'] || '',
                bodyPreview,
              },
              null,
              2,
            ),
          });
        });
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error(`Request timed out after ${timeoutMs}ms`));
    });
    req.on('error', (err: any) => {
      resolve({
        text: JSON.stringify(
          {
            ok: false,
            url: parsed.toString(),
            method,
            elapsedMs: Date.now() - startedAt,
            error: err?.message || String(err),
          },
          null,
          2,
        ),
      });
    });
    if (reqBody) req.write(reqBody);
    req.end();
  });
}

export async function runCaptureAppWindow(
  workspaceRoot: string,
  args: Record<string, any>,
): Promise<VerifyInspectToolResult> {
  const delaySec = Math.max(0, Math.min(30, Number(args.delaySeconds ?? 0) || 0));
  if (delaySec > 0) {
    await new Promise((r) => setTimeout(r, Math.round(delaySec * 1000)));
  }

  const baseDir = workspaceRoot
    ? path.join(workspaceRoot, '.exovon', 'screenshots')
    : path.join(os.tmpdir(), 'exovon-screenshots');
  let absOut = path.join(baseDir, `window_${Date.now()}.png`);
  if (args.savePath && workspaceRoot) {
    const cleanRel = normalizeWorkspaceAgentPath(String(args.savePath), workspaceRoot);
    absOut = resolveSafeWorkspacePath(workspaceRoot, cleanRel, workspaceRoot);
  }
  fs.mkdirSync(path.dirname(absOut), { recursive: true });

  const windowTitle = String(args.windowTitle || '').trim();
  const candidates: Array<{ bin: string; buildArgs: () => Promise<string[]> }> = [];

  if (process.platform === 'linux') {
    if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
      return {
        text: JSON.stringify({
          ok: false,
          error: 'No DISPLAY or WAYLAND_DISPLAY session is active for desktop window capture.',
          fallbackHint: 'Export a rendered PNG frame from your app/headless test and inspect it with inspectImage(relativePath).',
        }),
      };
    }
    if (process.env.WAYLAND_DISPLAY) {
      candidates.push(
        { bin: 'grim', buildArgs: async () => [absOut] },
        { bin: 'spectacle', buildArgs: async () => ['-b', '-n', '-o', absOut] },
        { bin: 'gnome-screenshot', buildArgs: async () => ['-f', absOut] },
      );
    }
    if (process.env.DISPLAY) {
      candidates.push(
        {
          bin: 'import',
          buildArgs: async () => {
            if (windowTitle && (await commandExists('xdotool'))) {
              const found = await execFileAsync('xdotool', ['search', '--name', windowTitle], 2000);
              const wid = found.stdout.trim().split('\n').find(Boolean);
              if (wid) return ['-window', wid, absOut];
            }
            return ['-window', 'root', absOut];
          },
        },
        { bin: 'scrot', buildArgs: async () => (windowTitle ? ['-u', absOut] : [absOut]) },
        { bin: 'gnome-screenshot', buildArgs: async () => (windowTitle ? ['-w', '-f', absOut] : ['-f', absOut]) },
      );
    }
  } else if (process.platform === 'darwin') {
    candidates.push({ bin: 'screencapture', buildArgs: async () => ['-x', absOut] });
  }

  for (const cand of candidates) {
    if (!(await commandExists(cand.bin))) continue;
    const cmdArgs = await cand.buildArgs();
    const res = await execFileAsync(cand.bin, cmdArgs, 12000);
    if (res.ok && fs.existsSync(absOut)) {
      const buf = fs.readFileSync(absOut);
      const dims = readPngDimensions(buf);
      if (dims) {
        const relOut = workspaceRoot ? path.relative(workspaceRoot, absOut).replace(/\\/g, '/') : absOut;
        return {
          text: JSON.stringify(
            {
              ok: true,
              relativePath: relOut,
              backend: cand.bin,
              width: dims.width,
              height: dims.height,
            },
            null,
            2,
          ),
          imageAttachment: {
            mimeType: 'image/png',
            data: buf.toString('base64'),
            relativePath: relOut,
          },
        };
      }
    }
  }

  return {
    text: JSON.stringify({
      ok: false,
      error: `No compatible desktop window screenshot tool succeeded on ${process.platform} (${process.env.XDG_SESSION_TYPE || 'unknown session'}).`,
      fallbackHint: 'For websites use browserNavigate + browserScreenshot; for native games/GUI apps export a rendered PNG frame from a smoke flag or test and call inspectImage(relativePath).',
    }),
  };
}
