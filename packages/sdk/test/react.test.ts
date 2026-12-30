import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkoutOrigin, DIALOG_STYLES, isReceiptMessage } from "../src/react/dialog.js";
import { openCheckout, Pq402CheckoutButton } from "../src/react/index.js";

const ID = "pl_abcdefghijkmnopq";

describe("Pq402CheckoutButton", () => {
  it("renders on a server as an ordinary button, with the caller's attributes", () => {
    const html = renderToStaticMarkup(
      createElement(Pq402CheckoutButton, { linkId: ID, className: "buy", disabled: true, onSuccess: () => undefined }, "Buy <now>"),
    );
    expect(html).toBe('<button class="buy" disabled="" type="button" aria-haspopup="dialog">Buy &lt;now&gt;</button>');
    expect(renderToStaticMarkup(createElement(Pq402CheckoutButton, { linkId: ID }))).toContain(">Pay</button>");
  });

  it("lets the caller cancel the click", () => {
    let button: { props: { onClick: (event: unknown) => void } } | null = null;
    const onClick = vi.fn((event: { preventDefault(): void }) => event.preventDefault());
    const Probe = () => {
      button = Pq402CheckoutButton({ linkId: ID, onClick: onClick as never }) as never;
      return null;
    };
    renderToStaticMarkup(createElement(Probe));
    const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, currentTarget: null };
    // Opening would need a browser and throw here.
    expect(() => button!.props.onClick(event)).not.toThrow();
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

/** Just enough of a browser to open the dialog. How Chrome treats Escape was checked in Chrome. */
class FakeElement {
  children: FakeElement[] = [];
  listeners: Record<string, Array<(event: unknown) => void>> = {};
  hidden = false; textContent = ""; isConnected = true; open = false; clientWidth = 0;
  contentWindow = { postMessage: vi.fn() };
  style = { getPropertyValue: () => "", getPropertyPriority: () => "", setProperty() {}, removeProperty() {} };
  constructor(readonly tag: string) {}
  setAttribute() {}
  appendChild(child: FakeElement) { this.children.push(child); }
  replaceChildren(...children: FakeElement[]) { this.children = children; }
  addEventListener(type: string, listener: (event: unknown) => void) { (this.listeners[type] ??= []).push(listener); }
  removeEventListener(type: string, listener: unknown) { this.listeners[type] = this.listeners[type]!.filter((item) => item !== listener); }
  fire(type: string, event: unknown = {}) { for (const listener of this.listeners[type] ?? []) listener(event); }
  attachShadow() { return new FakeElement("#shadow"); }
  showModal() { this.open = true; }
  close() { this.open = false; this.fire("close"); }
  focus() {}
  remove() {}
}

describe("the dialog while a payment is being confirmed", () => {
  afterEach(() => vi.unstubAllGlobals());

  function open() {
    const made: FakeElement[] = [];
    const window = Object.assign(new FakeElement("window"), { innerWidth: 0 });
    class Dialog extends FakeElement {}
    vi.stubGlobal("window", window);
    vi.stubGlobal("HTMLDialogElement", Dialog);
    vi.stubGlobal("Element", FakeElement);
    vi.stubGlobal("Document", class { get adoptedStyleSheets() { return []; } });
    vi.stubGlobal("CSSStyleSheet", class { replaceSync() {} });
    const createElement = (tag: string) => {
      const element = tag === "dialog" ? new Dialog(tag) : new FakeElement(tag);
      made.push(element);
      return element;
    };
    vi.stubGlobal("document", { activeElement: null, documentElement: new FakeElement("html"), body: new FakeElement("body"), createElement, createElementNS: (_: string, tag: string) => createElement(tag) });
    const onSuccess = vi.fn(), onClose = vi.fn();
    openCheckout(ID, { onSuccess, onClose });
    const find = (tag: string, text = "") => made.find((item) => item.tag === tag && item.textContent.startsWith(text))!;
    const send = (data: object) => window.fire("message", { origin: "https://pq402.com", source: find("iframe").contentWindow, data: { source: "pq402-checkout", version: 1, id: ID, ...data } });
    const escape = () => {
      const event = { key: "Escape", preventDefault: vi.fn() };
      window.fire("keydown", event);
      return event.preventDefault.mock.calls.length > 0;
    };
    return { dialog: find("dialog"), leave: find("button", "Close anyway"), window, send, escape, onSuccess, onClose };
  }
  const hash = "ab".repeat(32);
  const receipt = { id: hash, order: { checkoutId: ID }, receipt: { hash, signature: "s", publicKey: "k", fields: { transaction: "t", amount: "1" } } };

  it("refuses every Escape, reopens if the browser closes it anyway, and still reports the payment", () => {
    const { dialog, window, send, escape, onSuccess, onClose } = open();
    expect(escape()).toBe(false);
    send({ type: "busy", busy: true });
    expect([escape(), escape(), escape()]).toEqual([true, true, true]);
    dialog.close();
    expect(dialog.open).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    send({ type: "success", receipt });
    expect(onSuccess).toHaveBeenCalledOnce();
    expect(escape()).toBe(false);
    dialog.close();
    expect(dialog.open).toBe(false);
    expect(onClose).toHaveBeenCalledOnce();
    expect(window.listeners).toMatchObject({ message: [], keydown: [] });
  });

  it("closes when the buyer chooses to", () => {
    const { dialog, leave, send, onClose } = open();
    send({ type: "busy", busy: true });
    leave.fire("click");
    expect(dialog.open).toBe(false);
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe("the dialog", () => {
  it("is the one of embed.js: the same styles, texts and messages", () => {
    const embed = readFileSync(new URL("../../../apps/web/public/embed.js", import.meta.url), "utf8");
    const own = readFileSync(new URL("../src/react/dialog.ts", import.meta.url), "utf8");
    const block = embed.split("var STYLES = [")[1]!.split("].join(")[0]!;
    expect([...block.matchAll(/^ {4}'(.*)',$/gm)].map((match) => match[1])).toEqual(DIALOG_STYLES.split("\n"));
    const after = (source: string, from: string) => source.split(from)[1]!;
    const code = after(own, "function make<");
    const quoted = [...after(embed, "function make(").split("document.addEventListener('click'")[0]!.matchAll(/'((?:[^'\\\n])+)'/g)].map((match) => match[1]!);
    // What embed.js has for its script tag and its element events.
    const others = ["PQ402: that is not the ID of a payment link or checkout session.", "pq402:success", "pq402:close", "key", "hidden"];
    const wanted = quoted.filter((text) => text.length > 3 && !others.includes(text) && !/^(function|object|number)$/.test(text));
    expect(wanted.length).toBeGreaterThan(50);
    expect(wanted.filter((text) => !code.includes(text) && !code.includes(text.replace(/^\/pay\/$/, "/pay/${id}")))).toEqual([]);
  });

  it("takes only a receipt for this checkout", () => {
    const hash = "ab".repeat(32);
    const good = { id: hash, order: { checkoutId: ID }, receipt: { hash, signature: "s", publicKey: "k", fields: { transaction: "t", amount: "1" } } };
    expect(isReceiptMessage(good, ID)).toBe(true);
    for (const bad of [null, [], { ...good, id: "x" }, { ...good, id: "cd".repeat(32) }, { ...good, order: { checkoutId: "pl_1111111111111111" } }, { ...good, receipt: { ...good.receipt, fields: null } }, { ...good, receipt: { ...good.receipt, signature: 5 } }]) {
      expect(isReceiptMessage(bad, ID)).toBe(false);
    }
  });

  it("opens only checkouts, from https or this computer", () => {
    for (const id of ["", "pl_x", `${ID}/../x`, "https://evil.example"]) expect(() => openCheckout(id)).toThrow(TypeError);
    expect(checkoutOrigin("https://pq402.com/anything")).toBe("https://pq402.com");
    expect(checkoutOrigin("http://localhost:3000")).toBe("http://localhost:3000");
    for (const origin of ["http://pq402.com", "javascript:alert(1)", "data:text/html,x", "pq402.com", ""]) expect(() => checkoutOrigin(origin)).toThrow("PQ402: origin must be an https address");
  });

  it("does the same in browsers without URL.canParse, such as Safari 16", () => {
    const canParse = Object.getOwnPropertyDescriptor(URL, "canParse")!;
    delete (URL as { canParse?: unknown }).canParse;
    try {
      expect(checkoutOrigin("https://pq402.com/anything")).toBe("https://pq402.com");
      expect(() => checkoutOrigin("pq402.com")).toThrow("PQ402: origin must be an https address");
    } finally {
      Object.defineProperty(URL, "canParse", canParse);
    }
  });
});
