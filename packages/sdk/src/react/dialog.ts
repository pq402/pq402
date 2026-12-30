import type { CheckoutReceipt } from "../checkout/types.js";

/**
 * The checkout dialog of https://pq402.com/embed.js, for bundlers. It has the same look, the same messages and the same
 * checks, and no script is loaded from another site. A test compares the two. The messages are described in embed.js.
 */
export const DIALOG_STYLES = [
  ":host{all:initial!important}",
  "*{box-sizing:border-box;margin:0;padding:0}",
  "[hidden]{display:none!important}",
  "dialog{position:fixed;inset:0;width:100%;height:100%;max-width:none;max-height:none;border:0;background:rgba(0,0,0,.45);overflow:hidden;overscroll-behavior:contain}",
  "dialog[open]{display:grid;place-items:center;animation:fade .2s ease-out}",
  "dialog::backdrop{background:transparent}",
  ".panel{position:relative;display:grid;grid-template-rows:auto auto minmax(0,1fr);width:min(480px,calc(100% - 32px));height:min(780px,calc(100% - 32px));border-radius:16px;background:#fff;color:#1b181e;overflow:hidden;outline:none;font:400 14px/1.4 system-ui,-apple-system,\"Segoe UI\",sans-serif;animation:rise .3s cubic-bezier(.19,1,.22,1)}",
  ".bar{display:flex;align-items:center;gap:8px;min-height:52px;padding:4px 6px 4px 16px;border-bottom:1px solid #efe5df}",
  ".name{flex:1;min-width:0;font:inherit;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
  "a,button{display:inline-flex;align-items:center;justify-content:center;min-height:40px;padding:0 12px;border:0;border-radius:99px;background:none;color:#1b181e;font:inherit;text-decoration:none;cursor:pointer}",
  "a:hover,button:hover{background:#efe5df}",
  ":focus-visible{outline:2px solid #ff4b1f;outline-offset:-2px}",
  ".close{width:44px;height:44px;padding:0}",
  "svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:1.6}",
  ".ask{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;padding:12px 16px;border-bottom:1px solid #efe5df;background:#f6e7e1}",
  ".ask p{flex:1 1 220px}",
  ".ask button{background:#efe5df}",
  ".ask .stay{background:#ff4b1f;color:#1b181e}",
  ".body{grid-row:3;position:relative;min-height:0}",
  ".wait{position:absolute;inset:0;display:grid;place-content:center;padding:24px;text-align:center;color:#5f5559}",
  "iframe{position:relative;display:block;width:100%;height:100%;border:0;background:transparent;color-scheme:light}",
  "iframe[data-ready]{background:#fff}",
  "@keyframes fade{from{opacity:0}}",
  "@keyframes rise{from{transform:translateY(12px)}}",
  "@media (max-width:520px){.panel{width:100%;height:100%;border-radius:0}.name{font-size:15px}a,button{min-height:44px}}",
  "@media (prefers-reduced-motion:reduce){dialog[open],.panel{animation:none}}",
].join("\n");

const ID = /^(?:pl|cs)_[1-9A-HJ-NP-Za-km-z]{16}$/;
const HASH = /^[0-9a-f]{64}$/;
const SLOW_MS = 12_000;

export interface CheckoutDialogOptions {
  /** Where the checkout is served. Defaults to https://pq402.com. */
  origin?: string;
  /**
   * Called once, when the checkout reports a payment. For the interface only: whoever uses the browser can call it with
   * anything. Deliver when your server gets the signed webhook, or after `verifyCheckoutReceipt` on your server.
   */
  onSuccess?: (receipt: CheckoutReceipt) => void;
  onClose?: () => void;
}
export interface CheckoutDialog {
  /** Asks first while a payment is being confirmed, as the close button does. */
  close(): void;
}

let current: { id: string; handle: CheckoutDialog } | null = null;

type Fields = Record<string, unknown>;
const isObject = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);

