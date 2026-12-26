export const BROWSER_CURSOR_SCRIPT = `
(function() {
    if (window.__exovonBrowserCursorInitialized) return;
    window.__exovonBrowserCursorInitialized = true;

    var consoleErrors = [];
    function pushErr(msg) {
        try { consoleErrors.push(String(msg).slice(0, 400)); if (consoleErrors.length > 30) consoleErrors.shift(); } catch (e) {}
    }
    var origErr = console.error;
    console.error = function() {
        try {
            var parts = [];
            for (var i = 0; i < arguments.length; i++) { var a = arguments[i]; parts.push(typeof a === 'object' ? (a && a.message ? a.message : JSON.stringify(a)) : String(a)); }
            pushErr(parts.join(' '));
        } catch (e) {}
        return origErr.apply(console, arguments);
    };
    window.addEventListener('error', function(e) { pushErr('Uncaught: ' + (e.message || 'Error') + (e.filename ? ' (' + e.filename + ':' + e.lineno + ')' : '')); });
    window.addEventListener('unhandledrejection', function(e) { var r = e.reason; pushErr('UnhandledRejection: ' + (r && r.message ? r.message : String(r))); });

    var cursorEl = null, labelEl = null, targetBoxEl = null, fadeTimer = null;
    var handledIds = {}, handledQueue = [];

    function getBaseOrigin() {
        try { return window.location.origin && window.location.origin !== 'null' ? window.location.origin : ''; } catch (e) { return ''; }
    }

    function ensureOverlay() {
        if (cursorEl && document.documentElement.contains(cursorEl)) return;
        if (!document.getElementById('exovon-cursor-styles')) {
            var st = document.createElement('style'); st.id = 'exovon-cursor-styles';
            st.textContent = '@keyframes exovon-ripple{0%{transform:scale(0.25);opacity:0.95;}100%{transform:scale(2.5);opacity:0;}}';
            (document.head || document.documentElement).appendChild(st);
        }
        targetBoxEl = document.createElement('div'); targetBoxEl.id = 'exovon-agent-target-box';
        targetBoxEl.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483646;display:none;border:2px solid #8b5cf6;background:rgba(139,92,246,0.08);box-shadow:0 0 0 2px rgba(56,189,248,0.28),0 0 18px rgba(139,92,246,0.35);border-radius:6px;transition:all 0.2s cubic-bezier(0.22,1,0.36,1);';
        cursorEl = document.createElement('div'); cursorEl.id = 'exovon-agent-cursor';
        cursorEl.style.cssText = 'position:fixed;top:0;left:0;z-index:2147483647;pointer-events:none;opacity:0;display:flex;align-items:flex-start;gap:6px;transform:translate3d(24px,24px,0);transition:transform 0.24s cubic-bezier(0.22,1,0.36,1),opacity 0.35s ease;filter:drop-shadow(0 0 10px rgba(168,85,247,0.75)) drop-shadow(0 2px 6px rgba(56,189,248,0.55));';
        cursorEl.innerHTML = '<svg width="24" height="24" viewBox="0 0 24 24" style="flex-shrink:0;transform:translate(-3px,-3px);"><path d="M4 2L20 11.5L12.6 13.8L9.5 21L4 2Z" fill="#a855f7" stroke="#f8fafc" stroke-width="1.6" stroke-linejoin="round"/></svg>';
        labelEl = document.createElement('div'); labelEl.id = 'exovon-agent-cursor-label';
        labelEl.style.cssText = 'margin-top:14px;padding:3px 9px;border-radius:999px;background:rgba(15,23,42,0.92);border:1px solid rgba(168,85,247,0.65);color:#f8fafc;font-family:system-ui,-apple-system,sans-serif;font-size:11px;font-weight:600;white-space:nowrap;box-shadow:0 4px 14px rgba(0,0,0,0.4);';
        cursorEl.appendChild(labelEl);
        var host = document.body || document.documentElement;
        host.appendChild(targetBoxEl); host.appendChild(cursorEl);
    }

    function scheduleFade() {
        if (fadeTimer) clearTimeout(fadeTimer);
        fadeTimer = setTimeout(function() { if (cursorEl) cursorEl.style.opacity = '0'; if (targetBoxEl) targetBoxEl.style.display = 'none'; }, 6000);
    }

    function moveCursorVisual(x, y, label, rect) {
        ensureOverlay();
        cursorEl.style.opacity = '1';
        cursorEl.style.transform = 'translate3d(' + Math.round(x) + 'px,' + Math.round(y) + 'px,0)';
        labelEl.textContent = label || '';
        labelEl.style.display = label ? 'block' : 'none';
        if (rect && rect.width > 0 && rect.height > 0) {
            targetBoxEl.style.display = 'block';
            targetBoxEl.style.left = Math.round(rect.left - 2) + 'px'; targetBoxEl.style.top = Math.round(rect.top - 2) + 'px';
            targetBoxEl.style.width = Math.round(rect.width + 4) + 'px'; targetBoxEl.style.height = Math.round(rect.height + 4) + 'px';
        } else { targetBoxEl.style.display = 'none'; }
        scheduleFade();
    }

    function spawnRipple(x, y) {
        ensureOverlay(); var r = document.createElement('div');
        r.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483647;left:' + Math.round(x - 16) + 'px;top:' + Math.round(y - 16) + 'px;width:32px;height:32px;border-radius:999px;border:2px solid #38bdf8;background:rgba(168,85,247,0.22);box-shadow:0 0 14px rgba(56,189,248,0.65);animation:exovon-ripple 0.52s cubic-bezier(0.22,1,0.36,1) forwards;';
        (document.body || document.documentElement).appendChild(r);
        setTimeout(function() { if (r.parentNode) r.parentNode.removeChild(r); }, 560);
    }
    function sleep(ms) { return new Promise(function(res) { setTimeout(res, ms); }); }
    function isVisible(el) {
        if (!el || !(el instanceof Element)) return false;
        var s = window.getComputedStyle(el);
        if (s.display === 'none' || s.visibility === 'hidden' || parseFloat(s.opacity) === 0) return false;
        var r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0;
    }

    function cssPath(el) {
        if (!el || !(el instanceof Element)) return '';
        if (el.id) {
            try { var idSel = '#' + (window.CSS && CSS.escape ? CSS.escape(el.id) : el.id.replace(/([^a-zA-Z0-9_-])/g, '\\\\$1')); if (document.querySelectorAll(idSel).length === 1) return idSel; } catch (e) {}
        }
        var testId = el.getAttribute('data-testid');
        if (testId) return '[data-testid="' + testId.replace(/"/g, '\\\\"') + '"]';
        var parts = [], cur = el;
        while (cur && cur.nodeType === 1 && cur !== document.body && cur !== document.documentElement && parts.length < 4) {
            var tag = cur.tagName.toLowerCase(), idx = 1, sib = cur.previousElementSibling, hasNext = false, ns = cur.nextElementSibling;
            while (sib) { if (sib.tagName === cur.tagName) idx++; sib = sib.previousElementSibling; }
            while (ns) { if (ns.tagName === cur.tagName) { hasNext = true; break; } ns = ns.nextElementSibling; }
            parts.unshift(idx > 1 || hasNext ? tag + ':nth-of-type(' + idx + ')' : tag); cur = cur.parentElement;
        }
        return parts.join(' > ');
    }
    function resolveTarget(params) {
        if (!params) return null;
        if (params.selector) return document.querySelector(params.selector);
        if (params.text) {
            var needle = String(params.text).trim().toLowerCase(), partial = null;
            var nodes = document.querySelectorAll('a,button,input,textarea,select,[role="button"],[role="link"],label,h1,h2,h3,h4,p,span,div');
            for (var i = 0; i < nodes.length; i++) {
                var el = nodes[i]; if (!isVisible(el)) continue;
                var txt = (el.innerText || el.textContent || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.value || '').trim().toLowerCase();
                if (!txt) continue; if (txt === needle) return el; if (!partial && txt.indexOf(needle) !== -1) partial = el;
            }
            return partial;
        }
        return (typeof params.x === 'number' && typeof params.y === 'number') ? document.elementFromPoint(params.x, params.y) : null;
    }

    function elementSummary(el) {
        if (!el) return null;
        return { tag: el.tagName ? el.tagName.toLowerCase() : '', text: (el.innerText || el.textContent || el.value || '').trim().slice(0, 120), selector: cssPath(el) };
    }

    function setNativeValue(el, val) {
        var proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
        var desc = Object.getOwnPropertyDescriptor(proto, 'value');
        if (desc && desc.set) desc.set.call(el, val);
        else el.value = val;
    }

    function dispatchKey(target, key) {
        var opts = { key: key, code: key.length === 1 ? 'Key' + key.toUpperCase() : key, bubbles: true, cancelable: true };
        var kd = new KeyboardEvent('keydown', opts);
        target.dispatchEvent(kd); target.dispatchEvent(new KeyboardEvent('keypress', opts)); target.dispatchEvent(new KeyboardEvent('keyup', opts));
        if (key === 'Enter' && !kd.defaultPrevented && target.form && target.tagName !== 'TEXTAREA') {
            if (typeof target.form.requestSubmit === 'function') target.form.requestSubmit(); else target.form.submit();
        }
    }

    function readPageSnapshot(params) {
        var maxText = (params && typeof params.maxTextChars === 'number') ? params.maxTextChars : 4000;
        var interactive = [], nodes = document.querySelectorAll('a,button,input,textarea,select,[role="button"],[role="link"],[tabindex]');
        for (var i = 0; i < nodes.length && interactive.length < 80; i++) {
            var el = nodes[i];
            if (!isVisible(el)) continue;
            var r = el.getBoundingClientRect();
            interactive.push({
                index: interactive.length, tag: el.tagName.toLowerCase(), type: el.getAttribute('type') || undefined, role: el.getAttribute('role') || undefined,
                placeholder: el.getAttribute('placeholder') || undefined, text: (el.innerText || el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 100),
                value: typeof el.value === 'string' && el.type !== 'password' ? el.value.slice(0, 80) : undefined, href: el.getAttribute('href') || undefined, selector: cssPath(el),
                rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }
            });
        }
        var headings = [], hNodes = document.querySelectorAll('h1,h2,h3,h4');
        for (var j = 0; j < hNodes.length && headings.length < 25; j++) {
            if (!isVisible(hNodes[j])) continue;
            var ht = (hNodes[j].innerText || '').trim().replace(/\\s+/g, ' ');
            if (ht) headings.push(hNodes[j].tagName.toLowerCase() + ': ' + ht.slice(0, 140));
        }
        var rawText = (document.body && document.body.innerText ? document.body.innerText : '').replace(/[ \\t]+/g, ' ').replace(/\\n{3,}/g, '\\n\\n').trim();
        return {
            url: window.location.href, title: document.title,
            viewport: { width: window.innerWidth, height: window.innerHeight, scrollX: Math.round(window.scrollX), scrollY: Math.round(window.scrollY), scrollHeight: document.documentElement.scrollHeight },
            headings: headings, interactiveElements: interactive, visibleText: rawText.slice(0, maxText), consoleErrors: consoleErrors.slice()
        };
    }

    async function runAction(action, params) {
        params = params || {};
        if (action === 'navigate') {
            if (!params.url) throw new Error('navigate requires url');
            return { navigatingTo: params.url, previousUrl: window.location.href };
        }
        if (action === 'moveCursor' || action === 'hover' || action === 'highlight') {
            var el = resolveTarget(params);
            if (!el && (typeof params.x !== 'number' || typeof params.y !== 'number')) throw new Error('Target not found');
            if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
            await sleep(120);
            var rect = el ? el.getBoundingClientRect() : null, cx = rect ? rect.left + rect.width / 2 : params.x, cy = rect ? rect.top + rect.height / 2 : params.y;
            moveCursorVisual(cx, cy, params.label || (action === 'highlight' ? 'Inspecting...' : 'Hovering...'), rect);
            if (el && action !== 'highlight') {
                el.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: cx, clientY: cy }));
                el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, clientX: cx, clientY: cy }));
                el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false, clientX: cx, clientY: cy }));
            }
            return { x: Math.round(cx), y: Math.round(cy), element: elementSummary(el) };
        }
        if (action === 'click') {
            var el = resolveTarget(params);
            if (!el && (typeof params.x !== 'number' || typeof params.y !== 'number')) throw new Error('Click target not found');
            if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
            await sleep(150);
            var rect = el ? el.getBoundingClientRect() : null;
            var cx = typeof params.x === 'number' && !el ? params.x : (rect ? rect.left + rect.width / 2 : 0);
            var cy = typeof params.y === 'number' && !el ? params.y : (rect ? rect.top + rect.height / 2 : 0);
            moveCursorVisual(cx, cy, params.label || 'Clicking...', rect);
            await sleep(140); spawnRipple(cx, cy);
            var target = el || document.elementFromPoint(cx, cy);
            if (!target) throw new Error('No element at coordinates');
            var mOpts = { bubbles: true, cancelable: true, clientX: cx, clientY: cy };
            window.__exovonDriverActing = true;
            try {
                if (typeof target.focus === 'function') target.focus({ preventScroll: true });
                if (typeof PointerEvent === 'function') target.dispatchEvent(new PointerEvent('pointerdown', mOpts));
                target.dispatchEvent(new MouseEvent('mousedown', mOpts));
                if (typeof PointerEvent === 'function') target.dispatchEvent(new PointerEvent('pointerup', mOpts));
                target.dispatchEvent(new MouseEvent('mouseup', mOpts));
                if (typeof target.click === 'function') target.click(); else target.dispatchEvent(new MouseEvent('click', mOpts));
                if (params.doubleClick) target.dispatchEvent(new MouseEvent('dblclick', mOpts));
            } finally { window.__exovonDriverActing = false; }
            return { x: Math.round(cx), y: Math.round(cy), url: window.location.href, element: elementSummary(target) };
        }
        if (action === 'type' || action === 'fill') {
            var el = resolveTarget(params);
            if (!el) throw new Error('Input target not found');
            el.scrollIntoView({ behavior: 'smooth', block: 'center' }); await sleep(130);
            var rect = el.getBoundingClientRect();
            moveCursorVisual(rect.left + rect.width / 2, rect.top + rect.height / 2, params.label || 'Typing...', rect);
            spawnRipple(rect.left + rect.width / 2, rect.top + rect.height / 2);
            if (typeof el.focus === 'function') el.focus();
            var text = String(params.value !== undefined ? params.value : (params.textValue !== undefined ? params.textValue : (params.selector && params.text !== undefined ? params.text : '')));
            var nextVal = params.clearFirst === false ? String(el.isContentEditable ? (el.textContent || '') : (el.value || '')) + text : text;
            if (el.isContentEditable) el.textContent = nextVal; else setNativeValue(el, nextVal);
            el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            if (params.pressEnter) dispatchKey(el, 'Enter');
            return { selector: cssPath(el), value: nextVal, url: window.location.href };
        }
        if (action === 'pressKey') {
            if (!params.key) throw new Error('pressKey requires key');
            var target = params.selector ? resolveTarget(params) : (document.activeElement || document.body);
            if (!target) throw new Error('Target for pressKey not found');
            if (target instanceof Element) { var r = target.getBoundingClientRect(); if (r.width > 0) moveCursorVisual(r.left + r.width / 2, r.top + r.height / 2, 'Key: ' + params.key, r); }
            dispatchKey(target, String(params.key));
            return { key: String(params.key), url: window.location.href };
        }
        if (action === 'scroll') {
            moveCursorVisual(window.innerWidth / 2, window.innerHeight / 2, params.label || 'Scrolling...', null);
            if (params.selector) {
                var el = document.querySelector(params.selector);
                if (!el) throw new Error('Scroll target not found');
                el.scrollIntoView({ behavior: 'smooth', block: 'center' });
            } else {
                var scroller = params.containerSelector ? document.querySelector(params.containerSelector) : window;
                var amt = typeof params.amount === 'number' ? params.amount : Math.round(window.innerHeight * 0.75);
                var dir = params.direction || 'down';
                if (dir === 'top') scroller.scrollTo({ top: 0, behavior: 'smooth' });
                else if (dir === 'bottom') scroller.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' });
                else scroller.scrollBy({ top: dir === 'up' ? -amt : amt, behavior: 'smooth' });
            }
            await sleep(200);
            return { scrollX: Math.round(window.scrollX), scrollY: Math.round(window.scrollY), scrollHeight: document.documentElement.scrollHeight, innerHeight: window.innerHeight };
        }
        if (action === 'readPage') { moveCursorVisual(28, 28, params.label || 'Reading DOM...', null); return readPageSnapshot(params); }
        if (action === 'screenshot') {
            if (typeof window.__exovonCaptureScreenshot !== 'function') throw new Error('Screenshot capture helper not initialized');
            return await window.__exovonCaptureScreenshot(params);
        }
        if (action === 'wait') {
            moveCursorVisual(28, 28, params.label || 'Waiting...', null);
            if (params.selector) {
                var deadline = Date.now() + (params.timeoutMs || 5000);
                while (Date.now() < deadline) { var f = document.querySelector(params.selector); if (f && isVisible(f)) return { found: true, selector: params.selector }; await sleep(100); }
                throw new Error('Timed out waiting for selector: ' + params.selector);
            }
            var ms = typeof params.ms === 'number' ? params.ms : 500;
            await sleep(ms);
            return { waitedMs: ms };
        }
        throw new Error('Unknown browser action: ' + action);
    }

    async function handleDriverCommand(msg) {
        if (!msg || !msg.action) return;
        var reqId = msg.requestId;
        if (reqId) {
            if (handledIds[reqId]) return;
            handledIds[reqId] = true; handledQueue.push(reqId);
            if (handledQueue.length > 50) delete handledIds[handledQueue.shift()];
        }
        var ok = true, data = null, error = null;
        try { data = await runAction(msg.action, msg.params || {}); }
        catch (err) { ok = false; error = err && err.message ? err.message : String(err); }
        if (reqId) {
            try { await fetch(getBaseOrigin() + '/__exovon_browser_result', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ requestId: reqId, ok: ok, data: data, error: error }) }); } catch (e) {}
        }
        if (ok && msg.action === 'navigate' && msg.params && msg.params.url) setTimeout(function() { window.location.href = msg.params.url; }, 25);
    }

    window.__exovonDriverCommand = handleDriverCommand;

    function attachFallbackSse() {
        setTimeout(function() {
            if (window.__exovonSseActive) return;
            window.__exovonSseActive = true;
            try {
                var sse = new EventSource(getBaseOrigin() + '/__exovon_sse');
                sse.onmessage = function(event) {
                    try { var msg = JSON.parse(event.data); if (msg && msg.type === 'driverCommand') handleDriverCommand(msg); } catch (e) {}
                };
            } catch (e) {}
        }, 60);
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', attachFallbackSse);
    else attachFallbackSse();
})();
`;
