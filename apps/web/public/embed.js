/*!
 * PQ402 checkout for any website. No dependencies, no cookies, no tracking.
 *
 *   <script src="https://pq402.com/embed.js" async></script>
 *   <button type="button" data-pq402-link="pl_...">Pay</button>
 *
 * A click on any element with `data-pq402-link` opens that payment link or checkout session in a dialog, also if the
 * element was added later. Use a <button> or a link, so it works from a keyboard. From a script:
 *
 *   const checkout = window.PQ402Checkout.open("pl_...", { onSuccess(receipt) {}, onClose() {} });
 *   checkout.close();
 *
 * `onSuccess` runs once for each opening, with { id, order, receipt }. The element also gets the events `pq402:success`,
 * with the same object in `event.detail`, and `pq402:close`. Both bubble.
 *
 * DON'T DELIVER ANYTHING BECAUSE OF `onSuccess`. It is for the interface only: whoever is using the browser can call it
 * with any object. Your server should wait for the signed webhook, or fetch the receipt by its ID and verify it.
 *
 * A strict Content Security Policy needs `script-src https://pq402.com` and `frame-src https://pq402.com`. A nonce on
 * the script tag works in place of the first. No `unsafe-inline` and no `style-src` entry is needed: the styles are a
 * constructed style sheet in a shadow root. A browser without those goes to the checkout page itself.
 *
 * Messages, version 1. All are objects with `source`, `version`, `type` and the checkout's `id`.
 *   checkout to site, source "pq402-checkout":
 *     ready                 It is listening. This one goes to any origin, and says nothing else.
 *     busy    { busy }      A payment is being confirmed (true), or no longer (false).
 *     success { receipt }   It is paid. `receipt` is { id, order, receipt }.
 *     close                 The customer pressed Escape or a close button inside the checkout.
 *   site to checkout, source "pq402-embed":
 *     hello                 The answer to `ready`. The checkout sends everything after it to this message's origin only.
 * The checkout's side of this is apps/web/src/lib/pay-embed.ts.
 */