/** The shape only, and that it is for this checkout. The signature is for the server to check. */
export function isReceiptMessage(value: unknown, id: string): value is CheckoutReceipt {
  if (!isObject(value) || !isObject(value.order) || !isObject(value.receipt) || !isObject(value.receipt.fields)) return false;
  const { receipt } = value;
  const fields = receipt.fields as Fields;
  return (
    typeof value.id === "string" &&
    HASH.test(value.id) &&
    receipt.hash === value.id &&
    value.order.checkoutId === id &&
    typeof receipt.signature === "string" &&
    typeof receipt.publicKey === "string" &&
    typeof fields.transaction === "string" &&
    typeof fields.amount === "string"
  );
}

/** HTTPS, or plain HTTP on this computer while developing. */
export function checkoutOrigin(origin: string): string {
  let url: URL | undefined;
  try {
    // Safari 16 has no `URL.canParse`.
    url = new URL(origin);
  } catch {
    // Refused below.
  }
  const local = /^(localhost|127\.0\.0\.1|\[::1\]|.+\.localhost)$/.test(url?.hostname ?? "");
  if (!url || !(url.protocol === "https:" || (url.protocol === "http:" && local))) throw new TypeError("PQ402: origin must be an https address");
  return url.origin;
}

/** Text goes in as text. Nothing here parses HTML. */
function make<Tag extends keyof HTMLElementTagNameMap>(tag: Tag, props: Record<string, string>, children: Element[] = []): HTMLElementTagNameMap[Tag] {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === "text") node.textContent = value;
    else node.setAttribute(key, value);
  }
  for (const child of children) node.appendChild(child);
  return node;
}

function cross(): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  const path = document.createElementNS(ns, "path");
  svg.setAttribute("viewBox", "0 0 14 14");
  svg.setAttribute("aria-hidden", "true");
  path.setAttribute("d", "M2 2l10 10M12 2 2 12");
  svg.appendChild(path);
  return svg;
}

/** Stops the page behind from scrolling, without moving it when its scrollbar goes. Returns the way back. */
function lockScroll(): () => void {
  const root = document.documentElement;
  const { style } = root;
  const gap = window.innerWidth - root.clientWidth;
  const saved = ["overflow", "padding-right"].map((name) => [name, style.getPropertyValue(name), style.getPropertyPriority(name)] as const);
  if (gap > 0) style.setProperty("padding-right", `${(parseFloat(getComputedStyle(root).paddingRight) || 0) + gap}px`, "important");
  style.setProperty("overflow", "hidden", "important");
  return () => {
    for (const [name, value, priority] of saved) {
      if (value) style.setProperty(name, value, priority);
      else style.removeProperty(name);
    }
  };
}

function supported(): boolean {
  return (
    typeof HTMLDialogElement === "function" &&
    "showModal" in HTMLDialogElement.prototype &&
    "attachShadow" in Element.prototype &&
    "adoptedStyleSheets" in Document.prototype
  );
}

/** A mistake in the site's own code mustn't keep the dialog open. It is still reported. */
function call<Args extends unknown[]>(fn: ((...args: Args) => void) | undefined, ...args: Args): void {
  try {
    fn?.(...args);
  } catch (error) {
    setTimeout(() => {
      throw error;
    });
  }
}

/**
 * Opens a payment link or checkout session in a dialog over the page. Returns null if another checkout is open, or if
 * the browser has no dialogs and goes to the checkout's own page instead. For browsers only.
 */
