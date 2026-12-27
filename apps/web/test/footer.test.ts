import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createViteServer } from "vitest/node";
import tokens from "@/styles/tokens.json";

const web = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(web, file), "utf8");

// Next.js compiles the JSX itself, so tsconfig.json leaves it alone. Here Vite has to.
const server = await createViteServer({ configFile: false, logLevel: "error", appType: "custom", server: { middlewareMode: true, ws: false }, optimizeDeps: { noDiscovery: true }, oxc: { jsx: { runtime: "automatic" } }, resolve: { alias: { "@": resolve(web, "src") } } });
const { Footer } = await (async () => {
  try { return (await server.ssrLoadModule("@/components/Footer")) as { Footer: ComponentType }; } finally { await server.close(); }
})();
const html = renderToStaticMarkup(createElement(Footer));
const links = [...html.matchAll(/<a href="([^"]+)"[^>]*>(.*?)<\/a>/g)].map(([, href, inner]) => ({ href: href!, label: inner!.replace(/<[^>]*>/g, "") }));

/** The file that answers a path on pq402.com. */
const source = (path: string) => [`src/app${path === "/" ? "" : path}/page.tsx`, `src/app${path}/route.ts`, `public${path}`].find((file) => path !== "/" || file.endsWith("page.tsx") ? existsSync(resolve(web, file)) : false);

describe("footer", () => {
  it("has the four columns, in order", () => {
    const columns = [...html.matchAll(/<h2>(.*?)<\/h2><ul>(.*?)<\/ul>/g)].map(([, title, list]) => [title, [...list!.matchAll(/>([^<]+)<\/a>/g)].map(([, label]) => label!.replace("&amp;", "&"))]);
    expect(columns).toEqual([
      ["Developers", ["Documentation", "Wire Inspector", "Agent Discovery", "Well-Known Spec", "npm SDK", "MCP Server", "Rust Crate"]],
      ["Products", ["PQ402 Pay", "Agent Sandbox", "Receipt Verifier", "Solana 3.0 Readiness", "Wallet Check", "Autonomous Agent"]],
      ["Network", ["Live Feed", "Facilitator Status", "Supported Schemes", "GitHub Releases", "Security & Claims"]],
      ["Ecosystem", ["402 Index", "Qavvi Capsules Guard", "Open Source Repo", "Issue Tracker"]],
    ]);
  });
  it.each(links.filter(({ href }) => href.startsWith("/") || href.startsWith("#")).map(({ href }) => href))("%s has a page, a route or a file, and its anchor", (href) => {
    const [path = "", hash] = href.split("#");
    const file = source(path);
    expect(file, href).toBeDefined();
    // The live feed is a component that the status page shows.
    if (hash) expect(read(file!) + (read(file!).includes("<LiveFeed") ? read("src/components/LiveFeed.tsx") : "")).toContain(`id="${hash}"`);
  });
  it("sends people to pages, never to raw API answers", () => {
    expect(links.filter(({ href }) => href.startsWith("/api/"))).toEqual([]);
    const network = Object.fromEntries(links.map(({ href, label }) => [label, href]));
    expect(network).toMatchObject({ "Live Feed": "/status#feed", "Facilitator Status": "/status", "Supported Schemes": "/docs#api" });
    expect(read("src/app/docs/page.tsx")).toContain("'/supported', 'Accepted schemes, networks and signers'");
  });
  it("opens files in a new tab with plain links, and pages in this one", () => {
    const newTab = [...html.matchAll(/<a href="([^"]+)" target="_blank" rel="noopener noreferrer"/g)].map(([, href]) => href);
    expect(newTab).toEqual(["/llms.txt", "/.well-known/pq402.json"]);
    expect(html.match(/target=/g)).toHaveLength(newTab.length);
    expect(read("src/components/Footer.tsx")).not.toMatch(/from ['"]next\/link['"]/);
  });
  it("leaves the site only for our own accounts and packages, and 402 Index", () => {
    expect([...new Set(links.map(({ href }) => href).filter((href) => !/^[/#]/.test(href)))].sort()).toEqual([
      "https://402index.io", "https://crates.io/crates/pq402-wire", "https://github.com/pq402/pq402", "https://github.com/pq402/pq402/issues", "https://github.com/pq402/pq402/releases",
      "https://www.npmjs.com/package/@pq402xyz/mcp", "https://www.npmjs.com/package/@pq402xyz/sdk", "https://x.com/pq402dev", "mailto:dev@pq402.com",
    ]);
  });
  it("ends with the year, the legal pages and a button to the top", () => {
    expect(html).toContain(`© ${new Date().getFullYear()} PQ402`);
    expect(links.slice(-2)).toEqual([{ href: "/privacy", label: "Privacy" }, { href: "/terms", label: "Terms" }]);
    expect(html).toMatch(/<button type="button"[^>]*>Back to top<\/button>/);
  });
  it("introduces PQ402, and shows the released version with a link to the live feed", () => {
    expect(html).toContain("Post-quantum payment rails for Solana.");
    const { version } = JSON.parse(read("../../packages/sdk/package.json")) as { version: string };
    expect(links).toContainEqual({ href: "/status#feed", label: `Live feed, Edgenet · v${version}` });
  });
  it("says what settles where today", () => {
    expect(html).toContain("Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.");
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
    expect(tokens.primitive.color).toMatchObject({ ink: "#0f0f10", inkText: "#a1a1aa", violet: "#594ce9", violetLight: "#8b82ff", indigo: "#3b2fc9", white: "#ffffff" });
    expect(read("src/components/Footer.module.css")).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
  });
});
