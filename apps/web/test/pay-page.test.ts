import { fileURLToPath } from "node:url";
import { PathParamsContext, SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createViteServer } from "vitest/node";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createLink } from "../src/components/pay/create-link";
import { guardLeaving, leavesPage } from "../src/components/pay/leave-guard";
import { EMPTY_FORM, previewOf } from "../src/lib/pay-client";
import { prepareEdgenet, submit } from "../src/lib/pay-client-flow";
import { canSave } from "../src/lib/pay-client-store";
import { ORIGIN, newLink, PRODUCT, receiptKey, resetWorld, send, shop } from "./pay-helpers";

vi.mock("../src/lib/facilitator", async () => (await import("./pay-world")).facilitatorDouble);
vi.mock("@/lib/facilitator", async () => (await import("./pay-world")).facilitatorDouble);

type Component = ComponentType<Record<string, unknown>>;
let server: Awaited<ReturnType<typeof createViteServer>>;
let Checkout: Component, Created: Component, MissingCheckout: Component, Builder: Component, Dashboard: Component;
let focusesPanel: (from: string, to: string) => boolean;
beforeAll(async () => {
  server = await createViteServer({ configFile: false, logLevel: "error", appType: "custom", server: { middlewareMode: true, ws: false }, optimizeDeps: { noDiscovery: true }, oxc: { jsx: { runtime: "automatic" } }, resolve: { alias: { "@": fileURLToPath(new URL("../src", import.meta.url)) } } });
  ({ Checkout, focusesPanel } = (await server.ssrLoadModule("@/components/pay/Checkout")) as { Checkout: Component; focusesPanel: typeof focusesPanel });
  ({ Created } = (await server.ssrLoadModule("@/components/pay/BuilderCreated")) as { Created: Component });
  ({ MissingCheckout } = (await server.ssrLoadModule("@/components/pay/MissingCheckout")) as { MissingCheckout: Component });
  ({ Builder } = (await server.ssrLoadModule("@/components/pay/Builder")) as { Builder: Component });
  ({ Dashboard } = (await server.ssrLoadModule("@/components/pay/Dashboard")) as { Dashboard: Component });
});
afterAll(() => server.close());

/** The page's own requests, answered by the real routes. */
const toRoutes = async (url: string, init?: RequestInit) => send((init?.method ?? "GET") as "GET" | "POST", url.replace("/api/v1", ""), init?.body as string | undefined, init?.headers);

describe("a link made with a merchant token", () => {
  beforeEach(() => { resetWorld(); vi.stubGlobal("fetch", toRoutes); });
  const input = PRODUCT as Parameters<typeof createLink>[0];
  const shown = (made: Awaited<ReturnType<typeof createLink>>) => renderToStaticMarkup(createElement(Created, { made, token: "", again: () => {} }));

  it("says so if the token had no links before", async () => {
    const unknown = `pqm_${"B".repeat(43)}`;
    const made = await createLink(input, unknown);
    expect(made).toMatchObject({ account: "empty", newToken: null });
    expect(shown(made)).toContain("This merchant token had no links before");
    expect(shown(made)).not.toContain("Added to your");
    expect((await createLink(input, unknown)).account).toBe("existing");
  });
  it("names the dashboard of a token that is known", async () => {
    const { token } = await newLink();
    const made = await createLink(input, token);
    expect(made.account).toBe("existing");
    expect(shown(made)).toContain("Added to your");
    expect(shown(made)).not.toContain("had no links before");
  });
  it("claims nothing if the token couldn't be looked up", async () => {
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => { if (url.endsWith("/pay/dashboard")) throw new TypeError("Failed to fetch"); return toRoutes(url, init); });
    const made = await createLink(input, `pqm_${"C".repeat(43)}`);
    expect(made.account).toBe("unchecked");
    expect(shown(made)).toContain("couldn’t check");
  });
  it("shows a new token without a token", async () => {
    const made = await createLink(input, "");
    expect(made).toMatchObject({ account: "new", newToken: expect.stringMatching(/^pqm_/) });
    expect(shown(made)).toContain("Save your merchant token");
    // The dashboard opens beside the only copy of the token.
    expect(shown(made)).toMatch(/<a href="\/pay\/dashboard" target="_blank" rel="noopener">/);
  });
});

it("the preview numbers the recipients that have no wallet yet", () => {
  const checkout = previewOf({ ...EMPTY_FORM, splits: ["50", "30", "20"].map((percent) => ({ payTo: "", percent })) });
  const html = renderToStaticMarkup(createElement(Checkout, { checkout, preview: true }));
  expect([...html.matchAll(/<code[^>]*>(Your wallet|Recipient \d)<\/code>/g)].map((found) => found[1])).toEqual(["Your wallet", "Recipient 2", "Recipient 3"]);
});

