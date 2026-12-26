export const EARLY_WEBGL_CAPTURE_HOOK = `
(function() {
    if (window.__exovonWebglHooked) return;
    window.__exovonWebglHooked = true;
    try {
        var origGetContext = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function(type, attrs) {
            if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') {
                var nextAttrs = attrs && typeof attrs === 'object' ? Object.assign({}, attrs) : {};
                nextAttrs.preserveDrawingBuffer = true;
                return origGetContext.call(this, type, nextAttrs);
            }
            return origGetContext.call(this, type, attrs);
        };
    } catch (e) {}
})();
`;

export const BROWSER_CAPTURE_SCRIPT = `
(function() {
    if (window.__exovonCaptureInitialized) return;
    window.__exovonCaptureInitialized = true;

    function sleep(ms) { return new Promise(function(r) { setTimeout(r, ms); }); }

    function showCountdown(totalSec) {
        var existing = document.getElementById('exovon-shot-timer');
        if (existing) existing.remove();
        var badge = document.createElement('div');
        badge.id = 'exovon-shot-timer';
        badge.style.cssText = 'position:fixed;top:14px;right:14px;z-index:2147483647;padding:6px 12px;border-radius:999px;background:rgba(15,15,20,0.92);color:#e4e4e7;border:1px solid rgba(52,211,153,0.55);font-family:system-ui,-apple-system,sans-serif;font-size:12px;font-weight:600;box-shadow:0 8px 24px rgba(0,0,0,0.45);pointer-events:none;display:flex;align-items:center;gap:7px;';
        var dot = document.createElement('span');
        dot.style.cssText = 'width:8px;height:8px;border-radius:50%;background:#34d399;display:inline-block;';
        var txt = document.createElement('span');
        txt.textContent = 'Screenshot in ' + totalSec + 's...';
        badge.appendChild(dot);
        badge.appendChild(txt);
        (document.body || document.documentElement).appendChild(badge);
        return {
            update: function(rem) { txt.textContent = 'Screenshot in ' + rem + 's...'; },
            remove: function() { try { badge.remove(); } catch (e) {} }
        };
    }

    function flashShutter() {
        var flash = document.createElement('div');
        flash.style.cssText = 'position:fixed;inset:0;z-index:2147483646;background:rgba(255,255,255,0.22);pointer-events:none;transition:opacity 0.25s ease;';
        (document.body || document.documentElement).appendChild(flash);
        requestAnimationFrame(function() { flash.style.opacity = '0'; });
        setTimeout(function() { try { flash.remove(); } catch (e) {} }, 260);
    }

    function collectStyleCss() {
        var css = '';
        for (var i = 0; i < document.styleSheets.length; i++) {
            try {
                var rules = document.styleSheets[i].cssRules;
                if (rules) {
                    for (var j = 0; j < rules.length; j++) css += rules[j].cssText + '\\n';
                }
            } catch (e) {}
        }
        return css;
    }

    function snapshotCanvases(scale, cropX, cropY, viewW, viewH) {
        var snaps = [];
        var list = document.querySelectorAll('canvas');
        for (var i = 0; i < list.length; i++) {
            var c = list[i];
            if (!c || c.width === 0 || c.height === 0) continue;
            var r = c.getBoundingClientRect();
            if (r.width <= 0 || r.height <= 0) continue;
            var isBackdrop = (r.width * r.height) >= (viewW * viewH * 0.65);
            var copyCanvas = document.createElement('canvas');
            copyCanvas.width = Math.max(1, Math.round(r.width * scale));
            copyCanvas.height = Math.max(1, Math.round(r.height * scale));
            var copyCtx = copyCanvas.getContext('2d');
            if (copyCtx) {
                try { copyCtx.drawImage(c, 0, 0, copyCanvas.width, copyCanvas.height); } catch (e) {}
            }
            snaps.push({
                dx: (r.left - cropX) * scale,
                dy: (r.top - cropY) * scale,
                dw: r.width * scale,
                dh: r.height * scale,
                bitmap: copyCanvas,
                isBackdrop: isBackdrop,
            });
        }
        return snaps;
    }

    function renderDomToCanvas(ctx, cropX, cropY, viewW, viewH, outW, outH, transparentRoot) {
        return new Promise(function(resolve) {
            try {
                var clone = document.documentElement.cloneNode(true);
                ['exovon-shot-timer', 'exovon-inspector-overlay', 'exovon-inspector-menu'].forEach(function(id) {
                    var el = clone.querySelector ? clone.querySelector('#' + id) : null;
                    if (el) el.remove();
                });
                var head = clone.querySelector('head') || clone.insertBefore(document.createElement('head'), clone.firstChild);
                var styleEl = document.createElement('style');
                styleEl.textContent = collectStyleCss() + (transparentRoot ? '\\nhtml, body { background: transparent !important; background-color: transparent !important; }\\ncanvas { visibility: hidden !important; }' : '\\ncanvas { visibility: hidden !important; }');
                head.appendChild(styleEl);
                var serialized = new XMLSerializer().serializeToString(clone);
                var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + viewW + '" height="' + viewH + '">' +
                    '<foreignObject width="100%" height="100%" x="' + (-cropX) + '" y="' + (-cropY) + '">' +
                    '<div xmlns="http://www.w3.org/1999/xhtml">' + serialized + '</div>' +
                    '</foreignObject></svg>';
                var img = new Image();
                img.onload = function() {
                    try { ctx.drawImage(img, 0, 0, viewW, viewH, 0, 0, outW, outH); } catch (e) {}
                    resolve(true);
                };
                img.onerror = function() { resolve(false); };
                img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
                setTimeout(function() { resolve(false); }, 1500);
            } catch (e) {
                resolve(false);
            }
        });
    }

    window.__exovonCaptureScreenshot = async function(params) {
        params = params || {};
        var delaySec = Number(params.delaySeconds !== undefined ? params.delaySeconds : (params.afterSeconds !== undefined ? params.afterSeconds : 0));
        if (!Number.isFinite(delaySec) || delaySec < 0) delaySec = 0;
        if (delaySec > 120) delaySec = 120;

        if (delaySec > 0) {
            var pill = showCountdown(Math.ceil(delaySec));
            var endAt = Date.now() + Math.round(delaySec * 1000);
            while (Date.now() < endAt) {
                var rem = Math.max(0.1, (endAt - Date.now()) / 1000);
                pill.update(rem >= 1 ? Math.ceil(rem) : rem.toFixed(1));
                await sleep(Math.min(250, Math.max(20, endAt - Date.now())));
            }
            pill.remove();
            await sleep(40);
        }

        await new Promise(function(r) { requestAnimationFrame(function() { requestAnimationFrame(r); }); });

        var cropX = 0, cropY = 0;
        var cropW = Math.max(1, window.innerWidth || 1280);
        var cropH = Math.max(1, window.innerHeight || 720);
        if (params.selector) {
            var targetEl = document.querySelector(params.selector);
            if (!targetEl) throw new Error('Screenshot selector not found: ' + params.selector);
            targetEl.scrollIntoView({ behavior: 'instant', block: 'center' });
            var tr = targetEl.getBoundingClientRect();
            if (tr.width > 1 && tr.height > 1) {
                cropX = Math.max(0, tr.left);
                cropY = Math.max(0, tr.top);
                cropW = Math.min(cropW - cropX, tr.width);
                cropH = Math.min(cropH - cropY, tr.height);
            }
        }

        var scale = Math.min(1, 1280 / Math.max(cropW, cropH));
        var outW = Math.max(1, Math.round(cropW * scale));
        var outH = Math.max(1, Math.round(cropH * scale));
        var outCanvas = document.createElement('canvas');
        outCanvas.width = outW;
        outCanvas.height = outH;
        var ctx = outCanvas.getContext('2d');
        if (!ctx) throw new Error('Could not create 2D canvas for screenshot');

        var bg = '#09090b';
        try {
            var bodyBg = document.body ? getComputedStyle(document.body).backgroundColor : '';
            var htmlBg = getComputedStyle(document.documentElement).backgroundColor;
            if (bodyBg && bodyBg !== 'rgba(0, 0, 0, 0)' && bodyBg !== 'transparent') bg = bodyBg;
            else if (htmlBg && htmlBg !== 'rgba(0, 0, 0, 0)' && htmlBg !== 'transparent') bg = htmlBg;
        } catch (e) {}
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, outW, outH);

        var snaps = snapshotCanvases(scale, cropX, cropY, cropW, cropH);
        var hasBackdropCanvas = snaps.some(function(s) { return s.isBackdrop; });
        for (var bi = 0; bi < snaps.length; bi++) {
            if (snaps[bi].isBackdrop) {
                try { ctx.drawImage(snaps[bi].bitmap, snaps[bi].dx, snaps[bi].dy, snaps[bi].dw, snaps[bi].dh); } catch (e) {}
            }
        }

        await renderDomToCanvas(ctx, cropX, cropY, cropW, cropH, outW, outH, hasBackdropCanvas);

        for (var fi = 0; fi < snaps.length; fi++) {
            if (!snaps[fi].isBackdrop) {
                try { ctx.drawImage(snaps[fi].bitmap, snaps[fi].dx, snaps[fi].dy, snaps[fi].dw, snaps[fi].dh); } catch (e) {}
            }
        }
        var canvasCount = snaps.length;

        var imgs = document.querySelectorAll('img');
        for (var j = 0; j < imgs.length; j++) {
            var im = imgs[j];
            if (!im.complete || im.naturalWidth === 0) continue;
            var ir = im.getBoundingClientRect();
            if (ir.width <= 0 || ir.height <= 0) continue;
            try {
                ctx.drawImage(im, (ir.left - cropX) * scale, (ir.top - cropY) * scale, ir.width * scale, ir.height * scale);
            } catch (e) {}
        }

        flashShutter();
        var dataUrl = outCanvas.toDataURL('image/png');
        var pngBase64 = dataUrl.replace(/^data:image\\/png;base64,/, '');
        return {
            pngBase64: pngBase64,
            width: outW,
            height: outH,
            viewportWidth: window.innerWidth,
            viewportHeight: window.innerHeight,
            canvasCount: canvasCount,
            delayedSeconds: delaySec,
            url: window.location.href,
            title: document.title || '',
        };
    };
})();
`;