(function () {
  'use strict';
  if (window.PQ402Checkout) return; // Loaded twice: the first copy stays in charge.

  var ORIGIN = originOf(document.currentScript && document.currentScript.src);
  if (!ORIGIN) {
    console.error('PQ402: load embed.js with <script src>, over HTTPS and not as a module.');
    return;
  }
  var ATTRIBUTE = 'data-pq402-link';
  var ID = /^(?:pl|cs)_[1-9A-HJ-NP-Za-km-z]{16}$/;
  var HASH = /^[0-9a-f]{64}$/;
  var SLOW_MS = 12000;
  var STYLES = [
    ':host{all:initial!important}',
    '*{box-sizing:border-box;margin:0;padding:0}',
    '[hidden]{display:none!important}',
    'dialog{position:fixed;inset:0;width:100%;height:100%;max-width:none;max-height:none;border:0;background:rgba(0,0,0,.45);overflow:hidden;overscroll-behavior:contain}',
    'dialog[open]{display:grid;place-items:center;animation:fade .2s ease-out}',
    'dialog::backdrop{background:transparent}',
    '.panel{position:relative;display:grid;grid-template-rows:auto auto minmax(0,1fr);width:min(480px,calc(100% - 32px));height:min(780px,calc(100% - 32px));border-radius:16px;background:#fff;color:#1b181e;overflow:hidden;outline:none;font:400 14px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;animation:rise .3s cubic-bezier(.19,1,.22,1)}',
    '.bar{display:flex;align-items:center;gap:8px;min-height:52px;padding:4px 6px 4px 16px;border-bottom:1px solid #efe5df}',
    '.name{flex:1;min-width:0;font:inherit;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    'a,button{display:inline-flex;align-items:center;justify-content:center;min-height:40px;padding:0 12px;border:0;border-radius:99px;background:none;color:#1b181e;font:inherit;text-decoration:none;cursor:pointer}',
    'a:hover,button:hover{background:#efe5df}',
    ':focus-visible{outline:2px solid #ff4b1f;outline-offset:-2px}',
    '.close{width:44px;height:44px;padding:0}',
    'svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:1.6}',
    '.ask{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;padding:12px 16px;border-bottom:1px solid #efe5df;background:#f6e7e1}',
    '.ask p{flex:1 1 220px}',
    '.ask button{background:#efe5df}',
    '.ask .stay{background:#ff4b1f;color:#1b181e}',
    '.body{grid-row:3;position:relative;min-height:0}',
    '.wait{position:absolute;inset:0;display:grid;place-content:center;padding:24px;text-align:center;color:#5f5559}',
    'iframe{position:relative;display:block;width:100%;height:100%;border:0;background:transparent;color-scheme:light}',
    'iframe[data-ready]{background:#fff}',
    '@keyframes fade{from{opacity:0}}',
    '@keyframes rise{from{transform:translateY(12px)}}',
    '@media (max-width:520px){.panel{width:100%;height:100%;border-radius:0}.name{font-size:15px}a,button{min-height:44px}}',
    '@media (prefers-reduced-motion:reduce){dialog[open],.panel{animation:none}}',
  ].join('\n');

  var current = null;

  /** HTTPS, or plain HTTP on this computer while developing. */
  function originOf(src) {
    try {
      var url = new URL(src);
      var local = /^(localhost|127\.0\.0\.1|\[::1\]|.+\.localhost)$/.test(url.hostname);
      return url.protocol === 'https:' || (url.protocol === 'http:' && local) ? url.origin : null;
    } catch (e) { return null; }
  }
  function isObject(value) { return typeof value === 'object' && value !== null && !Array.isArray(value); }

  /** The shape only, and that it is for this checkout. The signature is for the server to check. */
  function isReceipt(value, id) {
    if (!isObject(value) || !isObject(value.order) || !isObject(value.receipt) || !isObject(value.receipt.fields)) return false;
    var receipt = value.receipt;
    return typeof value.id === 'string' && HASH.test(value.id) && receipt.hash === value.id && value.order.checkoutId === id &&
      typeof receipt.signature === 'string' && typeof receipt.publicKey === 'string' &&
      typeof receipt.fields.transaction === 'string' && typeof receipt.fields.amount === 'string';
  }

  /** Text goes in as text. Nothing here parses HTML. */
  function make(tag, props, children) {
    var node = document.createElement(tag);
    for (var key in props) {
      if (key === 'text') node.textContent = props[key];
      else if (key === 'hidden') node.hidden = props[key];
      else node.setAttribute(key, props[key]);
    }
    (children || []).forEach(function (child) { node.appendChild(child); });
    return node;
  }
  function cross() {
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg'), path = document.createElementNS(ns, 'path');
    svg.setAttribute('viewBox', '0 0 14 14'); svg.setAttribute('aria-hidden', 'true');
    path.setAttribute('d', 'M2 2l10 10M12 2 2 12');
    svg.appendChild(path);
    return svg;
  }
  function call(fn, value) {
    if (typeof fn !== 'function') return;
    // A mistake in the site's own code mustn't keep the dialog open. It is still reported.
    try { fn(value); } catch (e) { setTimeout(function () { throw e; }); }
  }

  /** Stops the page behind from scrolling, without moving it when its scrollbar goes. Returns the way back. */
  function lockScroll() {
    var root = document.documentElement, style = root.style;
    var gap = window.innerWidth - root.clientWidth;
    var saved = ['overflow', 'padding-right'].map(function (name) { return [name, style.getPropertyValue(name), style.getPropertyPriority(name)]; });
    if (gap > 0) style.setProperty('padding-right', (parseFloat(getComputedStyle(root).paddingRight) || 0) + gap + 'px', 'important');
    style.setProperty('overflow', 'hidden', 'important');
    return function () { saved.forEach(function (s) { if (s[1]) style.setProperty(s[0], s[1], s[2]); else style.removeProperty(s[0]); }); };
  }

  function supported() {
    return typeof HTMLDialogElement === 'function' && 'showModal' in HTMLDialogElement.prototype && 'attachShadow' in Element.prototype && 'adoptedStyleSheets' in Document.prototype;
  }

  function open(id, options, element) {
    if (typeof id !== 'string' || !ID.test(id)) throw new TypeError('PQ402: that is not the ID of a payment link or checkout session.');
    if (current) return current.id === id ? current.handle : null; // One payment at a time.
    options = options || {};
    var page = ORIGIN + '/pay/' + id;
    if (!supported()) { window.location.assign(page); return null; }

    var back = document.activeElement, busy = false, paid = false;
    var frame = make('iframe', { src: page + '?embed=1', title: 'PQ402 checkout', allow: 'clipboard-write', referrerpolicy: 'strict-origin' });
    var wait = make('p', { class: 'wait', role: 'status', text: 'Loading the checkout.' });
    var closer = make('button', { type: 'button', class: 'close', 'aria-label': 'Close checkout' }, [cross()]);
    var stay = make('button', { type: 'button', class: 'stay', text: 'Keep open' });
    var leave = make('button', { type: 'button', text: 'Close anyway' });
    var ask = make('div', { class: 'ask', role: 'alert', hidden: true });
    var panel = make('div', { class: 'panel', tabindex: '-1', autofocus: '' }, [
      make('div', { class: 'bar' }, [
        make('h2', { class: 'name', id: 'name', text: 'Checkout on ' + ORIGIN.replace(/^https?:\/\//, '') }),
        make('a', { href: page, target: '_blank', rel: 'noopener', 'aria-label': 'Open in a new tab', text: 'New tab' }),
        closer,
      ]),
      ask,
      make('div', { class: 'body' }, [wait, frame]),
    ]);
    var dialog = make('dialog', { 'aria-labelledby': 'name' }, [panel]);
    var host = make('div', {});
    var root = host.attachShadow({ mode: 'closed' });
    var sheet = new CSSStyleSheet();
    sheet.replaceSync(STYLES);
    root.adoptedStyleSheets = [sheet];
    root.appendChild(dialog);

    function requestClose() {
      if (!busy) { dialog.close(); return; }
      if (!ask.hidden) return;
      ask.replaceChildren(make('p', { text: 'A payment is being confirmed. If you close this, it may still go through.' }), stay, leave);
      ask.hidden = false;
      stay.focus();
    }
    function onMessage(event) {
      if (event.origin !== ORIGIN || event.source !== frame.contentWindow) return;
      var data = event.data;
      if (!isObject(data) || data.source !== 'pq402-checkout' || data.version !== 1 || data.id !== id) return;
      if (data.type === 'ready') {
        clearTimeout(slow);
        wait.hidden = true;
        frame.setAttribute('data-ready', '');
        frame.contentWindow.postMessage({ source: 'pq402-embed', version: 1, type: 'hello', id: id }, ORIGIN);
      } else if (data.type === 'busy' && typeof data.busy === 'boolean') {
        busy = data.busy;
        if (!busy && !ask.hidden) { ask.hidden = true; panel.focus(); }
      } else if (data.type === 'close') {
        requestClose();
      } else if (data.type === 'success' && !paid && isReceipt(data.receipt, id)) {
        paid = true;
        busy = false;
        ask.hidden = true;
        var receipt = { id: data.receipt.id, order: data.receipt.order, receipt: data.receipt.receipt };
        call(options.onSuccess, receipt);
        if (element) element.dispatchEvent(new CustomEvent('pq402:success', { bubbles: true, detail: receipt }));
      }
    }
    // Chromium lets a page refuse only one Escape in a row. The next one closes the dialog, unless its key press is refused.
    function onKey(event) {
      if (!busy || event.key !== 'Escape') return;
      event.preventDefault();
      requestClose();
    }
    var slow = setTimeout(function () {
      wait.textContent = 'The checkout hasn’t answered yet. You can open it in a new tab.';
    }, SLOW_MS);
    var unlock = lockScroll();
    window.addEventListener('message', onMessage);
    window.addEventListener('keydown', onKey, true);
    closer.addEventListener('click', requestClose);
    leave.addEventListener('click', function () { busy = false; dialog.close(); });
    stay.addEventListener('click', function () { ask.hidden = true; panel.focus(); });
    dialog.addEventListener('cancel', function (event) { event.preventDefault(); requestClose(); });
    dialog.addEventListener('close', function () {
      // The browser closed it, for example with Android's back button. The frame is still there.
      if (busy && host.isConnected) { dialog.showModal(); requestClose(); return; }
      clearTimeout(slow);
      window.removeEventListener('message', onMessage);
      window.removeEventListener('keydown', onKey, true);
      host.remove();
      unlock();
      current = null;
      var target = element && element.isConnected ? element : back;
      if (target && target.isConnected && typeof target.focus === 'function') target.focus({ preventScroll: true });
      call(options.onClose);
      if (element) element.dispatchEvent(new CustomEvent('pq402:close', { bubbles: true }));
    });

    current = { id: id, handle: Object.freeze({ close: requestClose }) };
    (document.body || document.documentElement).appendChild(host);
    dialog.showModal();
    return current.handle;
  }

  document.addEventListener('click', function (event) {
    // The site's own handler may have cancelled it, and a click for a new tab is left to the browser.
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    var element = event.composedPath().find(function (node) { return node instanceof Element && node.hasAttribute(ATTRIBUTE); });
    if (!element || element.matches(':disabled') || element.getAttribute('aria-disabled') === 'true') return;
    try { open(element.getAttribute(ATTRIBUTE), {}, element); } catch (e) { console.error(e.message); return; }
    event.preventDefault();
  });

  Object.defineProperty(window, 'PQ402Checkout', {
    value: Object.freeze({ origin: ORIGIN, open: function (id, options) { return open(id, options); } }),
    enumerable: true,
  });
})();
