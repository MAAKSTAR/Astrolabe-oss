import * as fs from 'fs';
import * as http from 'http';
import * as zlib from 'zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';

const executeCommandMock = vi.fn();

vi.mock('vscode', () => ({
    ViewColumn: { Active: 1, Beside: -2 },
    Uri: {
        parse: (raw: string) => ({
            toString: () => raw,
            fsPath: raw,
        }),
        file: (raw: string) => ({
            toString: () => `file://${raw}`,
            fsPath: raw,
        }),
    },
    workspace: {
        workspaceFolders: [],
    },
    commands: {
        executeCommand: (...args: any[]) => executeCommandMock(...args),
    },
}));

import { InspectorProxy } from '../InspectorProxy';
import { BrowserDriverService } from '../browser/BrowserDriverService';
import { canModelAcceptVision } from '../browser/browserScreenshotHelper';

function startTestServer(handler: http.RequestListener): Promise<{ server: http.Server; port: number }> {
    return new Promise((resolve, reject) => {
        const server = http.createServer(handler);
        server.on('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const addr = server.address();
            if (addr && typeof addr !== 'string') {
                resolve({ server, port: addr.port });
            } else {
                reject(new Error('No address'));
            }
        });
    });
}

function httpGetText(url: string): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
    return new Promise((resolve, reject) => {
        http.get(url, (res) => {
            let body = '';
            res.on('data', (chunk) => { body += chunk.toString(); });
            res.on('end', () => resolve({ status: res.statusCode || 0, headers: res.headers, body }));
        }).on('error', reject);
    });
}

function httpPostJson(url: string, payload: unknown): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
        const data = JSON.stringify(payload);
        const parsed = new URL(url);
        const req = http.request(
            {
                hostname: parsed.hostname,
                port: parsed.port,
                path: parsed.pathname + parsed.search,
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Content-Length': Buffer.byteLength(data),
                },
            },
            (res) => {
                let body = '';
                res.on('data', (c) => { body += c.toString(); });
                res.on('end', () => resolve({ status: res.statusCode || 0, body }));
            }
        );
        req.on('error', reject);
        req.write(data);
        req.end();
    });
}

function connectMockSseClient(
    proxyPort: number,
    onDriverCommand: (cmd: { requestId: string; action: string; params: any }) => Promise<any>
): Promise<{ close: () => void }> {
    return new Promise((resolve, reject) => {
        const req = http.get(`http://127.0.0.1:${proxyPort}/__exovon_sse`, (res) => {
            let buffer = '';
            res.on('data', (chunk) => {
                buffer += chunk.toString();
                const events = buffer.split('\n\n');
                buffer = events.pop() || '';
                for (const evt of events) {
                    const dataLine = evt.split('\n').find((l) => l.startsWith('data: '));
                    if (!dataLine) continue;
                    const msg = JSON.parse(dataLine.slice(6));
                    if (msg.type === 'driverCommand') {
                        Promise.resolve(onDriverCommand(msg))
                            .then((data) =>
                                httpPostJson(`http://127.0.0.1:${proxyPort}/__exovon_browser_result`, {
                                    requestId: msg.requestId,
                                    ok: true,
                                    data,
                                })
                            )
                            .catch((err) =>
                                httpPostJson(`http://127.0.0.1:${proxyPort}/__exovon_browser_result`, {
                                    requestId: msg.requestId,
                                    ok: false,
                                    error: err?.message || String(err),
                                })
                            );
                    }
                }
            });
            resolve({
                close: () => {
                    res.destroy();
                    req.destroy();
                },
            });
        });
        req.on('error', reject);
    });
}