export function openCheckout(id: string, options: CheckoutDialogOptions = {}, opener?: HTMLElement | null): CheckoutDialog | null {
  if (!ID.test(id)) throw new TypeError("PQ402: that is not the ID of a payment link or checkout session.");
  const origin = checkoutOrigin(options.origin ?? "https://pq402.com");
  if (current) return current.id === id ? current.handle : null;
  const page = `${origin}/pay/${id}`;
  if (!supported()) {
    window.location.assign(page);
    return null;
  }

  const back = document.activeElement as HTMLElement | null;
  let busy = false;
  let paid = false;
  const frame = make("iframe", { src: `${page}?embed=1`, title: "PQ402 checkout", allow: "clipboard-write", referrerpolicy: "strict-origin" });
  const wait = make("p", { class: "wait", role: "status", text: "Loading the checkout." });
  const closer = make("button", { type: "button", class: "close", "aria-label": "Close checkout" }, [cross()]);
  const stay = make("button", { type: "button", class: "stay", text: "Keep open" });
  const leave = make("button", { type: "button", text: "Close anyway" });
  const ask = make("div", { class: "ask", role: "alert" });
  ask.hidden = true;
  const panel = make("div", { class: "panel", tabindex: "-1", autofocus: "" }, [
    make("div", { class: "bar" }, [
      make("h2", { class: "name", id: "name", text: `Checkout on ${origin.replace(/^https?:\/\//, "")}` }),
      make("a", { href: page, target: "_blank", rel: "noopener", "aria-label": "Open in a new tab", text: "New tab" }),
      closer,
    ]),
    ask,
    make("div", { class: "body" }, [wait, frame]),
  ]);
  const dialog = make("dialog", { "aria-labelledby": "name" }, [panel]);
  const host = make("div", {});
  const root = host.attachShadow({ mode: "closed" });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(DIALOG_STYLES);
  root.adoptedStyleSheets = [sheet];
  root.appendChild(dialog);

  const requestClose = () => {
    if (!busy) return dialog.close();
    if (!ask.hidden) return;
    ask.replaceChildren(make("p", { text: "A payment is being confirmed. If you close this, it may still go through." }), stay, leave);
    ask.hidden = false;
    stay.focus();
  };
  const onMessage = (event: MessageEvent) => {
    if (event.origin !== origin || event.source !== frame.contentWindow) return;
    const data: unknown = event.data;
    if (!isObject(data) || data.source !== "pq402-checkout" || data.version !== 1 || data.id !== id) return;
    if (data.type === "ready") {
      clearTimeout(slow);
      wait.hidden = true;
      frame.setAttribute("data-ready", "");
      frame.contentWindow!.postMessage({ source: "pq402-embed", version: 1, type: "hello", id }, origin);
    } else if (data.type === "busy" && typeof data.busy === "boolean") {
      busy = data.busy;
      if (!busy && !ask.hidden) {
        ask.hidden = true;
        panel.focus();
      }
    } else if (data.type === "close") {
      requestClose();
    } else if (data.type === "success" && !paid && isReceiptMessage(data.receipt, id)) {
      paid = true;
      busy = false;
      ask.hidden = true;
      const { id: receiptId, order, receipt } = data.receipt;
      call(options.onSuccess, { id: receiptId, order, receipt });
    }
  };
  // Chromium lets a page refuse only one Escape in a row. The next one closes the dialog, unless its key press is refused.
  const onKey = (event: KeyboardEvent) => {
    if (!busy || event.key !== "Escape") return;
    event.preventDefault();
    requestClose();
  };
  const slow = setTimeout(() => {
    wait.textContent = "The checkout hasn’t answered yet. You can open it in a new tab.";
  }, SLOW_MS);
  const unlock = lockScroll();
  window.addEventListener("message", onMessage);
  window.addEventListener("keydown", onKey, true);
  closer.addEventListener("click", requestClose);
  leave.addEventListener("click", () => {
    busy = false;
    dialog.close();
  });
  stay.addEventListener("click", () => {
    ask.hidden = true;
    panel.focus();
  });
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    requestClose();
  });
  dialog.addEventListener("close", () => {
    // The browser closed it, for example with Android's back button. The frame is still there.
    if (busy && host.isConnected) {
      dialog.showModal();
      return requestClose();
    }
    clearTimeout(slow);
    window.removeEventListener("message", onMessage);
    window.removeEventListener("keydown", onKey, true);
    host.remove();
    unlock();
    current = null;
    const target = opener?.isConnected ? opener : back;
    if (target?.isConnected && typeof target.focus === "function") target.focus({ preventScroll: true });
    call(options.onClose);
  });

  current = { id, handle: Object.freeze({ close: requestClose }) };
  document.body.appendChild(host);
  dialog.showModal();
  return current.handle;
}
