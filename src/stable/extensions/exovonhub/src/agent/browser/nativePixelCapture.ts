import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';

export interface NativePixelCaptureOptions {
  url: string;
  delaySeconds?: number;
  width?: number;
  height?: number;
  chromePath?: string;
}

export interface NativePixelCaptureResult {
  pngBase64: string;
  width: number;
  height: number;
  backend: 'chrome-headless';
}

const CHROME_CANDIDATES = [
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
];

export function findChromeExecutable(candidates: string[] = CHROME_CANDIDATES): string | null {
  for (const candidate of candidates) {
    try {
      if (candidate && fs.existsSync(candidate)) {
        return candidate;
      }
    } catch {
      // Ignore inaccessible paths
    }
  }
  return null;
}

export function readPngDimensions(buffer: Buffer): { width: number; height: number } | null {
  if (!Buffer.isBuffer(buffer) || buffer.length < 24) {
    return null;
  }
  // PNG 8-byte signature check
  const pngSig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < pngSig.length; i++) {
    if (buffer[i] !== pngSig[i]) return null;
  }
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (width <= 0 || height <= 0) return null;
  return { width, height };
}

function runHeadlessShot(
  chromeBin: string,
  args: string[],
  timeoutMs: number,
): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(chromeBin, args, { timeout: timeoutMs }, (err) => {
      resolve(!err);
    });
  });
}

/**
 * Captures real compositor pixels of a URL using headless Chrome/Chromium,
 * supporting full external CSS, fonts, SVG, and WebGL canvases. Returns null cleanly
 * if no headless binary exists or capture fails so callers can fall back to live DOM capture.
 */
export async function captureUrlWithHeadlessChrome(
  options: NativePixelCaptureOptions,
): Promise<NativePixelCaptureResult | null> {
  const url = String(options.url || '').trim();
  if (!/^https?:\/\//i.test(url)) {
    return null;
  }

  const chromeBin = options.chromePath || findChromeExecutable();
  if (!chromeBin) {
    return null;
  }

  const width = Math.max(320, Math.min(2560, Math.round(options.width ?? 1280)));
  const height = Math.max(240, Math.min(2560, Math.round(options.height ?? 840)));
  const delayMs = Math.max(800, Math.round((options.delaySeconds ?? 0) * 1000));
  const virtualBudgetMs = Math.min(30000, delayMs + 800);
  const timeoutMs = Math.max(12000, virtualBudgetMs + 8000);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'astrolabe-shot-'));
  const outPng = path.join(tmpDir, 'capture.png');

  const baseArgs = [
    '--headless=new',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--hide-scrollbars',
    '--run-all-compositor-stages-before-draw',
    `--window-size=${width},${height}`,
    `--virtual-time-budget=${virtualBudgetMs}`,
    `--screenshot=${outPng}`,
  ];

  try {
    // Pass 1: allow native GPU / WebGL composition
    const gpuOk = await runHeadlessShot(
      chromeBin,
      [...baseArgs, '--enable-webgl', '--ignore-gpu-blocklist', url],
      timeoutMs,
    );
    let buffer: Buffer | null = null;
    if (gpuOk && fs.existsSync(outPng)) {
      const candidate = fs.readFileSync(outPng);
      if (readPngDimensions(candidate)) {
        buffer = candidate;
      }
    }

    // Pass 2: software SwiftShader fallback when headless GPU fails in restricted sessions
    if (!buffer) {
      try {
        if (fs.existsSync(outPng)) fs.unlinkSync(outPng);
      } catch {
        // Ignore cleanup failure before retry
      }
      const swOk = await runHeadlessShot(
        chromeBin,
        [...baseArgs, '--use-gl=angle', '--use-angle=swiftshader-webgl', '--enable-unsafe-swiftshader', url],
        timeoutMs,
      );
      if (swOk && fs.existsSync(outPng)) {
        const candidate = fs.readFileSync(outPng);
        if (readPngDimensions(candidate)) {
          buffer = candidate;
        }
      }
    }

    if (!buffer) return null;
    const dims = readPngDimensions(buffer);
    if (!dims) return null;

    return {
      pngBase64: buffer.toString('base64'),
      width: dims.width,
      height: dims.height,
      backend: 'chrome-headless',
    };
  } catch {
    return null;
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Ignore temp dir cleanup errors
    }
  }
}
