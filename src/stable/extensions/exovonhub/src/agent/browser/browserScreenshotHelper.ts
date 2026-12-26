import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

export interface SavedScreenshotFile {
    absPath: string;
    relativePath: string;
}

/**
 * Persists a PNG base64 capture into `.exovon/screenshots/` inside the active
 * workspace (or OS temp folder when no workspace is open).
 */
export function saveScreenshotPng(base64Png: string, customPath?: string): SavedScreenshotFile {
    const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
    const baseDir = wsRoot
        ? path.join(wsRoot, '.exovon', 'screenshots')
        : path.join(os.tmpdir(), 'exovon-screenshots');

    const safeName = `shot_${Date.now()}.png`;
    let absPath = path.join(baseDir, safeName);
    if (customPath && wsRoot) {
        const resolved = path.resolve(wsRoot, customPath);
        const rel = path.relative(wsRoot, resolved);
        if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
            absPath = resolved;
        }
    }

    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, Buffer.from(base64Png, 'base64'));

    const relativePath = wsRoot ? path.relative(wsRoot, absPath).replace(/\\/g, '/') : absPath;
    return { absPath, relativePath };
}

/**
 * Checks whether the active model can safely receive `inlineData` / `image_url`
 * vision parts without triggering `Image input is not supported` errors.
 */
export function canModelAcceptVision(
    modelId: string,
    opts?: { mmprojPath?: string; modality?: string }
): boolean {
    const raw = String(modelId || '').trim();
    const lower = raw.toLowerCase();
    if (!lower) return false;

    if (opts?.modality && ['vision', 'multimodal', 'vlm'].includes(opts.modality.toLowerCase())) {
        return true;
    }
    if (opts?.mmprojPath && opts.mmprojPath.trim().length > 0) {
        return true;
    }

    // Cloud models known to reject image parts
    if (lower.startsWith('deepseek') || lower.startsWith('mimo')) {
        return false;
    }

    // Gemini and mainstream cloud multimodal models
    if (
        lower.startsWith('gemini') ||
        lower.includes('gpt-4o') ||
        lower.includes('gpt-4.1') ||
        lower.includes('gpt-5') ||
        lower.includes('claude-3') ||
        lower.includes('claude-sonnet-4') ||
        lower.includes('claude-opus-4')
    ) {
        return true;
    }

    // Local GGUF models via exovon-daemon auto-attach companion --mmproj when available.
    // Let local models attempt vision cleanly; executeOpenAiStream strips image parts and
    // retries automatically if the runtime reports missing mmproj.
    if (lower.startsWith('local:') || lower === 'local-custom-model') {
        return true;
    }

    return false;
}
