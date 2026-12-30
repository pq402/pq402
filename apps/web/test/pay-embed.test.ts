import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CheckoutReceipt } from "@pq402xyz/sdk";
import { connectEmbed, isHello } from "@/lib/pay-embed";
import nextConfig from "../next.config";

const SOURCE = readFileSync(new URL("../public/embed.js", import.meta.url), "utf8");
const ID = "pl_abcdefghijkmnopq", OTHER = "cs_abcdefghijkmnopq", HASH = "ab".repeat(32), ORIGIN = "https://pq402.com";
const receipt = (change: Record<string, unknown> = {}) => ({
  id: HASH, order: { checkoutId: ID }, receipt: { hash: HASH, signature: "s", publicKey: "k", fields: { transaction: "t", amount: "1" } }, ...change,
});

/** Just enough of a browser for embed.js. The dialog itself is tested in Chrome by hand. */
class Node {
  attributes: Record<string, string> = {};
  children: Node[] = [];
  listeners: Record<string, ((event: unknown) => void)[]> = {};
  hidden = false; textContent = ""; isConnected = true; opened = false; events: { type: string; detail?: unknown }[] = [];
  contentWindow?: { postMessage: ReturnType<typeof vi.fn> };
  adoptedStyleSheets: unknown[] = [];
  style = { getPropertyValue: () => "", getPropertyPriority: () => "", setProperty: () => {}, removeProperty: () => {} };
  constructor(readonly tag: string, readonly all: Node[]) { all.push(this); if (tag === "iframe") this.contentWindow = { postMessage: vi.fn() }; }
  setAttribute(name: string, value: string) { this.attributes[name] = String(value); }
  getAttribute(name: string) { return this.attributes[name] ?? null; }
  hasAttribute(name: string) { return name in this.attributes; }
  appendChild(child: Node) { this.children.push(child); return child; }
  replaceChildren(...children: Node[]) { this.children = children; }
  addEventListener(type: string, listener: (event: unknown) => void) { (this.listeners[type] ??= []).push(listener); }
  fire(type: string, event: unknown = {}) { for (const listener of this.listeners[type] ?? []) listener(event); }
  dispatchEvent(event: { type: string; detail?: unknown }) { this.events.push(event); }
  attachShadow() { return new Node("#shadow", this.all); }
  showModal() { this.opened = true; }
  close() { this.opened = false; this.fire("close"); }
  matches() { return false; }
  focus() {} remove() {}
}

function load({ src = `${ORIGIN}/embed.js` as string | null, times = 1 } = {}) {
  const all: Node[] = [], page = new Node("#document", all), handlers = new Set<(event: unknown) => void>();
  const errors = vi.fn(), assign = vi.fn();
  class Dialog extends Node {}
  class Doc { adoptedStyleSheets = []; }
  const window: Record<string, unknown> = {
    innerWidth: 1000, location: { assign },
    addEventListener: (_: string, handler: (event: unknown) => void) => handlers.add(handler),
    removeEventListener: (_: string, handler: (event: unknown) => void) => handlers.delete(handler),
  };
  const document = Object.assign(page, {
    currentScript: src === null ? null : { src }, documentElement: Object.assign(new Node("html", all), { clientWidth: 1000 }), body: new Node("body", all), activeElement: null,
    createElement: (tag: string) => (tag === "dialog" ? new Dialog(tag, all) : new Node(tag, all)), createElementNS: (_: string, tag: string) => new Node(tag, all),
  });
  const context = {
    window, document, URL, setTimeout, clearTimeout, console: { error: errors }, HTMLDialogElement: Dialog, Element: Node, Document: Object.assign(function () {}, { prototype: new Doc() }),
    CSSStyleSheet: class { replaceSync() {} }, CustomEvent: class { constructor(readonly type: string, readonly init: { detail?: unknown }) {} get detail() { return this.init.detail; } }, getComputedStyle: () => ({ paddingRight: "0px" }),
  };
  for (let i = 0; i < times; i++) runInNewContext(SOURCE, context);
  const frame = () => all.filter((node) => node.tag === "iframe").at(-1)!;
  return {
    api: window.PQ402Checkout as { origin: string; open(id: unknown, options?: object): { close(): void } | null } | undefined,
    all, page, errors, handlers, frame, dialog: () => all.filter((node) => node.tag === "dialog").at(-1)!,
    click(node: Node, extra = {}) { const event = { button: 0, defaultPrevented: false, preventDefault: vi.fn(), composedPath: () => [node, page], ...extra }; page.fire("click", event); return event; },
    send(data: unknown, { origin = ORIGIN, source = frame().contentWindow as unknown } = {}) {
      for (const handler of [...handlers]) handler({ data: typeof data === "object" && data && !Array.isArray(data) ? { source: "pq402-checkout", version: 1, id: ID, ...data } : data, origin, source });
    },
  };
}

