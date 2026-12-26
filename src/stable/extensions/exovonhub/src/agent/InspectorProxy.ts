import * as http from 'http';
import {
    DriverCommandResult,
    forwardHttpRequest,
    forwardWsUpgrade,
    injectBrowserScripts,
    isLocalHostName,
    normalizeTargetUrl,
    wrapRenderedHtmlDocument,
} from './browser/BrowserProxySupport';

export type { DriverCommandResult };

interface PendingCommand {
    resolve: (result: DriverCommandResult) => void;
    timer: NodeJS.Timeout;
}

interface SseWaiter {
    resolve: (connected: boolean) => void;
    timer: NodeJS.Timeout;
}

export class InspectorProxy {
    public static activeProxy: InspectorProxy | null = null;

    private server: http.Server | null = null;
    private targetPort: number = 0;
    private targetOrigin: string = '';
    private proxyPort: number = 0;
    private inspectorEnabled: boolean = true;
    private onElementSelected: (elementData: any) => void;
    private sseClients: http.ServerResponse[] = [];
    private sseWaiters: SseWaiter[] = [];
    private pendingCommands = new Map<string, PendingCommand>();
    private htmlPreviews = new Map<string, string>();
    private commandSeq: number = 0;

    constructor(onElementSelected: (elementData: any) => void) {
        this.onElementSelected = onElementSelected;
        InspectorProxy.activeProxy = this;
    }

    public getProxyPort(): number {
        return this.proxyPort;
    }

    public getTargetOrigin(): string {
        return this.targetOrigin;
    }

    public getSseClientCount(): number {
        return this.sseClients.length;
    }

    public setInspectorEnabled(enabled: boolean): void {
        this.inspectorEnabled = enabled;
        this.pushSSEEvent('inspectorMode', { enabled });
    }

    public pushSSEEvent(type: string, payload: any): void {
        const data = JSON.stringify({ type, ...payload });
        this.sseClients.forEach((client) => {
            try {
                client.write(`data: ${data}\n\n`);
            } catch {
                // Ignore closed client write errors
            }
        });
    }

    public waitForSseClient(timeoutMs = 5000): Promise<boolean> {
        if (this.sseClients.length > 0) {
            return Promise.resolve(true);
        }
        return new Promise((resolve) => {
            const waiter: SseWaiter = {
                resolve,
                timer: setTimeout(() => {
                    this.sseWaiters = this.sseWaiters.filter((w) => w !== waiter);
                    resolve(this.sseClients.length > 0);
                }, timeoutMs),
            };
            this.sseWaiters.push(waiter);
        });
    }

    public sendDriverCommand(
        action: string,
        params: Record<string, any> = {},
        timeoutMs = 15000
    ): Promise<DriverCommandResult> {
        if (this.sseClients.length === 0) {
            return Promise.resolve({
                requestId: '',
                ok: false,
                error: 'No active browser SSE client connected',
            });
        }

        const requestId = `drv_${++this.commandSeq}_${Date.now()}`;
        return new Promise((resolve) => {
            const timer = setTimeout(() => {
                this.pendingCommands.delete(requestId);
                resolve({
                    requestId,
                    ok: false,
                    error: `Browser command '${action}' timed out after ${timeoutMs}ms`,
                });
            }, timeoutMs);

            this.pendingCommands.set(requestId, { resolve, timer });
            this.pushSSEEvent('driverCommand', { requestId, action, params });
        });
    }

    public async start(targetPort: number): Promise<number> {
        this.targetPort = targetPort;
        this.targetOrigin = `http://localhost:${targetPort}`;
        this.inspectorEnabled = true;
        return this.ensureServer();
    }

    public async registerHtmlPreview(title: string, html: string): Promise<string> {
        const id = `p${++this.commandSeq}_${Date.now()}`;
        this.htmlPreviews.set(id, wrapRenderedHtmlDocument(title, html));
        if (this.htmlPreviews.size > 16) {
            const oldestKey = this.htmlPreviews.keys().next().value;
            if (oldestKey) this.htmlPreviews.delete(oldestKey);
        }
        const proxyPort = await this.ensureServer();
        if (!this.targetOrigin) {
            this.targetOrigin = `http://127.0.0.1:${proxyPort}`;
        }
        return `http://127.0.0.1:${proxyPort}/__exovon_html/${id}`;
    }

    public async startTargetUrl(rawUrl: string): Promise<string> {
        const parsed = normalizeTargetUrl(rawUrl);
        if (this.server === null) {
            this.inspectorEnabled = false;
        }
        if (isLocalHostName(parsed.hostname)) {
            const port = parsed.port ? parseInt(parsed.port, 10) : (parsed.protocol === 'https:' ? 443 : 80);
            this.targetPort = port;
            this.targetOrigin = `${parsed.protocol}//${parsed.hostname}:${port}`;
        } else {
            this.targetPort = 0;
            this.targetOrigin = parsed.origin;
        }
        const proxyPort = await this.ensureServer();
        return `http://127.0.0.1:${proxyPort}${parsed.pathname}${parsed.search}${parsed.hash}`;
    }

    private ensureServer(): Promise<number> {
        if (this.server && this.proxyPort) {
            return Promise.resolve(this.proxyPort);
        }

        this.server = http.createServer((req, res) => this.handleRequest(req, res));
        this.server.on('upgrade', (req, socket, head) => forwardWsUpgrade(this.targetOrigin, req, socket, head));

        return new Promise((resolve, reject) => {
            this.server?.listen(0, '127.0.0.1', () => {
                const address = this.server?.address();
                if (address && typeof address !== 'string') {
                    this.proxyPort = address.port;
                    console.log(`Inspector Proxy running on port ${this.proxyPort}, forwarding to ${this.targetOrigin}`);
                    resolve(this.proxyPort);
                } else {
                    reject(new Error('Failed to bind proxy server'));
                }
            });
            this.server?.on('error', (err) => reject(err));
        });
    }

