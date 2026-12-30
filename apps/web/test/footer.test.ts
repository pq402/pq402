import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createViteServer } from "vitest/node";
import { base58Encode } from "@pq402xyz/sdk";
import tokens from "@/styles/tokens.json";

const web = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(web, file), "utf8");

// Next.js compiles the JSX itself, so tsconfig.json leaves it alone. Here Vite has to.
const server = await createViteServer({ configFile: false, logLevel: "error", appType: "custom", server: { middlewareMode: true, ws: false }, optimizeDeps: { noDiscovery: true }, oxc: { jsx: { runtime: "automatic" } }, resolve: { alias: { "@": resolve(web, "src") } } });
const { SiteFooter: Footer } = await (async () => {
  try { return (await server.ssrLoadModule("@/components/site/SiteFooter")) as { SiteFooter: ComponentType }; } finally { await server.close(); }
})();
const html = renderToStaticMarkup(createElement(Footer));
const links = [...html.matchAll(/<a href="([^"]+)"[^>]*>(.*?)<\/a>/g)].map(([, href, inner]) => ({ href: href!, label: inner!.replace(/<[^>]*>/g, "") }));

/** The file that answers a path on pq402.com. */
const source = (path: string) => [`src/app${path === "/" ? "" : path}/page.tsx`, `src/app${path}/route.ts`, `public${path}`, `src/content/docs/${path.replace(/^\/docs\//, "").replaceAll("/", "-")}.tsx`].find((file) => path !== "/" || file.endsWith("page.tsx") ? existsSync(resolve(web, file)) : false);