describe("embed.js", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("takes the origin from its own address and refuses to run without a safe one", () => {
    expect(load().api?.origin).toBe(ORIGIN);
    expect(load({ src: "http://localhost:3000/embed.js?v=2" }).api?.origin).toBe("http://localhost:3000");
    for (const src of [null, "", "http://pq402.com/embed.js", "http://localhost.example/embed.js", "data:text/javascript,1"]) {
      const page = load({ src });
      expect(page.api).toBeUndefined();
      expect(page.errors).toHaveBeenCalledOnce();
    }
  });
  it("does nothing the second time it is loaded", () => {
    const page = load({ times: 2 });
    expect(page.page.listeners.click).toHaveLength(1);
  });
  it("opens the checkout in its frame, and refuses anything that isn't an ID", () => {
    const page = load();
    page.api!.open(ID);
    expect(page.frame().attributes.src).toBe(`${ORIGIN}/pay/${ID}?embed=1`);
    expect(page.dialog().opened).toBe(true);
    for (const id of ["", "pl_short", `${ID}x`, "pl_abcdefghijkmnop0", "../verify", `${ID}?x=1`, `javascript:${ID}`, null, { toString: () => ID }]) {
      expect(() => load().api!.open(id)).toThrow(/PQ402/);
    }
  });
  it("answers `ready` to the checkout's origin only", () => {
    const page = load();
    page.api!.open(ID);
    page.send({ type: "ready" });
    expect(page.frame().contentWindow!.postMessage.mock.calls).toEqual([[{ source: "pq402-embed", version: 1, type: "hello", id: ID }, ORIGIN]]);
  });
  it("reports a payment once, to the callback and the element, with the public parts only", () => {
    const page = load(), button = new Node("button", page.all);
    button.setAttribute("data-pq402-link", ID);
    expect(page.click(button).preventDefault).toHaveBeenCalledOnce();
    page.send({ type: "success", receipt: receipt({ customerSalt: "private" }) });
    page.send({ type: "success", receipt: receipt() });
    expect(button.events.map(({ type, detail }) => ({ type, detail }))).toEqual([{ type: "pq402:success", detail: receipt() }]);
    page.dialog().close();
    expect(button.events.at(-1)!.type).toBe("pq402:close");
    expect(page.handlers.size).toBe(0);
  });
  it("ignores another origin, another window and malformed or foreign messages", () => {
    const page = load(), onSuccess = vi.fn();
    page.api!.open(ID, { onSuccess });
    const good = { type: "success", receipt: receipt() };
    page.send(good, { origin: "https://pq402.com.example" });
    page.send(good, { origin: "http://pq402.com" });
    page.send(good, { origin: "null" });
    page.send(good, { source: {} });
    page.send(good, { source: null });
    for (const data of [null, "success", 1, [], { ...good, source: "other" }, { ...good, version: 2 }, { ...good, id: OTHER }, { ...good, type: "paid" }]) page.send(data);
    const bad = [
      undefined, null, "x", [], receipt({ id: "x" }), receipt({ id: HASH.toUpperCase() }), receipt({ id: "cd".repeat(32) }), receipt({ order: null }), receipt({ order: { checkoutId: OTHER } }),
      receipt({ receipt: null }), receipt({ receipt: { hash: HASH, signature: "s", publicKey: "k", fields: null } }), receipt({ receipt: { hash: HASH, signature: 1, publicKey: "k", fields: { transaction: "t", amount: "1" } } }),
      receipt({ receipt: { hash: HASH, signature: "s", publicKey: "k", fields: { transaction: "t", amount: 1 } } }),
    ];
    for (const value of bad) page.send({ type: "success", receipt: value });
    expect(onSuccess).not.toHaveBeenCalled();
    page.send(good);
    expect(onSuccess).toHaveBeenCalledOnce();
  });
  it("asks before closing while a payment is being confirmed", () => {
    const page = load(), onClose = vi.fn();
    const checkout = page.api!.open(ID, { onClose })!;
    page.send({ type: "busy", busy: "yes" });
    page.send({ type: "busy", busy: true });
    page.send({ type: "close" });
    checkout.close();
    expect(onClose).not.toHaveBeenCalled();
    page.send({ type: "busy", busy: false });
    page.send({ type: "close" });
    expect(onClose).toHaveBeenCalledOnce();
  });
  it("stays open while a payment is being confirmed, also if the browser closes the dialog, and reports the payment", () => {
    const page = load(), onSuccess = vi.fn(), onClose = vi.fn();
    const escape = () => {
      const event = { key: "Escape", preventDefault: vi.fn() };
      for (const handler of [...page.handlers]) handler(event);
      return event.preventDefault.mock.calls.length > 0;
    };
    page.api!.open(ID, { onSuccess, onClose });
    expect(escape()).toBe(false);
    page.send({ type: "busy", busy: true });
    expect([escape(), escape(), escape()]).toEqual([true, true, true]);
    page.dialog().close();
    expect(page.dialog().opened).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    page.send({ type: "success", receipt: receipt() });
    expect(onSuccess).toHaveBeenCalledOnce();
    page.dialog().close();
    expect(onClose).toHaveBeenCalledOnce();
    expect(page.handlers.size).toBe(0);
  });
  it("closes during a payment when the buyer chooses to", () => {
    const page = load(), onClose = vi.fn();
    page.api!.open(ID, { onClose });
    page.send({ type: "busy", busy: true });
    page.all.find((node) => node.textContent === "Close anyway")!.fire("click");
    expect(onClose).toHaveBeenCalledOnce();
  });
  it("leaves clicks alone that the site or the browser handles", () => {
    for (const extra of [{ defaultPrevented: true }, { metaKey: true }, { ctrlKey: true }, { button: 1 }]) {
      const page = load(), link = new Node("a", page.all);
      link.setAttribute("data-pq402-link", ID);
      expect(page.click(link, extra).preventDefault).not.toHaveBeenCalled();
      expect(page.dialog()).toBeUndefined();
    }
  });
  it("never parses text as HTML or sets inline style attributes and handlers", () => {
    expect(SOURCE).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\b|new Function|\.on[a-z]+ ?=|cssText|'style'/);
  });
});

