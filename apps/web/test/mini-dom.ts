import { act, type ReactNode } from "react";

/** Just enough of a browser page for React to run a component with its effects. There is no layout, and only clicks are real. */
class MiniNode {
  parentNode: MiniElement | null = null;
  constructor(readonly nodeType: number, readonly nodeName: string, public nodeValue: string | null, readonly ownerDocument: object) {}
  get nextSibling(): MiniNode | null { const all = this.parentNode?.childNodes ?? []; return all[all.indexOf(this) + 1] ?? null; }
  get text(): string { return this.nodeValue ?? ""; }
  get textContent(): string { return this.text; }
  set textContent(value: string) { this.nodeValue = value; }
}
export class MiniElement extends MiniNode {
  childNodes: MiniNode[] = [];
  attributes = new Map<string, string>();
  style = { setProperty: () => {} };
  dataset: Record<string, string> = {};
  namespaceURI = "http://www.w3.org/1999/xhtml";
  constructor(readonly tagName: string, owner: object) { super(1, tagName.toUpperCase(), null, owner); }
  get firstChild() { return this.childNodes[0] ?? null; }
  get lastChild() { return this.childNodes.at(-1) ?? null; }
  appendChild(node: MiniNode) { return this.insertBefore(node, null); }
  insertBefore(node: MiniNode, before: MiniNode | null) {
    node.parentNode?.removeChild(node);
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, node);
    node.parentNode = this;
    return node;
  }
  removeChild(node: MiniNode) { this.childNodes.splice(this.childNodes.indexOf(node), 1); node.parentNode = null; return node; }
  setAttribute(name: string, value: unknown) { this.attributes.set(name, String(value)); }
  removeAttribute(name: string) { this.attributes.delete(name); }
  getAttribute(name: string) { return this.attributes.get(name) ?? null; }
  addEventListener() {}
  removeEventListener() {}
  focus() {}
  scrollIntoView() {}
  querySelector() { return null; }
  querySelectorAll() { return []; }
  getBoundingClientRect() { return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }; }
  get children(): MiniElement[] { return this.childNodes.filter((node) => node instanceof MiniElement); }
  get firstElementChild(): MiniElement | null { return this.children[0] ?? null; }
  get parentElement() { return this.parentNode; }
  /** What a reader sees, so nothing that is hidden. */
  override get text(): string { return this.attributes.has("hidden") ? "" : this.childNodes.map((node) => node.text).join(" "); }
  override get textContent() { return this.text; }
  override set textContent(value: string) { this.childNodes = value ? [new MiniNode(3, "#text", value, this.ownerDocument)] : []; }
  get seen(): MiniElement[] { return this.attributes.has("hidden") ? [] : [this, ...this.childNodes.flatMap((node) => (node instanceof MiniElement ? node.seen : []))]; }
}

export interface Page {
  root: MiniElement;
  text(): string;
  /** The buttons and links that can be used. */
  controls(): string[];
  click(name: RegExp): Promise<void>;
  /** An event of the window, such as a message. */
  send(type: string, event: object): Promise<void>;
  close(): Promise<void>;
}
/** `view` becomes `window`. It has to be there before react-dom is loaded, so that is loaded here. */
export async function openPage(content: ReactNode, view: Record<string, unknown>, stub: (name: string, value: unknown) => void): Promise<Page> {
  const listeners = new Map<string, Set<(event: object) => void>>();
  const document: Record<string, unknown> = { nodeType: 9, nodeName: "#document", hidden: false, activeElement: null, addEventListener() {}, removeEventListener() {}, getElementById: () => null, querySelector: () => null };
  const create = (tag: string) => new MiniElement(tag, document);
  Object.assign(document, { createElement: create, createElementNS: (_: string, tag: string) => create(tag), createTextNode: (text: string) => new MiniNode(3, "#text", text, document), defaultView: view, documentElement: create("html"), body: create("body") });
  Object.assign(view, {
    document, HTMLIFrameElement: class {}, dispatchEvent: () => true,
    addEventListener: (type: string, listener: (event: object) => void) => { listeners.set(type, (listeners.get(type) ?? new Set()).add(listener)); },
    removeEventListener: (type: string, listener: (event: object) => void) => { listeners.get(type)?.delete(listener); },
  });
  stub("window", view); stub("document", document); stub("IS_REACT_ACT_ENVIRONMENT", true); stub("requestAnimationFrame", (work: () => void) => setTimeout(work, 0));
  const { createRoot } = await import("react-dom/client");
  const root = create("div"), app = createRoot(root as unknown as Element);
  await act(async () => { app.render(content); });
  const controls = () => root.seen.filter((one) => one.tagName === "button" || one.tagName === "a");
  const words = (one: MiniElement) => one.text.replace(/\s+/g, " ").trim();
  return {
    root, text: () => words(root), controls: () => controls().map(words),
    async click(name) {
      const found = controls().filter((one) => name.test(words(one)));
      if (found.length !== 1) throw new Error(`${found.length} controls match ${name}: ${controls().map(words).join(" | ")}`);
      const key = Object.keys(found[0]!).find((one) => one.startsWith("__reactProps$"))!;
      const { onClick } = (found[0] as unknown as Record<string, { onClick: (event: object) => void }>)[key]!;
      await act(async () => { onClick({ preventDefault() {} }); });
    },
    async send(type, event) { await act(async () => { for (const listener of listeners.get(type) ?? []) listener(event); }); },
    async close() { await act(async () => { app.unmount(); }); },
  };
}