it("a missing checkout is bare in the dialog of another site only", () => {
  const html = (query: string) => renderToStaticMarkup(createElement(PathParamsContext.Provider, { value: { id: "pl_1111111111111111" } },
    createElement(SearchParamsContext.Provider, { value: new URLSearchParams(query) as never }, createElement(MissingCheckout))));
  expect(html("embed=1")).toContain("If you already paid, ask them before you pay again.");
  expect(html("embed=1")).not.toMatch(/<a |<nav/);
  expect(html("")).toMatch(/<nav/);
});

describe("a payment without a connection", () => {
  beforeEach(() => {
    vi.stubGlobal("window", { location: { origin: ORIGIN, hostname: "localhost" } });
    vi.stubGlobal("sessionStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  });
  it("names the connection while nothing is signed", async () => {
    const { bytesToBase64 } = await import("@pq402xyz/sdk");
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => { if (init?.method === "POST") throw new TypeError("Failed to fetch"); return Response.json({ receiptPublicKey: bytesToBase64(receiptKey.publicKey) }); });
    await expect(prepareEdgenet("pl_1111111111111111", {}, { total: "100", payTo: shop, splits: null }, null, () => {})).rejects.toMatchObject({ code: "offline", charged: false, message: "Couldn’t reach PQ402. Check your connection and try again." });
  });
  it("never invites a second payment once it was sent", async () => {
    const { bytesToBase64 } = await import("@pq402xyz/sdk");
    vi.stubGlobal("fetch", async () => { throw new TypeError("Failed to fetch"); });
    const payment = { url: `${ORIGIN}/api/v1/pay/pl_1111111111111111`, payload: {}, terms: {}, payer: shop, transaction: "00", receiptKey: bytesToBase64(receiptKey.publicKey) };
    const error = await submit("pl_1111111111111111", { v: 1, state: "sent", at: 0, payment, order: {}, credit: null, details: null } as never).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ charged: "unknown", message: expect.stringMatching(/may have gone through.*before you pay again/) });
  });
});

it("the payment panel takes the focus when work starts and when it ends", () => {
  for (const [from, to] of [["ready", "working"], ["working", "ready"], ["working", "unknown"], ["unknown", "working"], ["working", "paid"]] as const) expect(focusesPanel(from, to), `${from} to ${to}`).toBe(true);
  // A new step, the first look at the page and a reload leave the focus alone.
  for (const [from, to] of [["working", "working"], ["ready", "ready"], ["ready", "unknown"]] as const) expect(focusesPanel(from, to), `${from} to ${to}`).toBe(false);
});

describe("leaving before the merchant token is saved", () => {
  const here = `${ORIGIN}/pay`;
  const link = (href: string, target = "") => ({ href: new URL(href, here).href, target, hasAttribute: () => false });
  const click = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };
  const page = () => Object.assign(new EventTarget(), { location: { href: here } });
  /** Sends an event as the browser would. True if it was stopped. */
  const fire = (window: EventTarget, type: string, to?: object) => {
    const event = Object.assign(new Event(type, { cancelable: true }), click);
    if (to) Object.defineProperty(event, "target", { value: { closest: () => to } });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };

  it("knows which links leave", () => {
    for (const href of ["/", "/pay/dashboard", "/docs#pay", "/pay", "https://example.com"]) expect(leavesPage(click, link(href), here), href).toBe(true);
    for (const href of ["#content", "mailto:a@example.com"]) expect(leavesPage(click, link(href), here), href).toBe(false);
    expect(leavesPage(click, link("/", "_blank"), here)).toBe(false);
    expect(leavesPage({ ...click, metaKey: true }, link("/"), here)).toBe(false);
  });
  it("holds a link and a reload until the seller agrees, and asks once", () => {
    const window = page();
    vi.stubGlobal("window", window);
    const mayLeave = vi.fn(() => false);
    guardLeaving(mayLeave);
    expect(fire(window, "beforeunload")).toBe(true);
    expect(fire(window, "click", link("/"))).toBe(true);
    mayLeave.mockReturnValue(true);
    expect(fire(window, "click", link("/"))).toBe(false);
    expect(fire(window, "beforeunload")).toBe(false);
    expect(mayLeave).toHaveBeenCalledTimes(2);
  });
  it("ends once the token is saved", () => {
    const window = page();
    vi.stubGlobal("window", window);
    guardLeaving(() => false)();
    expect([fire(window, "beforeunload"), fire(window, "click", link("/"))]).toEqual([false, false]);
  });
});

it("knows whether the browser can keep a payment", () => {
  const kept = new Map<string, string>();
  const store = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); }, removeItem: (key: string) => { kept.delete(key); } };
  expect(canSave(store)).toBe(true);
  expect(kept.size).toBe(0);
  expect(canSave(null)).toBe(false);
  expect(canSave({ ...store, setItem: () => { throw new Error("QuotaExceededError"); } })).toBe(false);
});

it("no form can be sent by the browser before the page is ready", () => {
  for (const [form, label] of [[Builder, "Create checkout link"], [Dashboard, "Open dashboard"]] as const) {
    const button = renderToStaticMarkup(createElement(form)).match(/<button[^>]*>[^<]*<\/button>/g)!.find((html) => html.includes(label));
    expect(button, label).toMatch(/ disabled=""/);
  }
});
