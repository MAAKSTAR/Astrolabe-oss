import * as vscode from 'vscode';
import { DriverCommandResult, InspectorProxy } from '../InspectorProxy';
import { normalizeTargetUrl } from './BrowserProxySupport';
import { saveScreenshotPng } from './browserScreenshotHelper';
import { captureUrlWithHeadlessChrome } from './nativePixelCapture';

export interface BrowserOpenOptions {
    preserveFocus?: boolean;
    viewColumn?: vscode.ViewColumn;
    waitMs?: number;
    forceReload?: boolean;
}

export interface BrowserOpenResult {
    ok: boolean;
    originalUrl: string;
    proxiedUrl: string;
    connected: boolean;
    title: string;
    url: string;
    error?: string;
}

export class BrowserDriverService {
    private static instance: BrowserDriverService | null = null;

    private proxy: InspectorProxy | null = null;
    private ownsProxy: boolean = false;
    private onInspectorEvent?: (data: any) => void;
    private lastTargetOrigin: string = '';
    private currentOriginalUrl: string = '';
    private currentProxiedUrl: string = '';
    private hasLiveInteraction: boolean = false;

    constructor(options?: { proxy?: InspectorProxy; onInspectorEvent?: (data: any) => void }) {
        if (options?.proxy) {
            this.proxy = options.proxy;
            this.ownsProxy = false;
        }
        this.onInspectorEvent = options?.onInspectorEvent;
    }

    public static getInstance(): BrowserDriverService {
        if (!BrowserDriverService.instance) {
            BrowserDriverService.instance = new BrowserDriverService();
        }
        return BrowserDriverService.instance;
    }

    public ensureProxy(): InspectorProxy {
        if (this.proxy) {
            return this.proxy;
        }
        if (InspectorProxy.activeProxy) {
            this.proxy = InspectorProxy.activeProxy;
            this.ownsProxy = false;
            return this.proxy;
        }
        this.proxy = new InspectorProxy((data) => this.onInspectorEvent?.(data));
        this.ownsProxy = true;
        return this.proxy;
    }

    public getStatus() {
        const active = this.proxy ?? InspectorProxy.activeProxy;
        return {
            active: !!active && active.getProxyPort() > 0,
            proxyPort: active?.getProxyPort() ?? 0,
            targetOrigin: active?.getTargetOrigin() ?? '',
            sseClients: active?.getSseClientCount() ?? 0,
            currentOriginalUrl: this.currentOriginalUrl,
            currentProxiedUrl: this.currentProxiedUrl,
        };
    }

    public async openOrNavigate(rawUrl: string, options?: BrowserOpenOptions): Promise<BrowserOpenResult> {
        let parsed: URL;
        try {
            parsed = normalizeTargetUrl(rawUrl);
        } catch (err: any) {
            return {
                ok: false,
                originalUrl: rawUrl,
                proxiedUrl: '',
                connected: false,
                title: '',
                url: '',
                error: err?.message || `Invalid URL: ${rawUrl}`,
            };
        }

        const proxy = this.ensureProxy();
        const originalUrl = parsed.toString();
        const proxiedUrl = await proxy.startTargetUrl(originalUrl);
        const sameOrigin = this.lastTargetOrigin === parsed.origin;
        const hasClient = proxy.getSseClientCount() > 0;

        this.lastTargetOrigin = parsed.origin;
        this.currentOriginalUrl = originalUrl;
        this.currentProxiedUrl = proxiedUrl;
        this.hasLiveInteraction = false;

        if (hasClient && sameOrigin && !options?.forceReload) {
            await proxy.sendDriverCommand('navigate', { url: proxiedUrl }, 5000);
            await new Promise((resolve) => setTimeout(resolve, 200));
        } else {
            await this.openSimpleBrowser(proxiedUrl, options);
        }

        const connected = await proxy.waitForSseClient(options?.waitMs ?? 4500);
        let title = '';
        let resolvedUrl = originalUrl;

        if (connected) {
            const snap = await proxy.sendDriverCommand('readPage', { maxTextChars: 400 }, 2500);
            if (snap.ok && snap.data) {
                title = snap.data.title || '';
                resolvedUrl = snap.data.url || originalUrl;
            }
        }

        return {
            ok: true,
            originalUrl,
            proxiedUrl,
            connected,
            title,
            url: resolvedUrl,
        };
    }