describe('InspectorProxy & BrowserDriverService', () => {
    const servers: http.Server[] = [];
    const proxies: InspectorProxy[] = [];
    const sseClosers: Array<() => void> = [];

    afterEach(async () => {
        executeCommandMock.mockReset();
        for (const close of sseClosers.splice(0)) close();
        for (const p of proxies.splice(0)) p.stop();
        InspectorProxy.activeProxy = null;
        await Promise.all(
            servers.splice(0).map(
                (s) =>
                    new Promise<void>((res) => {
                        if ((s as any).closeAllConnections) (s as any).closeAllConnections();
                        s.close(() => res());
                    })
            )
        );
    });

    it('injects InspectorScript + BrowserCursorScript into gzipped HTML and strips CSP/XFO', async () => {
        const { server, port } = await startTestServer((_req, res) => {
            const html = '<html><head><title>App</title></head><body><h1>Hello</h1></body></html>';
            res.writeHead(200, {
                'Content-Type': 'text/html; charset=utf-8',
                'Content-Encoding': 'gzip',
                'X-Frame-Options': 'DENY',
                'Content-Security-Policy': "default-src 'self'",
            });
            res.end(zlib.gzipSync(html));
        });
        servers.push(server);

        const proxy = new InspectorProxy(() => {});
        proxies.push(proxy);
        const proxyPort = await proxy.start(port);

        const resp = await httpGetText(`http://127.0.0.1:${proxyPort}/`);
        expect(resp.status).toBe(200);
        expect(resp.headers['x-frame-options']).toBeUndefined();
        expect(resp.headers['content-security-policy']).toBeUndefined();
        expect(resp.body).toContain('id="exovon-inspector-script"');
        expect(resp.body).toContain('id="exovon-browser-cursor-script"');
        expect(resp.body).toContain('exovon-agent-cursor');
        expect(resp.body).toContain('__exovonDriverCommand');
    });

    it('rewrites localhost URLs, external origin URLs, and /__exovon_ext with base href', async () => {
        const { server, port } = await startTestServer((req, res) => {
            res.writeHead(200, { 'Content-Type': 'text/html', 'X-Frame-Options': 'SAMEORIGIN' });
            res.end(`<html><head></head><body><p>${req.url}</p></body></html>`);
        });
        servers.push(server);

        const proxy = new InspectorProxy(() => {});
        proxies.push(proxy);

        const localProxied = await proxy.startTargetUrl(`http://localhost:${port}/dashboard?tab=metrics`);
        const proxyPort = proxy.getProxyPort();
        expect(localProxied).toBe(`http://127.0.0.1:${proxyPort}/dashboard?tab=metrics`);
        expect(proxy.getTargetOrigin()).toBe(`http://localhost:${port}`);

        const extRes = await httpGetText(
            `http://127.0.0.1:${proxyPort}/__exovon_ext?url=${encodeURIComponent(`http://127.0.0.1:${port}/docs`)}`
        );
        expect(extRes.status).toBe(200);
        expect(extRes.headers['x-frame-options']).toBeUndefined();
        expect(extRes.body).toContain(`<base href="http://127.0.0.1:${port}/docs">`);
        expect(extRes.body).toContain('exovon-agent-cursor');

        const externalProxied = await proxy.startTargetUrl('https://example.com/guide?v=2');
        expect(externalProxied).toBe(`http://127.0.0.1:${proxyPort}/guide?v=2`);
        expect(proxy.getTargetOrigin()).toBe('https://example.com');
    });

    it('completes SSE driverCommand -> POST /__exovon_browser_result RPC roundtrip', async () => {
        const proxy = new InspectorProxy(() => {});
        proxies.push(proxy);
        const proxyPort = await proxy.start(49999);

        const noClient = await proxy.sendDriverCommand('click', { selector: '#btn' }, 500);
        expect(noClient.ok).toBe(false);
        expect(noClient.error).toContain('No active browser SSE client');

        const sse = await connectMockSseClient(proxyPort, async (cmd) => {
            if (cmd.action === 'click') {
                return { x: 120, y: 240, clicked: cmd.params.selector };
            }
            return { ok: true };
        });
        sseClosers.push(sse.close);

        const ready = await proxy.waitForSseClient(1000);
        expect(ready).toBe(true);
        expect(proxy.getSseClientCount()).toBe(1);

        const result = await proxy.sendDriverCommand('click', { selector: '#submit-btn' }, 2000);
        expect(result.ok).toBe(true);
        expect(result.data).toEqual({ x: 120, y: 240, clicked: '#submit-btn' });
    });

    it('drives BrowserDriverService openOrNavigate (including fallback & live SSE nav) and DOM actions', async () => {
        const { server, port } = await startTestServer((_req, res) => {
            res.writeHead(200, { 'Content-Type': 'text/html' });
            res.end('<html><body><button id="go">Go</button></body></html>');
        });
        servers.push(server);

        const proxy = new InspectorProxy(() => {});
        proxies.push(proxy);
        const driver = new BrowserDriverService({ proxy });

        const seenCommands: Array<{ action: string; params: any }> = [];
        executeCommandMock.mockImplementation(async (cmd: string) => {
            if (cmd === 'simpleBrowser.api.open') {
                throw new Error('api.open unavailable');
            }
            if (cmd === 'simpleBrowser.show') {
                const sse = await connectMockSseClient(proxy.getProxyPort(), async (c) => {
                    seenCommands.push({ action: c.action, params: c.params });
                    if (c.action === 'readPage') {
                        return { title: 'Demo App', url: `http://127.0.0.1:${proxy.getProxyPort()}/home` };
                    }
                    return { handled: c.action, params: c.params };
                });
                sseClosers.push(sse.close);
            }
        });

        const opened = await driver.openOrNavigate(`http://localhost:${port}/home`, { waitMs: 1500 });
        expect(opened.ok).toBe(true);
        expect(opened.connected).toBe(true);
        expect(opened.title).toBe('Demo App');
        expect(executeCommandMock).toHaveBeenCalledWith(
            'simpleBrowser.show',
            expect.stringContaining('/home'),
            expect.objectContaining({ preserveFocus: true })
        );

        const second = await driver.openOrNavigate(`http://localhost:${port}/settings`);
        expect(second.ok).toBe(true);
        expect(seenCommands.some((c) => c.action === 'navigate')).toBe(true);

        const clickRes = await driver.click({ selector: '#go' });
        expect(clickRes.ok).toBe(true);
        const typeRes = await driver.type({ selector: '#email', value: 'ada@example.com', pressEnter: true });
        expect(typeRes.ok).toBe(true);
        const scrollRes = await driver.scroll({ direction: 'down', amount: 300 });
        expect(scrollRes.ok).toBe(true);
        const keyRes = await driver.pressKey({ key: 'Escape' });
        expect(keyRes.ok).toBe(true);

        expect(seenCommands.map((c) => c.action)).toEqual(
            expect.arrayContaining(['readPage', 'navigate', 'click', 'type', 'scroll', 'pressKey'])
        );
    });

    it('renders live HTML fragments, saves PNG screenshots with delaySeconds, and checks vision model capability', async () => {
        const proxy = new InspectorProxy(() => {});
        proxies.push(proxy);
        const driver = new BrowserDriverService({ proxy });

        const seen: Array<{ action: string; params: any }> = [];
        executeCommandMock.mockImplementation(async () => {
            const sse = await connectMockSseClient(proxy.getProxyPort(), async (c) => {
                seen.push({ action: c.action, params: c.params });
                if (c.action === 'screenshot') {
                    return {
                        pngBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
                        width: 1,
                        height: 1,
                        delayedSeconds: c.params?.delaySeconds ?? 0,
                        url: driver.getStatus().currentOriginalUrl,
                        title: 'Widget Preview',
                        canvasCount: 1,
                    };
                }
                return { ok: true };
            });
            sseClosers.push(sse.close);
        });

        const htmlRes = await driver.renderHtml({
            title: 'Shader Widget',
            html: '<div id="card">Hello</div><canvas></canvas>',
        });
        expect(htmlRes.ok).toBe(true);
        expect(htmlRes.proxiedUrl).toContain('/__exovon_html/');

        const servedHtml = await fetch(htmlRes.proxiedUrl).then((r) => r.text());
        expect(servedHtml).toContain('exovon-webgl-hook');
        expect(servedHtml).toContain('exovon-browser-capture-script');
        expect(servedHtml).toContain('<div id="card">Hello</div>');

        const shot = await driver.screenshot({ delaySeconds: 2.5, selector: 'canvas' });
        expect(shot.ok).toBe(true);
        expect(shot.delayedSeconds).toBe(2.5);
        expect(shot.absPath).toBeTruthy();
        expect(fs.existsSync(shot.absPath!)).toBe(true);
        fs.rmSync(shot.absPath!, { force: true });

        expect(seen.some((c) => c.action === 'screenshot' && c.params?.delaySeconds === 2.5 && c.params?.selector === 'canvas')).toBe(true);

        expect(canModelAcceptVision('gemini-2.5-flash')).toBe(true);
        expect(canModelAcceptVision('local:Qwen3-VL-8B-Instruct.gguf')).toBe(true);
        expect(canModelAcceptVision('local:Qwen4-35B-A3B.gguf', { mmprojPath: '/models/mmproj.gguf' })).toBe(true);
        expect(canModelAcceptVision('local:Qwen4-35B-A3B.gguf')).toBe(true);
        expect(canModelAcceptVision('deepseek-coder')).toBe(false);
    });
});