describe("the checkout's side of the messages", () => {
  const listeners: Record<string, (event: unknown) => void> = {};
  const parent = { postMessage: vi.fn() };
  const hello = { source: parent, origin: "https://shop.example", data: { source: "pq402-embed", version: 1, type: "hello", id: ID } };
  const window = { parent: parent as unknown, addEventListener: (type: string, f: (event: unknown) => void) => { listeners[type] = f; }, removeEventListener: (type: string) => { delete listeners[type]; } };
  beforeEach(() => { parent.postMessage.mockClear(); vi.stubGlobal("window", window); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("sends a receipt only to the origin that answered", () => {
    const link = connectEmbed(ID)!;
    link.success({ ...receipt(), customerSalt: "private" } as unknown as CheckoutReceipt);
    expect(parent.postMessage.mock.calls).toEqual([[{ source: "pq402-checkout", version: 1, id: ID, type: "ready" }, "*"]]);
    listeners.message!({ ...hello, source: {} });
    expect(parent.postMessage).toHaveBeenCalledOnce();
    listeners.message!(hello);
    listeners.message!({ ...hello, origin: "https://later.example" });
    link.busy(false);
    expect(parent.postMessage.mock.calls.slice(1)).toEqual([
      [{ source: "pq402-checkout", version: 1, id: ID, type: "success", receipt: receipt() }, "https://shop.example"],
      [{ source: "pq402-checkout", version: 1, id: ID, type: "busy", busy: false }, "https://shop.example"],
    ]);
    link.stop();
    expect(listeners).toEqual({});
  });
  it("checks who says hello", () => {
    expect(isHello(hello as never, parent, ID)).toBe(true);
    for (const change of [{ source: null }, { origin: "null" }, { data: null }, { data: "hello" }, { data: { ...hello.data, id: OTHER } }, { data: { ...hello.data, version: 2 } }, { data: { ...hello.data, source: "x" } }]) {
      expect(isHello({ ...hello, ...change } as never, parent, ID)).toBe(false);
    }
  });
  it("is nothing outside a frame", () => {
    const alone = { ...window };
    alone.parent = alone;
    vi.stubGlobal("window", alone);
    expect(connectEmbed(ID)).toBeNull();
  });
});

describe("framing headers", () => {
  it("lets other sites frame the checkout and nothing else", async () => {
    const rules = await nextConfig.headers!();
    const framing = rules.filter((rule) => rule.headers.some((header) => header.key === "X-Frame-Options"));
    expect(framing).toHaveLength(1);
    expect(framing[0]!.headers).toEqual([{ key: "Content-Security-Policy", value: "frame-ancestors 'self'" }, { key: "X-Frame-Options", value: "SAMEORIGIN" }]);
    // Next turns this source into the same expression, without regard to case.
    const matches = (path: string) => new RegExp(`^${framing[0]!.source}$`, "i").test(path);
    for (const path of ["/", "/pay", "/pay/dashboard", "/wallet", "/agent", "/api/v1/status", `/receipt/${HASH}`, "/pay/pl_short", `/pay/${ID}/more`, `/x/pay/${ID}`, `/pay/${ID}x`, "/embed.js"]) expect(matches(path), path).toBe(true);
    for (const path of [`/pay/${ID}`, `/pay/${OTHER}`, `/pay/${ID}/`]) expect(matches(path), path).toBe(false);
  });
});
