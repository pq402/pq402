import { createElement, type FunctionComponent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { docPages } from "@/content/docs/nav";

type State = "up" | "ended";
const PAGES = {
  agent: () => import("@/app/agent/page"), limits: () => import("@/app/limits/page"), playground: () => import("@/app/playground/page"), sandbox: () => import("@/app/sandbox/page"),
  wallet: () => import("@/app/wallet/page"), directory: () => import("@/app/directory/page"), verify: () => import("@/app/verify/page"), inspector: () => import("@/app/inspector/page"),
  proof: () => import("@/app/proof/page"), quantum: () => import("@/app/quantum/page"), docs: () => import("@/app/docs/page"),
};
async function during(state: State) {
  vi.resetModules();
  const client = await import("@/lib/test-network-client");
  vi.doMock("@/lib/test-network-client", () => ({ ...client, useTestNetwork: () => ({ state, mainnet: true }) }));
}
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
async function said(name: keyof typeof PAGES, state: State): Promise<string> {
  await during(state);
  const { default: Page } = await PAGES[name]();
  return text(renderToStaticMarkup(createElement(Page as FunctionComponent)));
}
afterEach(() => { vi.doUnmock("@/lib/test-network-client"); });

/** Offers and promises that need the network. */
const OFFERS = [/free test SOL/, /test SOL to spend/, /Pay with test SOL/, /Make a test payment/, /Open the latest payment/, /settle it on Solana’s test network/, /Then let it buy/, /When it ends, this/, /One click creates/];
/** What each page says about it while it runs. */
const OFFERED: Partial<Record<keyof typeof PAGES, string>> = {
  agent: "or with free test SOL", limits: "Then let it buy", playground: "settle it on Solana’s test network", wallet: "test SOL to spend", directory: "Pay with test SOL",
  verify: "Make a test payment", inspector: "Open the latest payment", proof: "When it ends, this transaction",
};
const names = Object.keys(PAGES) as (keyof typeof PAGES)[];

describe("one build before and after the test network ends", () => {
  it.each(names)("/%s doesn't say that it has ended while it runs", async (name) => {
    const words = await said(name, "up");
    expect(words).not.toMatch(/has ended|network ended/);
    if (OFFERED[name]) expect(words).toContain(OFFERED[name]);
  });
  it.each(names)("/%s offers nothing that needs it afterwards", async (name) => {
    const words = await said(name, "ended");
    for (const offer of OFFERS) expect(words).not.toMatch(offer);
  });
  it("adds a note to the docs pages that use it, and only afterwards", async () => {
    for (const state of ["up", "ended"] as const) {
      await during(state);
      const { default: Page } = await import("@/app/docs/[...slug]/page");
      const noted: string[] = [];
      for (const { slug } of docPages) {
        const html = renderToStaticMarkup(await Page({ params: Promise.resolve({ slug: slug.split("/") }) }));
        if (html.includes("The Solana test network has ended")) noted.push(slug);
      }
      if (state === "up") expect(noted).toEqual([]);
      else for (const slug of ["quickstart", "mcp", "sessions", "agents", "networks", "local"]) expect(noted).toContain(slug);
    }
  });
});
