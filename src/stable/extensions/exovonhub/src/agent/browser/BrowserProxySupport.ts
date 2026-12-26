import * as http from 'http';
import * as https from 'https';
import * as zlib from 'zlib';
import { INSPECTOR_SCRIPT } from '../InspectorScript';
import { BROWSER_CURSOR_SCRIPT } from './BrowserCursorScript';
import { BROWSER_CAPTURE_SCRIPT, EARLY_WEBGL_CAPTURE_HOOK } from './BrowserCaptureScript';

export interface DriverCommandResult {
    requestId: string;
    ok: boolean;
    data?: any;
    error?: string | null;
}

export function normalizeTargetUrl(rawUrl: string): URL {
    const trimmed = rawUrl.trim();
    if (/^https?:\/\//i.test(trimmed)) {
        return new URL(trimmed);
    }
    const isLocal = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:\d+)?(\/|$)/i.test(trimmed);
    return new URL(`${isLocal ? 'http' : 'https'}://${trimmed}`);
}

export function isLocalHostName(hostname: string): boolean {
    const clean = hostname.toLowerCase();
    return clean === 'localhost' || clean === '127.0.0.1' || clean === '0.0.0.0' || clean === '::1' || clean === '[::1]';
}

export function stripRestrictiveHeaders(
    rawHeaders: http.IncomingHttpHeaders,
    decompressed: boolean
): Record<string, string | string[] | undefined> {
    const headers: Record<string, string | string[] | undefined> = { ...rawHeaders };
    if (decompressed) {
        delete headers['content-length'];
        delete headers['content-encoding'];
    }
    delete headers['content-security-policy'];
    delete headers['content-security-policy-report-only'];
    delete headers['x-webkit-csp'];
    delete headers['x-content-security-policy'];
    delete headers['x-frame-options'];
    delete headers['strict-transport-security'];
    return headers;
}

export function createDecompressedStream(proxyRes: http.IncomingMessage): NodeJS.ReadableStream {
    const encoding = (proxyRes.headers['content-encoding'] || '').toLowerCase();
    if (encoding === 'gzip') return proxyRes.pipe(zlib.createGunzip());
    if (encoding === 'deflate') return proxyRes.pipe(zlib.createInflate());
    if (encoding === 'br') return proxyRes.pipe(zlib.createBrotliDecompress());
    return proxyRes;
}

export function wrapRenderedHtmlDocument(title: string, rawHtml: string): string {
    const trimmed = String(rawHtml || '').trim();
    if (/<!doctype\b|<html\b/i.test(trimmed)) {
        return trimmed;
    }
    const safeTitle = String(title || 'Astrolabe Live HTML Preview')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle}</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 16px; min-height: 100vh; background: #09090b; color: #e4e4e7; font-family: system-ui, -apple-system, sans-serif; }
  </style>