describe("footer", () => {
  it("has the three columns, in order", () => {
    const columns = [...html.matchAll(/<h2>(.*?)<\/h2><ul>(.*?)<\/ul>/g)].map(([, title, list]) => [title, [...list!.matchAll(/>([^<]+)<\/a>/g)].map(([, label]) => label!.replace("&amp;", "&"))]);
    expect(columns).toEqual([
      ["Product", ["Run an Agent", "Spending Limits", "Live Demo", "Checkout Links", "Dashboard", "Paid APIs", "Agent Sandbox", "Wallet Check", "Pricing"]],
      ["Developers", ["Docs", "API Playground", "Transaction Inspector", "Receipt Verifier", "Test Wallet", "Readiness", "GitHub", "npm SDK", "crates.io"]],
      ["Network", ["Live Feed", "Status", "Payment Proof", "Networks", "Agent Payments", "Discovery Files", "Security Model", "Quantum Challenges", "Optional @qavvi/capsules"]],
    ]);
  });
  it.each(links.filter(({ href }) => href.startsWith("/") || href.startsWith("#")).map(({ href }) => href))("%s has a page, a route or a file, and its anchor", (href) => {
    const [path = "", hash] = href.split("#");
    const file = source(path);
    expect(file, href).toBeDefined();
    // The live feed is a component that the status page shows, and the homepage is made of bands.
    const bands = [...read(file!).matchAll(/from "@\/(components\/site\/\w+)"/g)].map(([, band]) => read(`src/${band}.tsx`)).join("");
    if (hash) expect(read(file!) + bands + (read(file!).includes("<LiveFeed") ? read("src/components/LiveFeed.tsx") : "")).toContain(`id="${hash}"`);
  });
  it("links every page of the site, so a new one can't be forgotten", async () => {
    const { pages } = await import("@/content/site-map");
    const linked = new Set(links.map(({ href }) => href.split("#")[0]));
    expect(Object.values(pages).map(({ path }) => path).filter((path) => !linked.has(path))).toEqual([]);
  });
  it("sends people to pages, never to raw API answers", () => {
    expect(links.filter(({ href }) => href.startsWith("/api/"))).toEqual([]);
    const network = Object.fromEntries(links.map(({ href, label }) => [label, href]));
    expect(network).toMatchObject({ "Live Feed": "/status#feed", Status: "/status", Networks: "/docs/networks", "Agent Payments": "/docs/agents", "Discovery Files": "/docs/api#machine-readable" });
  });
  it("opens every page in this tab with plain links", () => {
    expect(html).not.toContain("target=");
    for (const f of ["SiteFooter", "FooterView"]) expect(read(`src/components/site/${f}.tsx`)).not.toMatch(/from ['"]next\/link['"]/);
  });
  it("leaves the site only for our own accounts and packages", () => {
    expect([...new Set(links.map(({ href }) => href).filter((href) => !/^[/#]/.test(href)))].sort()).toEqual([
      "https://crates.io/crates/pq402-wire", "https://github.com/pq402/pq402", "https://www.npmjs.com/package/@pq402xyz/sdk", "https://x.com/usepqpay", "mailto:dev@pq402.com",
    ]);
  });
  it("ends with the year, the legal pages and a button to the top", () => {
    expect(html).toContain(`© ${new Date().getFullYear()} PQ402`);
    expect(links.slice(-2)).toEqual([{ href: "/privacy", label: "Privacy" }, { href: "/terms", label: "Terms" }]);
    expect(html).toMatch(/<button type="button"[^>]*>Back to top<\/button>/);
  });
  it("introduces PQ402, and shows the released version with a link to the live feed", () => {
    expect(html).toContain("Post-quantum HTTP 402 payment rails for Solana.");
    const { version } = JSON.parse(read("../../packages/sdk/package.json")) as { version: string };
    expect(links).toContainEqual({ href: "/status#feed", label: `Live feed · v${version}` });
  });
  it("says what settles where today", () => {
    // Without the tags: names such as ML-DSA-65 sit in a span that keeps them on one line.
    expect(html.replace(/<[^>]*>/g, "")).toContain("Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.");
  });
  it("names its icon links for screen readers", () => {
    expect(html).toContain('aria-label="PQ402 on X"');
    expect(html).toContain('aria-label="PQ402 on GitHub"');
    expect(links.filter(({ label }) => !label)).toHaveLength(2);
  });
  it("holds no Solana address", () => {
    expect(html).not.toMatch(/\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/);
  });
  it("takes its dark colors from the tokens", () => {
    expect(tokens.primitive.pq).toMatchObject({ dark: "#1b181e", orange: "#ff4b1f", pink: "#ffb2e7", white: "#ffffff" });
    expect(read("src/components/site/SiteFooter.module.css")).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
    expect(html).toMatch(/<footer class="[^"]*\bdark\b|<footer class="[^"]*_dark_/);
  });
});

describe("footer at launch", () => {
  afterEach(() => vi.unstubAllEnvs());
  const address = base58Encode(new Uint8Array(32).fill(5));
  const pump = `https://pump.fun/coin/${address}`;
  const about = /\$PQPAY|\$PQ402|pump\.fun|treasury|buyback|reserve|href="\/(?:token|network)/i;
  it("shows nothing about the token until a valid address is set", () => {
    expect(html).not.toMatch(about);
    vi.stubEnv("NEXT_PUBLIC_PQ402_PUMP_URL", pump);
    vi.stubEnv("NEXT_PUBLIC_PQ402_CA", "soon");
    expect(renderToStaticMarkup(createElement(Footer))).toBe(html);
  });
  it("adds a column for the token, its address in full and both links to pump.fun", () => {
    vi.stubEnv("NEXT_PUBLIC_PQ402_PUMP_URL", pump);
    vi.stubEnv("NEXT_PUBLIC_PQ402_CA", address);
    const shown = renderToStaticMarkup(createElement(Footer));
    expect(shown.replace("<wbr/>", "")).toContain(`<a href="/token">$PQPAY</a><code translate="no">${address}</code>`);
    expect(shown).toContain(`<a href="${pump}" aria-label="$PQPAY on pump.fun">`);
    expect(shown.split(`href="${pump}"`)).toHaveLength(3);
    const column = shown.match(/<h2>\$PQPAY<\/h2><ul>(.*?)<\/ul>/)![1]!;
    expect([...column.matchAll(/href="([^"]+)"[^>]*>([^<]+)</g)].map(([, href, label]) => [label, href])).toEqual([["Contract Address", "/token"], ["Holder Tiers", "/network#tiers"], ["Creator Fees", "/network#fees"], ["Treasury", "/network#treasury"], ["Buybacks", "/buybacks"], ["Reserve Wallet", "/buybacks#reserve"]]);
    expect(shown.match(/<h2>Network<\/h2><ul>(.*?)<\/ul>/)![1]).toBe(html.match(/<h2>Network<\/h2><ul>(.*?)<\/ul>/)![1]);
    for (const page of ["token", "network", "buybacks"]) expect(source(`/${page}`)).toBeDefined();
    for (const id of ["tiers", "fees", "treasury"]) expect(read("src/app/network/page.tsx")).toContain(`id="${id}"`);
    expect(read("src/components/tools/BuybackTool.tsx")).toContain('id="reserve"');
  });
});
