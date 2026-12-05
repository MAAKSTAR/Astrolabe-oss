import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

export interface SystemUpdateStatus {
  hasUpdate: boolean;
  currentVersion: string;
  latestVersion: string;
  message: string;
  downloadUrl?: string;
  assetSize?: number;
  releaseNotes?: string;
  assetPending?: boolean;
}

export interface SystemUpdateProgress {
  active: boolean;
  stage: 'downloading' | 'extracting' | 'applying' | 'completed' | 'error';
  percent: number;
  downloadedBytes: number;
  totalBytes: number;
  speedBytesPerSec?: number;
  message: string;
}

const REPO_SLUG = 'MAAKSTAR/Astrolabe-oss';

export function compareSemver(a: string, b: string): number {
  const parse = (v: string): [number, number, number] => {
    const clean = v.trim().replace(/^v/i, '').split('-')[0];
    const parts = clean.split('.').map((n) => parseInt(n, 10));
    return [
      Number.isFinite(parts[0]) ? parts[0] : 0,
      Number.isFinite(parts[1]) ? parts[1] : 0,
      Number.isFinite(parts[2]) ? parts[2] : 0,
    ];
  };
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] > pb[i]) return 1;
    if (pa[i] < pb[i]) return -1;
  }
  return 0;
}

export function parseTagFromRedirectUrl(url: string): string {
  const match = url.match(/\/releases\/tag\/([^/?#]+)/i);
  return match ? decodeURIComponent(match[1]) : '';
}

export function selectPlatformReleaseAsset(
  assets: Array<{ name?: string; browser_download_url?: string; size?: number }> | undefined,
  platform: NodeJS.Platform = process.platform,
): { name: string; url: string; size?: number } | undefined {
  if (!Array.isArray(assets)) return undefined;
  const needle = platform === 'win32' ? 'windows-x64.zip' : 'linux-x64.tar.gz';
  const match = assets.find((a) => typeof a?.name === 'string' && a.name.toLowerCase().includes(needle));
  if (!match || !match.browser_download_url || !match.name) return undefined;
  return {
    name: match.name,
    url: match.browser_download_url,
    size: typeof match.size === 'number' ? match.size : undefined,
  };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function readCurrentAppVersion(extensionPath: string): string {
  try {
    const pkgJsonPath = path.join(extensionPath, 'package.json');
    if (fs.existsSync(pkgJsonPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
      if (typeof pkg.version === 'string' && pkg.version.trim()) {
        const v = pkg.version.trim();
        return v.startsWith('v') ? v : `v${v}`;
      }
    }
  } catch {
    // ignore
  }
  return 'v2.0.0';
}

export class AppUpdateService {
  private static isUpdating = false;

  public static async checkForUpdates(extensionPath: string): Promise<SystemUpdateStatus> {
    const currentVersion = readCurrentAppVersion(extensionPath);
    const platformAssetName = process.platform === 'win32' ? 'astrolabe-windows-x64.zip' : 'astrolabe-linux-x64.tar.gz';

    let latestVersion = '';
    let releaseNotes = '';
    let downloadUrl: string | undefined;
    let assetSize: number | undefined;

    try {
      const res = await fetch(`https://api.github.com/repos/${REPO_SLUG}/releases/latest`, {
        headers: { 'User-Agent': 'Astrolabe-IDE', Accept: 'application/vnd.github+json' },
      });
      if (res.ok) {
        const release: any = await res.json();
        latestVersion = String(release?.tag_name || '').trim();
        releaseNotes = String(release?.body || '');
        const asset = selectPlatformReleaseAsset(release?.assets);
        if (asset) {
          downloadUrl = asset.url;
          assetSize = asset.size;
        }
      } else if (res.status !== 403 && res.status !== 429) {
        throw new Error(`GitHub returned HTTP ${res.status}`);
      }
    } catch (err: any) {
      if (!err?.message?.includes('403') && !err?.message?.includes('429')) {
        // Fall through to HTML redirect check below if network/rate-limit allows
      }
    }

    // Fallback when GitHub REST API is rate-limited (403/429)
    if (!latestVersion) {
      const webRes = await fetch(`https://github.com/${REPO_SLUG}/releases/latest`, {
        headers: { 'User-Agent': 'Astrolabe-IDE' },
        redirect: 'follow',
      });
      if (!webRes.ok) {
        throw new Error(`GitHub release lookup failed (HTTP ${webRes.status})`);
      }
      latestVersion = parseTagFromRedirectUrl(webRes.url);
      if (latestVersion) {
        const candidateUrl = `https://github.com/${REPO_SLUG}/releases/download/${encodeURIComponent(latestVersion)}/${platformAssetName}`;
        try {
          const headRes = await fetch(candidateUrl, {
            method: 'HEAD',
            headers: { 'User-Agent': 'Astrolabe-IDE' },
            redirect: 'follow',
          });
          if (headRes.ok) {
            downloadUrl = candidateUrl;
            const len = Number(headRes.headers.get('content-length') || 0);
            if (Number.isFinite(len) && len > 0) assetSize = len;
          }
        } catch {
          // asset may still be building in CI
        }
      }
    }

    if (!latestVersion) {
      return {
        hasUpdate: false,
        currentVersion,
        latestVersion: currentVersion,
        message: `Astrolabe is up to date (${currentVersion}).`,
      };
    }

    const isNewer = compareSemver(latestVersion, currentVersion) > 0;
    if (!isNewer) {
      return {
        hasUpdate: false,
        currentVersion,
        latestVersion,
        message: `Astrolabe is up to date (${currentVersion}).`,
        releaseNotes,
      };
    }

    if (!downloadUrl) {
      return {
        hasUpdate: false,
        assetPending: true,
        currentVersion,
        latestVersion,
        message: `Release ${latestVersion} is published, but ${platformAssetName} is still building in CI.`,
        releaseNotes,
      };
    }

    return {
      hasUpdate: true,
      currentVersion,
      latestVersion,
      message: `New release ${latestVersion} is available!${assetSize ? ` (${formatBytes(assetSize)})` : ''}`,
      downloadUrl,
      assetSize,
      releaseNotes,
    };
  }

  public static async installUpdate(params: {
    downloadUrl: string;
    expectedSize?: number;
    latestVersion?: string;
    onProgress: (p: SystemUpdateProgress) => void;
    onStatus: (s: Partial<SystemUpdateStatus> & { hasUpdate: boolean; message: string }) => void;
  }): Promise<void> {
    if (this.isUpdating) {
      vscode.window.showInformationMessage('An Astrolabe update is already downloading.');
      return;
    }

    const { downloadUrl, expectedSize, latestVersion, onProgress, onStatus } = params;
    if (!downloadUrl || (!downloadUrl.endsWith('.tar.gz') && !downloadUrl.endsWith('.zip'))) {
      const msg = 'Invalid update archive URL (expected .tar.gz or .zip package).';
      vscode.window.showErrorMessage(msg);
      onStatus({ hasUpdate: false, message: msg });
      return;
    }

    this.isUpdating = true;
    const isWindows = process.platform === 'win32';
    const defaultLinuxInstallDir = path.join(os.homedir(), '.local', 'share', 'astrolabe');
    const installDir =
      !isWindows && fs.existsSync(defaultLinuxInstallDir)
        ? defaultLinuxInstallDir
        : path.dirname(path.dirname(process.execPath));

    const tmpDir = os.tmpdir();
    const archiveExt = isWindows ? 'zip' : 'tar.gz';
    const partArchive = path.join(tmpDir, `astrolabe-update-${Date.now()}.${archiveExt}.part`);
    const tmpArchive = path.join(tmpDir, `astrolabe-update-${Date.now()}.${archiveExt}`);
    const stageDir = path.join(tmpDir, `astrolabe-stage-${Date.now()}`);

    try {
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Updating Astrolabe${latestVersion ? ` to ${latestVersion}` : ''}...`,
          cancellable: false,
        },
        async (progress) => {
          let lastReportedPct = 0;
          const emit = (p: SystemUpdateProgress) => {
            onProgress(p);
            const delta = Math.max(0, p.percent - lastReportedPct);
            if (p.percent > lastReportedPct) {
              lastReportedPct = p.percent;
            }
            progress.report({ increment: delta, message: p.message });
          };

          emit({
            active: true,
            stage: 'downloading',
            percent: 0,
            downloadedBytes: 0,
            totalBytes: expectedSize || 0,
            message: 'Connecting to GitHub release...',
          });

          const resp = await fetch(downloadUrl, {
            headers: { 'User-Agent': 'Astrolabe-IDE' },
            redirect: 'follow',
          });
          if (!resp.ok) {
            throw new Error(`Download failed with HTTP ${resp.status}`);
          }

          const contentType = (resp.headers.get('content-type') || '').toLowerCase();
          if (contentType.includes('text/html')) {
            throw new Error('Download returned an HTML page instead of a release archive.');
          }

          const headerLen = Number(resp.headers.get('content-length') || 0);
          const totalBytes = Number.isFinite(headerLen) && headerLen > 0 ? headerLen : expectedSize || 0;

          if (!resp.body) {
            throw new Error('Empty response body while downloading update.');
          }

          const writer = fs.createWriteStream(partArchive);
          const reader = resp.body.getReader();
          let downloadedBytes = 0;
          const startTime = Date.now();
          let lastEmitTime = 0;

          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              if (value && value.byteLength > 0) {
                downloadedBytes += value.byteLength;
                if (!writer.write(Buffer.from(value))) {
                  await new Promise<void>((resolve) => writer.once('drain', resolve));
                }
                const now = Date.now();
                if (now - lastEmitTime >= 150) {
                  lastEmitTime = now;
                  const elapsedSec = Math.max(0.1, (now - startTime) / 1000);
                  const speed = downloadedBytes / elapsedSec;
                  const pct =
                    totalBytes > 0
                      ? Math.min(85, Math.round((downloadedBytes / totalBytes) * 85))
                      : Math.min(80, Math.round((downloadedBytes / (180 * 1024 * 1024)) * 80));
                  const sizeLabel =
                    totalBytes > 0
                      ? `${formatBytes(downloadedBytes)} / ${formatBytes(totalBytes)}`
                      : formatBytes(downloadedBytes);
                  emit({
                    active: true,
                    stage: 'downloading',
                    percent: pct,
                    downloadedBytes,
                    totalBytes,
                    speedBytesPerSec: speed,
                    message: `Downloading (${sizeLabel} · ${formatBytes(speed)}/s)...`,
                  });
                }
              }
            }
          } finally {
            await new Promise<void>((resolve, reject) => {
              writer.on('error', reject);
              writer.end(() => resolve());
            });
          }

          fs.renameSync(partArchive, tmpArchive);

          emit({
            active: true,
            stage: 'extracting',
            percent: 88,
            downloadedBytes,
            totalBytes: totalBytes || downloadedBytes,
            message: 'Extracting release package...',
          });

          fs.mkdirSync(stageDir, { recursive: true });
          if (!isWindows) {
            await execAsync(`tar -xzf "${tmpArchive}" -C "${stageDir}"`);
          } else {
            const psExtract = `Expand-Archive -Path '${tmpArchive.replace(/'/g, "''")}' -DestinationPath '${stageDir.replace(/'/g, "''")}' -Force`;
            await execAsync(`powershell -NoProfile -Command "${psExtract}"`);
          }

          const stagedRoot = resolveExtractedRoot(stageDir);
          if (!stagedRoot) {
            throw new Error('Downloaded archive did not contain a valid Astrolabe installation.');
          }

          emit({
            active: true,
            stage: 'applying',
            percent: 95,
            downloadedBytes,
            totalBytes: totalBytes || downloadedBytes,
            message: 'Applying update...',
          });

          let pendingWinScriptPath: string | null = null;
          if (!isWindows) {
            // Unlink running binaries first on Linux so replacing ELF files never fails with ETXTBSY.
            for (const rel of ['astrolabe', path.join('bin', 'astrolabe'), path.join('daemon', 'exovon-daemon'), path.join('resources', 'app', 'daemon', 'exovon-daemon')]) {
              const target = path.join(installDir, rel);
              try {
                if (fs.existsSync(target)) fs.unlinkSync(target);
              } catch {
                // ignore if not present or permission denied
              }
            }
            await execAsync(`cp -a "${stagedRoot}/." "${installDir}/"`);
            await execAsync(
              `chmod +x "${path.join(installDir, 'astrolabe')}" "${path.join(installDir, 'bin', 'astrolabe')}" "${path.join(installDir, 'daemon', 'exovon-daemon')}" "${path.join(installDir, 'resources', 'app', 'daemon', 'exovon-daemon')}" 2>/dev/null || true`,
            );
            cleanupPaths([tmpArchive, stageDir]);
          } else {
            // On Windows, locked .exe/.dll files must be swapped after the current IDE PID exits.
            pendingWinScriptPath = path.join(tmpDir, `astrolabe-apply-${Date.now()}.ps1`);
            const exePath = path.join(installDir, 'astrolabe.exe');
            const script = [
              `Wait-Process -Id ${process.pid} -Timeout 30 -ErrorAction SilentlyContinue`,
              `Start-Sleep -Milliseconds 400`,
              `Copy-Item -Path '${stagedRoot.replace(/'/g, "''")}\\*' -Destination '${installDir.replace(/'/g, "''")}' -Recurse -Force`,
              `Remove-Item -Path '${tmpArchive.replace(/'/g, "''")}' -Force -ErrorAction SilentlyContinue`,
              `Remove-Item -Path '${stageDir.replace(/'/g, "''")}' -Recurse -Force -ErrorAction SilentlyContinue`,
              `if (Test-Path '${exePath.replace(/'/g, "''")}') { Start-Process -FilePath '${exePath.replace(/'/g, "''")}' }`,
              `Remove-Item -Path $MyInvocation.MyCommand.Path -Force -ErrorAction SilentlyContinue`,
            ].join('\r\n');
            fs.writeFileSync(pendingWinScriptPath, script, 'utf8');
          }

          emit({
            active: false,
            stage: 'completed',
            percent: 100,
            downloadedBytes,
            totalBytes: totalBytes || downloadedBytes,
            message: `Update ${latestVersion || ''} applied! Restart Astrolabe to finish.`.trim(),
          });

          onStatus({
            hasUpdate: false,
            currentVersion: latestVersion || readCurrentAppVersion(path.join(installDir, 'resources', 'app', 'extensions', 'exovonhub')),
            latestVersion: latestVersion || '',
            message: 'Update applied successfully! Restart Astrolabe to use the new version.',
          });

          const choice = await vscode.window.showInformationMessage(
            `Astrolabe ${latestVersion || ''} update is ready! Restart now to launch the updated version.`,
            'Restart Now',
            'Later',
          );
          if (choice === 'Restart Now') {
            if (!isWindows) {
              const relaunchBin = fs.existsSync(path.join(installDir, 'astrolabe'))
                ? path.join(installDir, 'astrolabe')
                : process.execPath;
              const child = cp.spawn(relaunchBin, ['--no-sandbox'], { detached: true, stdio: 'ignore' });
              child.unref();
            } else if (pendingWinScriptPath) {
              const child = cp.spawn(
                'powershell',
                ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', pendingWinScriptPath],
                { detached: true, stdio: 'ignore' },
              );
              child.unref();
            }
            await vscode.commands.executeCommand('workbench.action.quit');
          } else if (pendingWinScriptPath) {
            const child = cp.spawn(
              'powershell',
              ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', pendingWinScriptPath],
              { detached: true, stdio: 'ignore' },
            );
            child.unref();
          }
        },
      );
    } catch (err: any) {
      cleanupPaths([partArchive, tmpArchive, stageDir]);
      const errMsg = `Update installation failed: ${err?.message || String(err)}`;
      vscode.window.showErrorMessage(errMsg);
      onProgress({
        active: false,
        stage: 'error',
        percent: 0,
        downloadedBytes: 0,
        totalBytes: 0,
        message: errMsg,
      });
      onStatus({ hasUpdate: false, message: errMsg });
    } finally {
      this.isUpdating = false;
    }
  }
}

function resolveExtractedRoot(stageDir: string): string | null {
  if (fs.existsSync(path.join(stageDir, 'resources', 'app'))) {
    return stageDir;
  }
  const nested = path.join(stageDir, 'astrolabe');
  if (fs.existsSync(path.join(nested, 'resources', 'app'))) {
    return nested;
  }
  return null;
}

function cleanupPaths(paths: string[]): void {
  for (const p of paths) {
    try {
      if (fs.existsSync(p)) {
        fs.rmSync(p, { recursive: true, force: true });
      }
    } catch {
      // ignore
    }
  }
}

function execAsync(command: string): Promise<void> {
  return new Promise((resolve, reject) => {
    cp.exec(command, { maxBuffer: 1024 * 1024 * 8 }, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}