    private async openSimpleBrowser(proxiedUrl: string, options?: BrowserOpenOptions): Promise<void> {
        const showOptions = {
            preserveFocus: options?.preserveFocus ?? true,
            viewColumn: options?.viewColumn ?? vscode.ViewColumn.Beside,
        };
        try {
            await vscode.commands.executeCommand(
                'simpleBrowser.api.open',
                vscode.Uri.parse(proxiedUrl),
                showOptions
            );
        } catch {
            await vscode.commands.executeCommand('simpleBrowser.show', proxiedUrl, showOptions);
        }
    }

    private async runCommand(
        action: string,
        params: Record<string, any> = {},
        timeoutMs = 15000
    ): Promise<DriverCommandResult> {
        const proxy = this.proxy ?? InspectorProxy.activeProxy;
        if (!proxy || proxy.getProxyPort() === 0) {
            return {
                requestId: '',
                ok: false,
                error: 'No active browser session. Call openOrNavigate(url) first.',
            };
        }
        if (proxy.getSseClientCount() === 0) {
            const connected = await proxy.waitForSseClient(1500);
            if (!connected) {
                return {
                    requestId: '',
                    ok: false,
                    error: 'No browser page is currently connected. Call openOrNavigate(url) first.',
                };
            }
        }
        if (action === 'click' || action === 'type' || action === 'pressKey' || action === 'scroll') {
            this.hasLiveInteraction = true;
        }
        return proxy.sendDriverCommand(action, params, timeoutMs);
    }

    public moveCursor(params: { selector?: string; text?: string; x?: number; y?: number; label?: string }) {
        return this.runCommand('moveCursor', params);
    }

    public click(params: {
        selector?: string;
        text?: string;
        x?: number;
        y?: number;
        doubleClick?: boolean;
        label?: string;
    }) {
        return this.runCommand('click', params);
    }

    public type(params: {
        selector?: string;
        text?: string;
        x?: number;
        y?: number;
        value: string;
        clearFirst?: boolean;
        pressEnter?: boolean;
        label?: string;
    }) {
        return this.runCommand('type', params);
    }

    public pressKey(params: { key: string; selector?: string }) {
        return this.runCommand('pressKey', params);
    }

    public scroll(params: {
        direction?: 'down' | 'up' | 'top' | 'bottom';
        amount?: number;
        selector?: string;
        containerSelector?: string;
    } = {}) {
        return this.runCommand('scroll', params);
    }

    public readPage(params: { maxTextChars?: number } = {}) {
        return this.runCommand('readPage', params);
    }

    public wait(params: { selector?: string; ms?: number; timeoutMs?: number }) {
        const cmdTimeout = Math.max(15000, (params.timeoutMs ?? params.ms ?? 5000) + 2000);
        return this.runCommand('wait', params, cmdTimeout);
    }

    public highlight(params: { selector: string; label?: string }) {
        return this.runCommand('highlight', params);
    }

