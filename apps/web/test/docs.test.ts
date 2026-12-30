import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import Page from "@/app/docs/[...slug]/page";
import { rank } from "@/components/docs/client";
import { highlight } from "@/components/docs/highlight";
import { docHref, docPages, oldDocAnchors } from "@/content/docs/nav";
import { docContent } from "@/content/docs/pages";
import { headings, markdown, searchEntries } from "@/lib/docs";

const web = resolve(import.meta.dirname, "..");
const text = Object.fromEntries(docPages.map((p) => [p.slug, markdown(docContent[p.slug])]));
const ids = Object.fromEntries(docPages.map((p) => [p.slug, headings(docContent[p.slug]).map((h) => h.id)]));
const prose = (md: string) => md.replace(/```[\s\S]*?```/g, "");

describe("the documentation", () => {
  it("has content for every page in the list, and no other", () => {
    expect(Object.keys(docContent).sort()).toEqual(docPages.map((p) => p.slug).sort());
    for (const p of docPages) { expect(text[p.slug]!.length, p.slug).toBeGreaterThan(400); expect(text[p.slug], p.slug).not.toContain("TODO"); }
    for (const key of ["slug", "title", "description"] as const) expect(new Set(docPages.map((p) => (key === "title" ? p.group + p.title : p[key]))).size).toBe(docPages.length);
  });
  it.each(docPages.map((p) => p.slug))("%s has one id for each heading", (slug) => {
    expect(new Set(ids[slug]).size).toBe(ids[slug]!.length);
    for (const id of ids[slug]!) expect(id).toMatch(/^[a-z0-9][a-z0-9-]*$/i);
  });
  it.each(["sdk", "api/pay"])("%s lists its headings in a closed panel above the text", async (slug) => {
    const html = renderToStaticMarkup(await Page({ params: Promise.resolve({ slug: slug.split("/") }) }));
    const panel = /<\/header>(<details[^>]*>)<summary>On this page<\/summary>([\s\S]*?)<\/details>/.exec(html)!;
    expect(panel[1]).not.toMatch(/\sopen\b/);
    expect([...panel[2]!.matchAll(/href="#([^"]+)"/g)].map((m) => m[1])).toEqual(ids[slug]);
  });
  it.each(docPages.map((p) => p.slug))("%s links only to pages and headings that exist", (slug) => {
    for (const [, href] of text[slug]!.matchAll(/\]\((https:\/\/pq402\.com[^)\s]*)\)/g)) {
      const { pathname, hash } = new URL(href!);
      const doc = pathname.match(/^\/docs\/(.+?)(\.md)?$/)?.[1];
      if (doc) { expect(ids, `${slug}: ${href}`).toHaveProperty([doc]); if (hash) expect(ids[doc], `${slug}: ${href}`).toContain(hash.slice(1)); continue; }
      if (/^\/(api|receipt|\.well-known)\//.test(pathname) || pathname === "/") continue;
      expect(existsSync(resolve(web, `src/app${pathname}/page.tsx`)) || existsSync(resolve(web, `src/app${pathname}/route.ts`)) || existsSync(resolve(web, `public${pathname}`)), `${slug}: ${href}`).toBe(true);
    }
    for (const [, path] of text[slug]!.matchAll(/github\.com\/pq402\/pq402\/(?:blob|tree)\/main\/([^)\s#]+)/g)) expect(existsSync(resolve(web, "../..", path!)), `${slug}: ${path}`).toBe(true);
  });
  it("sends every section of the old page to one that exists", () => {
    for (const [from, to] of Object.entries(oldDocAnchors)) { if (!to) continue; const [slug, hash] = to.split("#"); expect(ids, from).toHaveProperty([slug!]); if (hash) expect(ids[slug!], from).toContain(hash); }
    // Published packages, the API and the agent guide name these.
    const root = resolve(web, "../.."), files = ["README.md", "llms.txt", "packages/sdk/README.md", "packages/mcp/README.md", "apps/web/src/lib/discovery.ts"];
    for (const file of files) for (const [, hash] of readFileSync(resolve(root, file), "utf8").matchAll(/\/docs(#[a-z0-9-]+)/g)) expect(oldDocAnchors, `${file} ${hash}`).toHaveProperty([hash!]);
  });
  it("keeps the writing rules, and nothing that is hidden until launch", () => {
    for (const p of docPages) {
      expect(`${p.title} ${p.description} ${text[p.slug]}`, p.slug).not.toMatch(/—|\bCA\b|buyback|treasury|pump\.fun|\$PQ(?!402_)/i);
      expect(prose(text[p.slug]!), p.slug).not.toMatch(/\b(seamless|robust|unlock (?:the|your|new)|empower|leverag|cutting-edge|effortless|supercharge|game-chang|revolutioni|partnered)/i);
    }
  });
  it("tells a newcomer how to get an address, start each server and read a refusal", () => {
    const at = (slug: string, part: string) => { const i = text[slug]!.indexOf(part); expect(i, `${slug}: ${part}`).toBeGreaterThan(-1); return i; };
    expect(at("paywalls", "npx @pq402xyz/sdk keygen")).toBeLessThan(at("paywalls", "YOUR_SOLANA_ADDRESS"));
    at("paywalls", "npm install @pq402xyz/sdk express");
    const servers = [...text.paywalls!.matchAll(/```\w*\n([\s\S]*?)```/g)].map((m) => m[1]!).filter((code) => /new Hono|express\(\)|withPq402Paywall\(/.test(code));
    expect(servers.length).toBeGreaterThan(5);
    for (const code of servers) expect(code).toMatch(/serve\(\{ fetch: [\w.]+, port: 3000 \}\)|\.listen\((?:3000|\{ port: 3000 \})\)/);
    expect(at("local", 'network: "local-sim"')).toBeLessThan(at("local", 'networks: ["local-sim"]'));
    const root = resolve(web, "../.."), readme = (file: string) => readFileSync(resolve(root, file), "utf8");
    for (const [name, page] of Object.entries({ agents: text.agents!, local: text.local!, paywalls: text.paywalls!, "README.md": readme("README.md"), "packages/sdk/README.md": readme("packages/sdk/README.md") })) {
      expect(page, name).toMatch(/pq402-key\.json`[^\n]*(?:Don['’]t commit|out of version control)/);
    }
    for (const part of ["pq402-key.json", "export AGENT_SEED=", "/demo/faucet"]) at("agents", part);
    expect(text.errors).toMatch(/settlement_failed[^\n]*refused[^\n]*too little test SOL[^\n]*890,880 lamports/);
    expect(text.paywalls).toMatch(/Small prices on a new address[^\n]*settlement_failed/);
  });
  it("colors code without changing it", () => {
    for (const file of readdirSync(resolve(web, "src/content/docs/samples"))) { const code = readFileSync(resolve(web, "src/content/docs/samples", file), "utf8"); expect(highlight(code, "tsx").map((l) => l.map((t) => t.content).join("")).join("\n")).toBe(code); }
  });
  it("finds pages by title, function and error code", () => {
    const entries = docPages.flatMap((p) => searchEntries(p, docContent[p.slug]));
    const first = (q: string) => rank(entries, q)[0]?.href ?? "";
    expect(first("quickstart")).toBe(docHref("quickstart"));
    expect(first("webhooks")).toContain("webhooks");
    for (const q of ["transaction_replayed", "createPq402Tool", "requireReceipt", "faucet", "ML-KEM"]) expect(rank(entries, q).length, q).toBeGreaterThan(0);
    expect(rank(entries, "zzzz nothing")).toEqual([]);
  });
});