    public stop(): void {
        for (const [requestId, pending] of this.pendingCommands.entries()) {
            clearTimeout(pending.timer);
            pending.resolve({ requestId, ok: false, error: 'InspectorProxy stopped' });
        }
        this.pendingCommands.clear();

        for (const waiter of this.sseWaiters.splice(0, this.sseWaiters.length)) {
            clearTimeout(waiter.timer);
            waiter.resolve(false);
        }

        if (this.server) {
            this.sseClients.forEach((c) => c.end());
            this.sseClients = [];
            if ((this.server as any).closeAllConnections) {
                (this.server as any).closeAllConnections();
            }
            this.server.close();
            this.server = null;
            this.proxyPort = 0;
        }
    }

    private handleRequest(clientReq: http.IncomingMessage, clientRes: http.ServerResponse): void {
        const reqUrl = new URL(clientReq.url || '/', 'http://127.0.0.1');
        const pathname = reqUrl.pathname;

        if (clientReq.method === 'GET' && pathname === '/__exovon_sse') {
            clientRes.writeHead(200, {
                'Content-Type': 'text/event-stream',
                'Cache-Control': 'no-cache',
                'Connection': 'keep-alive',
                'Access-Control-Allow-Origin': '*',
            });
            clientRes.write(': connected\n\n');
            this.sseClients.push(clientRes);
            for (const waiter of this.sseWaiters.splice(0, this.sseWaiters.length)) {
                clearTimeout(waiter.timer);
                waiter.resolve(true);
            }
            clientReq.on('close', () => {
                this.sseClients = this.sseClients.filter((c) => c !== clientRes);
            });
            return;
        }

        if (clientReq.method === 'POST' && pathname === '/__exovon_inspector') {
            this.readJsonBody(clientReq, clientRes, (data) => {
                this.onElementSelected(data);
            });
            return;
        }

        if (clientReq.method === 'POST' && pathname === '/__exovon_browser_result') {
            this.readJsonBody(clientReq, clientRes, (data: DriverCommandResult) => {
                if (data && data.requestId) {
                    const pending = this.pendingCommands.get(data.requestId);
                    if (pending) {
                        clearTimeout(pending.timer);
                        this.pendingCommands.delete(data.requestId);
                        pending.resolve({
                            requestId: data.requestId,
                            ok: !!data.ok,
                            data: data.data,
                            error: data.error ?? null,
                        });
                    }
                }
            });
            return;
        }

        if (
            clientReq.method === 'OPTIONS' &&
            (pathname === '/__exovon_inspector' || pathname === '/__exovon_browser_result')
        ) {
            clientRes.writeHead(204, {
                'Access-Control-Allow-Origin': '*',
                'Access-Control-Allow-Methods': 'POST, OPTIONS',
                'Access-Control-Allow-Headers': 'Content-Type',
            });
            clientRes.end();
            return;
        }

        clientReq.on('error', () => {});
        clientRes.on('error', () => {});

        if (clientReq.method === 'GET' && pathname.startsWith('/__exovon_html/')) {
            const previewId = pathname.slice('/__exovon_html/'.length);
            const rawHtml = this.htmlPreviews.get(previewId);
            if (!rawHtml) {
                clientRes.writeHead(404);
                clientRes.end('HTML preview expired or not found');
                return;
            }
            const injected = injectBrowserScripts(rawHtml, undefined, this.inspectorEnabled);
            clientRes.writeHead(200, {
                'Content-Type': 'text/html; charset=utf-8',
                'Cache-Control': 'no-cache',
            });
            clientRes.end(injected);
            return;
        }

        if (clientReq.method === 'GET' && pathname === '/__exovon_ext') {
            const rawExt = reqUrl.searchParams.get('url');
            if (!rawExt) {
                clientRes.writeHead(400);
                clientRes.end('Missing url parameter');
                return;
            }
            try {
                const extUrl = normalizeTargetUrl(rawExt);
                forwardHttpRequest({
                    targetOrigin: extUrl.origin,
                    reqPath: `${extUrl.pathname}${extUrl.search}`,
                    proxyPort: this.proxyPort,
                    clientReq,
                    clientRes,
                    injectBaseHref: extUrl.href,
                    inspectorEnabled: this.inspectorEnabled,
                });
            } catch {
                clientRes.writeHead(400);
                clientRes.end('Invalid target URL');
            }
            return;
        }

        if (!this.targetOrigin) {
            clientRes.writeHead(404);
            clientRes.end('No proxy target configured');
            return;
        }

        forwardHttpRequest({
            targetOrigin: this.targetOrigin,
            reqPath: clientReq.url || '/',
            proxyPort: this.proxyPort,
            clientReq,
            clientRes,
            inspectorEnabled: this.inspectorEnabled,
        });
    }

    private readJsonBody(
        req: http.IncomingMessage,
        res: http.ServerResponse,
        onParsed: (data: any) => void
    ): void {
        let body = '';
        req.on('data', (chunk) => { body += chunk.toString(); });
        req.on('end', () => {
            try {
                const data = JSON.parse(body);
                onParsed(data);
                res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                res.end(JSON.stringify({ success: true }));
            } catch {
                res.writeHead(400);
                res.end('Invalid JSON');
            }
        });
    }
}
