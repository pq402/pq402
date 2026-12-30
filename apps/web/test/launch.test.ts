import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createViteServer } from "vitest/node";
import { base58Encode } from "@pq402xyz/sdk";
import { docHref, docPages } from "@/content/docs/nav";
import { groups } from "@/content/site-map";
import { launchMenu, tokenPages } from "@/content/token-pages";

const web = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(web, file), "utf8");
// Next.js compiles the JSX itself, so tsconfig.json leaves it alone. Here Vite has to.
const server = await createViteServer({ configFile: false, logLevel: "error", appType: "custom", server: { middlewareMode: true, ws: false }, optimizeDeps: { noDiscovery: true }, oxc: { jsx: { runtime: "automatic" } }, resolve: { alias: { "@": resolve(web, "src") } } });
afterAll(() => server.close());
const load = async (file: string) => ((await server.ssrLoadModule(file)) as { default: ComponentType<{ children?: ReactNode }> }).default;
const Layout = await load("@/app/layout");
/** The frame of /rob and /rob/tx, which is outside src/app. */
const Frame = (await load("@/pages/_app")) as ComponentType<{ Component: ComponentType; pageProps: object }>;
const paths = Object.values(tokenPages).map((page) => page.path);
const tokenRoutes = Object.fromEntries(await Promise.all(paths.map(async (path) => [path, await load(`@/app${path}/page`)] as const)));

const [address, treasury, reserve] = [5, 6, 7].map((n) => base58Encode(new Uint8Array(32).fill(n))) as [string, string, string];
const pump = `https://pump.fun/coin/${address}`;
const layout = () => renderToStaticMarkup(createElement(Layout));
const page = (path: string) => renderToStaticMarkup(createElement(tokenRoutes[path]!)).replaceAll("<wbr/>", "");
const header = (html: string) => html.slice(html.indexOf("<header"), html.indexOf("</header>"));
const menu = (html: string) => html.slice(html.indexOf('id="site-menu"'), html.indexOf('<div class="page"'));
const about = /\$PQ|pump\.fun|treasury|buyback|contract address|data-token-|data-bar-slot|href="\/(?:token|network|buybacks)/i;
const names = ["NEXT_PUBLIC_PQ402_CA", "NEXT_PUBLIC_PQ402_PUMP_URL", "NEXT_PUBLIC_PQ402_TREASURY", "NEXT_PUBLIC_PQ402_RESERVE", "NEXT_PUBLIC_PQ402_TOKEN_CA", "PQ402_TOKEN_CA", "PQ402_PUMPFUN_URL", "NEXT_PUBLIC_PQ402_TREASURY_ADDRESS", "NEXT_PUBLIC_PQ402_RESERVE_ADDRESS"];
const set = (ca: string) => { vi.stubEnv("NEXT_PUBLIC_PQ402_CA", ca); vi.stubEnv("NEXT_PUBLIC_PQ402_PUMP_URL", pump); vi.stubEnv("NEXT_PUBLIC_PQ402_TREASURY", treasury); vi.stubEnv("NEXT_PUBLIC_PQ402_RESERVE", reserve); };
beforeEach(() => { for (const name of names) vi.stubEnv(name, ""); });
afterEach(() => vi.unstubAllEnvs());