</head>
<body>
${trimmed}
</body>
</html>`;
}

export function injectBrowserScripts(bodyHtml: string, baseHref?: string, inspectorEnabled = true): string {
    let html = bodyHtml;
    const earlyHook = `<script type="text/javascript" id="exovon-webgl-hook">${EARLY_WEBGL_CAPTURE_HOOK}</script>`;
    if (/<head(\s[^>]*)?>/i.test(html)) {
        html = html.replace(/<head(\s[^>]*)?>/i, (m) => `${m}\n${earlyHook}`);
    } else {
        html = `${earlyHook}\n${html}`;
    }
    if (baseHref && !/<base\b/i.test(html)) {
        const escapedHref = baseHref.replace(/"/g, '&quot;');
        const baseTag = `<base href="${escapedHref}">`;
        if (/<head(\s[^>]*)?>/i.test(html)) {
            html = html.replace(/<head(\s[^>]*)?>/i, (m) => `${m}\n${baseTag}`);
        } else {
            html = `${baseTag}\n${html}`;
        }
    }
    const modeFlag = inspectorEnabled ? '' : '<script>window.__exovonInspectorMode=false;</script>\n';
    const scripts =
        `\n${modeFlag}<script type="text/javascript" id="exovon-inspector-script">\n${INSPECTOR_SCRIPT}\n</script>` +
        `\n<script type="text/javascript" id="exovon-browser-cursor-script">\n${BROWSER_CURSOR_SCRIPT}\n</script>` +
        `\n<script type="text/javascript" id="exovon-browser-capture-script">\n${BROWSER_CAPTURE_SCRIPT}\n</script>\n`;

    if (html.includes('</body>')) {
        return html.replace('</body>', () => `${scripts}</body>`);
    }
    return html + scripts;
}

export function forwardHttpRequest(params: {
    targetOrigin: string;
    reqPath: string;
    proxyPort: number;
    clientReq: http.IncomingMessage;
    clientRes: http.ServerResponse;
    injectBaseHref?: string;
    inspectorEnabled?: boolean;
}): void {
    const { targetOrigin, reqPath, proxyPort, clientReq, clientRes, injectBaseHref, inspectorEnabled = true } = params;
    const upstreamBase = new URL(targetOrigin);
    const targetUrl = new URL(reqPath, upstreamBase);
    const isHttps = targetUrl.protocol === 'https:';
    const transport = isHttps ? https : http;

    const headers: http.OutgoingHttpHeaders = {
        ...clientReq.headers,
        host: targetUrl.host,
    };
    delete headers['accept-encoding'];
    delete headers['if-none-match'];
    delete headers['if-modified-since'];
    if (headers['origin']) {
        headers['origin'] = upstreamBase.origin;
    }
    if (headers['referer']) {
        headers['referer'] = upstreamBase.origin + '/';
    }

    const reqOptions: http.RequestOptions = {
        protocol: targetUrl.protocol,
        hostname: targetUrl.hostname,
        port: targetUrl.port || (isHttps ? 443 : 80),
        path: `${targetUrl.pathname}${targetUrl.search}`,
        method: clientReq.method,
        headers,
    };

    const proxyReq = transport.request(reqOptions, (proxyRes) => {
        proxyRes.on('error', () => {});
        const statusCode = proxyRes.statusCode || 200;
        const contentType = proxyRes.headers['content-type'] || '';
        const isHtml = contentType.includes('text/html');

        if (proxyRes.headers['location'] && statusCode >= 300 && statusCode < 400) {
            try {
                const resolvedLoc = new URL(proxyRes.headers['location'], targetUrl);
                if (resolvedLoc.origin === upstreamBase.origin) {
                    proxyRes.headers['location'] = `http://127.0.0.1:${proxyPort}${resolvedLoc.pathname}${resolvedLoc.search}${resolvedLoc.hash}`;
                } else {
                    proxyRes.headers['location'] = `http://127.0.0.1:${proxyPort}/__exovon_ext?url=${encodeURIComponent(resolvedLoc.toString())}`;
                }
            } catch {
                // Keep original Location if unparseable
            }
        }

        if (isHtml) {
            const chunks: Buffer[] = [];
            const stream = createDecompressedStream(proxyRes);
            stream.on('data', (chunk: Buffer | string) => {
                chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
            });
            stream.on('end', () => {
                const bodyHtml = Buffer.concat(chunks).toString('utf8');
                const injectedHtml = injectBrowserScripts(bodyHtml, injectBaseHref, inspectorEnabled);
                const respHeaders = stripRestrictiveHeaders(proxyRes.headers, true);
                respHeaders['cache-control'] = 'no-store';
                if (!clientRes.headersSent) {
                    clientRes.writeHead(statusCode, respHeaders);
                    clientRes.end(injectedHtml);
                }
            });
            stream.on('error', (err: any) => {
                console.error('Decompression error:', err);
                if (!clientRes.headersSent) {
                    clientRes.writeHead(500);
                    clientRes.end('Proxy Decompression Error');
                }
            });
        } else {
            const respHeaders = stripRestrictiveHeaders(proxyRes.headers, false);
            if (!clientRes.headersSent) {
                clientRes.writeHead(statusCode, respHeaders);
            }
            proxyRes.pipe(clientRes, { end: true });
        }
    });

    proxyReq.on('error', (err) => {
        console.error('Proxy Error:', err);
        if (!clientRes.headersSent) {
            clientRes.writeHead(502);
            clientRes.end('Bad Gateway');
        }
    });

    if (['GET', 'HEAD', 'OPTIONS'].includes(clientReq.method || 'GET')) {
        proxyReq.end();
    } else {
        clientReq.pipe(proxyReq, { end: true });
    }
}

export function forwardWsUpgrade(
    targetOrigin: string,
    req: http.IncomingMessage,
    socket: any,
    head: Buffer
): void {
    if (!targetOrigin) {
        socket.end();
        return;
    }
    const upstream = new URL(targetOrigin);
    const isHttps = upstream.protocol === 'https:';
    const transport = isHttps ? https : http;
    const proxyReq = transport.request({
        protocol: upstream.protocol,
        hostname: upstream.hostname,
        port: upstream.port || (isHttps ? 443 : 80),
        method: req.method,
        path: req.url,
        headers: { ...req.headers, host: upstream.host },
    });

    proxyReq.on('error', (err) => {
        console.error('WebSocket Proxy Error:', err);
        socket.end();
    });

    proxyReq.on('response', (res) => {
        res.on('error', () => {});
        socket.write(`HTTP/${res.httpVersion} ${res.statusCode} ${res.statusMessage}\r\n`);
        for (const [key, value] of Object.entries(res.headers)) {
            socket.write(`${key}: ${value}\r\n`);
        }
        socket.write('\r\n');
        res.pipe(socket);
    });

    proxyReq.on('upgrade', (proxyRes, proxySocket, proxyHead) => {
        socket.on('error', () => {});
        proxySocket.on('error', () => {});
        socket.write(`HTTP/${req.httpVersion} 101 Switching Protocols\r\n`);
        for (const [key, value] of Object.entries(proxyRes.headers)) {
            socket.write(`${key}: ${value}\r\n`);
        }
        socket.write('\r\n');
        if (head && head.length > 0) proxySocket.write(head);
        if (proxyHead && proxyHead.length > 0) socket.write(proxyHead);
        proxySocket.pipe(socket);
        socket.pipe(proxySocket);
    });

    proxyReq.end();
}