    public async screenshot(params: {
        delaySeconds?: number;
        afterSeconds?: number;
        selector?: string;
        savePath?: string;
        openInEditor?: boolean;
        captureMode?: 'auto' | 'native' | 'liveDom';
    } = {}): Promise<{
        ok: boolean;
        relativePath?: string;
        absPath?: string;
        width?: number;
        height?: number;
        url?: string;
        title?: string;
        canvasCount?: number;
        delayedSeconds?: number;
        backend?: 'chrome-headless' | 'live-dom';
        base64Data?: string;
        error?: string;
    }> {
        const rawDelay = Number(params.delaySeconds ?? params.afterSeconds ?? 0);
        const delaySeconds = Number.isFinite(rawDelay) ? Math.min(120, Math.max(0, rawDelay)) : 0;
        const timeoutMs = Math.round(delaySeconds * 1000) + 20000;

        const targetUrlForNative = this.currentOriginalUrl || this.currentProxiedUrl;
        const canTryNative =
            params.captureMode === 'native' ||
            (params.captureMode !== 'liveDom' && !this.hasLiveInteraction && !params.selector && Boolean(targetUrlForNative));

        if (canTryNative) {
            const nativeShot = await captureUrlWithHeadlessChrome({
                url: targetUrlForNative,
                delaySeconds,
            });
            if (nativeShot?.pngBase64) {
                const saved = saveScreenshotPng(nativeShot.pngBase64, params.savePath);
                if (params.openInEditor) {
                    void vscode.commands.executeCommand('vscode.open', vscode.Uri.file(saved.absPath));
                }
                return {
                    ok: true,
                    relativePath: saved.relativePath,
                    absPath: saved.absPath,
                    width: nativeShot.width,
                    height: nativeShot.height,
                    url: this.currentOriginalUrl || targetUrlForNative,
                    delayedSeconds: delaySeconds,
                    backend: 'chrome-headless',
                    base64Data: nativeShot.pngBase64,
                };
            }
        }

        const res = await this.runCommand(
            'screenshot',
            { delaySeconds, selector: params.selector },
            timeoutMs
        );
        if (!res.ok || !res.data?.pngBase64) {
            return {
                ok: false,
                error: res.error || 'Failed to capture browser screenshot.',
            };
        }
        const saved = saveScreenshotPng(res.data.pngBase64, params.savePath);
        if (params.openInEditor) {
            void vscode.commands.executeCommand('vscode.open', vscode.Uri.file(saved.absPath));
        }
        return {
            ok: true,
            relativePath: saved.relativePath,
            absPath: saved.absPath,
            width: res.data.width,
            height: res.data.height,
            url: res.data.url,
            title: res.data.title,
            canvasCount: res.data.canvasCount,
            delayedSeconds: res.data.delayedSeconds ?? delaySeconds,
            backend: 'live-dom',
            base64Data: res.data.pngBase64,
        };
    }

    public async renderHtml(params: { title?: string; html: string }): Promise<BrowserOpenResult> {
        const html = String(params.html || '');
        if (!html.trim()) {
            return {
                ok: false,
                originalUrl: '',
                proxiedUrl: '',
                connected: false,
                title: '',
                url: '',
                error: 'Missing html content for renderHtml.',
            };
        }
        const proxy = this.ensureProxy();
        const title = String(params.title || 'Live HTML Preview').trim() || 'Live HTML Preview';
        const previewUrl = await proxy.registerHtmlPreview(title, html);
        const hasClient = proxy.getSseClientCount() > 0;
        this.lastTargetOrigin = `http://127.0.0.1:${proxy.getProxyPort()}`;
        this.currentOriginalUrl = previewUrl;
        this.currentProxiedUrl = previewUrl;
        this.hasLiveInteraction = false;

        if (hasClient) {
            await proxy.sendDriverCommand('navigate', { url: previewUrl }, 5000);
            await new Promise((r) => setTimeout(r, 150));
        } else {
            await this.openSimpleBrowser(previewUrl, { preserveFocus: true });
        }
        const connected = await proxy.waitForSseClient(4500);
        return {
            ok: true,
            originalUrl: previewUrl,
            proxiedUrl: previewUrl,
            connected,
            title,
            url: previewUrl,
        };
    }

    public dispose(): void {
        if (this.proxy && this.ownsProxy) {
            this.proxy.stop();
        }
        this.proxy = null;
        this.ownsProxy = false;
    }
}