describe("before launch", () => {
  it("the navigation, phone menu and footer say nothing about the token", () => {
    const html = layout();
    expect(html).toContain('id="site-menu"');
    expect(html).toContain("<footer");
    expect(html).not.toMatch(about);
    // Everything but a valid contract address leaves the page exactly as it was.
    set("soon");
    expect(layout()).toBe(html);
  });
  it.each(paths)("%s answers 404", (path) => {
    expect(() => page(path)).toThrow(expect.objectContaining({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" }));
    set("soon");
    expect(() => page(path)).toThrow(expect.objectContaining({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" }));
  });
  it("the scripts that every visitor loads don't name the token's pages", () => {
    // The navigation and the 404 page's suggestion run in the browser and import site-map.ts.
    expect(read("src/content/site-map.ts")).not.toMatch(about);
    const files = readdirSync(resolve(web, "src"), { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f)).map((f) => `src/${f}`);
    const inBrowser = files.filter((f) => /^['"]use client['"]/.test(read(f))).concat("src/lib/nearest-route.ts");
    expect(inBrowser.filter((f) => /content\/token-pages|config\/token|components\/Page['"]/.test(read(f)))).toEqual([]);
    // The layout pulls the pill into the script that every page loads, and its styles can land in a shared file.
    const code = (f: string) => read(f).replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
    for (const f of ["src/components/TokenPill.tsx", "src/components/PumpPill.tsx"]) expect(code(f), f).not.toMatch(/\$PQ|pump\.fun|contract address|["'`]\/token/i);
    for (const f of readdirSync(resolve(web, "src"), { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".css"))) expect(f.replace(/.*\//, "") + code(`src/${f}`), f).not.toMatch(/pump|buyback|treasury/i);
  });
});

describe("at launch", () => {
  beforeEach(() => set(address));
  it("the bar gets the pill on every screen, in place of its button on phones", () => {
    const bar = header(layout());
    expect(bar).toContain('data-bar-slot="true"');
    expect(bar).not.toMatch(/<div class="[^"]*\bdesktop-only[^"]*" data-bar-slot/);
    expect(bar).toContain(`href="${pump}"`);
    expect(bar).toContain(`aria-label="Copy the $PQPAY contract address, ${address}"`);
    expect(bar.indexOf("data-bar-slot")).toBeLessThan(bar.indexOf('href="/agent"'));
    expect(read("src/components/site/SiteNav.module.css")).toContain("@media (max-width: 479px) { .actions:has([data-bar-slot]) .cta { display: none; } }");
    expect(menu(layout())).toContain('href="/agent"');
  });
  it("/rob has the bar, menu and footer of a site without the token, down to the last letter", () => {
    const framed = () => renderToStaticMarkup(createElement(Frame, { Component: () => null, pageProps: {} }));
    const html = framed(), withToken = layout();
    expect(header(html)).toContain('href="/agent"');
    expect(html).not.toMatch(about);
    for (const own of [address, treasury, reserve]) expect(html).not.toContain(own);
    for (const name of names) vi.stubEnv(name, "");
    expect(framed()).toBe(html);
    // This frame is there only with the game, and then the whole site's footer links to it.
    vi.stubEnv("ROB_AGENT_CONFIG", JSON.stringify({ cluster: "devnet", server: "https://game.example", rpcUrl: "https://node.example", network: "n", program: "p", vault: "v", shop: "s", agentPublicKey: "k", leaked: { agent: "a", maker: "m", funder: "f", deployer: "d" } }));
    const plain = layout();
    expect(plain).toContain('href="/rob"');
    expect(plain).not.toBe(withToken);
    expect(html).toBe(plain.slice(plain.indexOf('<a href="#content"'), plain.indexOf("</body>")));
  });
  it("nothing that /rob loads knows the token", () => {
    // All of src/pages runs in the browser. src/app writes its 404 page, with the token's bar and footer, into the source of each of its pages, so /rob can't be there.
    expect(existsSync(resolve(web, "src/app/rob/page.tsx"))).toBe(false);
    const seen = new Set<string>(), queue = readdirSync(resolve(web, "src/pages"), { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".tsx")).map((f) => resolve(web, "src/pages", f));
    expect(queue).toHaveLength(5);
    for (let file = queue.pop(); file; file = queue.pop()) {
      if (seen.has(file)) continue;
      seen.add(file);
      for (const [, name] of readFileSync(file, "utf8").matchAll(/(?:from|import|import\()\s*['"]((?:@|\.\.?)\/[^'"]+)['"]/g)) {
        const base = name!.startsWith("@/") ? resolve(web, "src", name!.slice(2)) : resolve(file, "..", name!);
        const found = [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`].find((f) => /\.(?:tsx?|css|json)$/.test(f) && existsSync(f));
        expect(found, `${name} in ${file}`).toBeDefined();
        if (/\.tsx?$/.test(found!)) queue.push(found!);
      }
    }
    expect(seen.size).toBeGreaterThan(40);
    const code = (f: string) => readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
    for (const f of seen) { expect(f).not.toMatch(/token-pages|config\/token|TokenPill|PumpPill/); expect(code(f), f).not.toMatch(about); }
  });
  it("the phone menu lists the token's pages first under Network, and leaves the other groups alone", () => {
    const added = launchMenu().find((g) => g.title === "Network")!.links.slice(0, 5).map((l) => l.href);
    expect(added).toEqual(["/token", "/network", "/network#treasury", "/network#fees", "/buybacks"]);
    expect(launchMenu().map((g) => g.links.length)).toEqual(groups.map((g) => g.links.length + (g.title === "Network" ? 5 : 0)));
    for (const href of added) expect(menu(layout())).toContain(`href="${href}"`);
  });
  it("/token shows the address, its links and both wallets", () => {
    const html = page("/token");
    expect(html.match(/data-token-address[^>]*>(.*?)<\/code>/)![1]!.replace(/<[^>]*>/g, "")).toBe(address);
    for (const href of [pump, `https://dexscreener.com/solana/${address}`, `https://solscan.io/token/${address}`]) expect(html).toContain(`href="${href}"`);
    for (const wallet of [treasury, reserve]) expect(html).toContain(`>${wallet}</code>`);
  });
  it("/network and /buybacks show the published wallets", () => {
    for (const value of [address, treasury, reserve]) expect(page("/network")).toContain(`>${value}</code>`);
    expect(page("/buybacks")).toContain(reserve);
  });
  it("/network says who else takes a share of the fees, only for a coin made with Qavvi's Launchpad", () => {
    const note = "sets aside the other 10% to buy and burn $QAVVI";
    expect(page("/network")).not.toContain(note);
    vi.stubEnv("NEXT_PUBLIC_PQ402_CA", "4tZui6txSCDutxUVAgYMXcexnqXvd9LePhNKNvgQavvi");
    expect(page("/network")).toContain(note);
  });
  it.each(paths)("%s has one h1, in the shared band, and working links", (path) => {
    const html = page(path);
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(read(`src/app${path}/page.tsx`)).toContain(`<PageIntro page="${path.slice(1)}"`);
    const docs = docPages.map((p) => docHref(p.slug));
    const target = (to: string) => (paths.some((p) => p === to) ? page(to) : null);
    for (const [, href] of (html + layout()).matchAll(/href="([/#][^"]*)"/g)) {
      const [to = "", hash] = href!.split("#"), file = `src/app${to === "/" ? "" : to}/page.tsx`;
      if (to && !/\.(txt|json)$/.test(to)) expect(docs.includes(to) || existsSync(resolve(web, file)), href).toBe(true);
      if (hash && target(to)) expect(target(to), href).toContain(`id="${hash}"`);
    }
  });
});
