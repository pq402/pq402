import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Metadata } from "next";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import manifest from "@/app/manifest";
import sitemap from "@/app/sitemap";
import { docPages } from "@/content/docs/nav";
import { site } from "@/config/site";
import { CRATE, EMAIL, GITHUB, NPM, X } from "@/content/site-map";
import { allPages as pages, isTokenPage, tokenPages, type AnyPageKey as PageKey } from "@/content/token-pages";
import { cards as siteCards, pageMetadata, privatePageMetadata, reportMetadata, tokenCards, rootMetadata as home } from "@/lib/metadata";

const web = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(web, file));
const pngSize = (file: string) => { const b = read(file); expect(b.toString("latin1", 1, 4), file).toBe("PNG"); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };
const setAddress = (value: string) => vi.stubEnv("NEXT_PUBLIC_PQ402_CA", value);
beforeEach(() => setAddress("So11111111111111111111111111111111111111112"));
afterEach(() => vi.unstubAllEnvs());
const cards = { ...siteCards, ...tokenCards };
const keys = Object.keys(pages) as PageKey[];

/** X keeps an image for as long as its URL is the same, so a changed card needs a new hash. `pnpm og` writes it. */
it("every card is the right size, under 1 MB, and its URL matches its content", () => {
  for (const [name, card] of Object.entries(cards)) {
    const file = `public/og/${name}.png`;
    expect(pngSize(file), name).toEqual([2400, 1260]);
    expect(read(file).length, name).toBeLessThan(1_000_000);
    expect(card.url).toBe(`/og/${name}.png?v=${createHash("sha256").update(read(file)).digest("hex").slice(0, 8)}`);
    expect(card.alt.length, name).toBeLessThanOrEqual(420); // X's limit.
  }
});

it("the home page serves the home card", () => {
  for (const name of ["opengraph-image", "twitter-image"]) {
    expect(read(`src/app/${name}.png`).equals(read("public/og/home.png")), name).toBe(true);
    // Next copies the file into the tag as it is, so a line break at the end would split the tag over two lines.
    expect(read(`src/app/${name}.alt.txt`).toString()).toBe(cards.home.alt);
  }
  expect(read("public/og/home.png").length).toBeLessThan(300_000);
  // An image named in the root layout would sit beside the file and send two sets of tags.
  expect(home.openGraph).not.toHaveProperty("images");
  expect(home.twitter).not.toHaveProperty("images");
});

it("every page has its own title, description, canonical and card", () => {
  const known = new Set<string>(Object.values(cards).map((c) => c.url));
  for (const key of keys) {
    const meta = pageMetadata(key), path = pages[key].path;
    expect(existsSync(resolve(web, `src/app${path}/page.tsx`)), path).toBe(true);
    expect(meta.alternates?.canonical).toBe(path);
    expect(meta.openGraph).toMatchObject({ url: path, siteName: site.name, title: meta.title, description: meta.description, images: [{ width: 2400, height: 1260, type: "image/png" }] });
    expect(meta.twitter).toMatchObject({ card: "summary_large_image", site: "@usepqpay", title: meta.title });
    const [image] = meta.openGraph!.images as { url: string; alt: string }[];
    expect(known.has(image!.url), path).toBe(true);
    expect(image!.alt).toBeTruthy();
    expect(meta.twitter!.images).toEqual(meta.openGraph!.images);
  }
  for (const pick of ["title", "description"] as const) expect(new Set(keys.map((k) => pages[k][pick])).size).toBe(keys.length);
});

it("the sitemap lists every page once, and no wallet reports", () => {
  const routes = readdirSync(resolve(web, "src/app"), { recursive: true, encoding: "utf8" })
    .filter((f) => /(^|[\\/])page\.tsx$/.test(f) && !f.includes("[")).map((f) => f.replace(/\\/g, "/").replace(/\/?page\.tsx$/, "")).map((r) => (r ? `${site.url}/${r}` : site.url)).concat(docPages.map((p) => `${site.url}/docs/${p.slug}`));
  expect(sitemap().map((entry) => entry.url).sort()).toEqual(routes.sort());
});

it("without a token address, its pages leave the sitemap and give no tags away", () => {
  setAddress("");
  const urls = sitemap().map((entry) => entry.url);
  expect(urls.length).toBe(1 + keys.length - Object.keys(tokenPages).length + docPages.length);
  for (const key of keys.filter(isTokenPage)) {
    expect(urls).not.toContain(`${site.url}${pages[key].path}`);
    expect(pageMetadata(key)).toEqual({ title: "Page not found | PQ402", alternates: { canonical: null } });
    expect(read(`src/app${pages[key].path}/page.tsx`).toString()).toContain("if (!tokenShown()) notFound();");
  }
});

it("the manifest icons exist at the sizes they state", () => {
  for (const icon of manifest().icons!) expect(pngSize(`public${icon.src}`).join("x")).toBe(icon.sizes);
  expect(pngSize("src/app/apple-icon.png")).toEqual([180, 180]);
});

it("search engines get the organization, its logo and its official profiles", () => {
  // Vitest can't load the layout's JSX here, so this reads the block and evaluates it with the real constants.
  const source = read("src/app/layout.tsx").toString();
  const literal = /const structuredData = (\{[\s\S]*?\n\});/.exec(source)![1]!;
  const scope = { site, CRATE, EMAIL, GITHUB, NPM, X };
  const [organization, website] = new Function(...Object.keys(scope), `return ${literal}`)(...Object.values(scope))["@graph"];
  expect(organization).toMatchObject({ "@type": "Organization", name: "PQ402", url: "https://pq402.com", email: "dev@pq402.com" });
  expect(organization.sameAs).toEqual(["https://x.com/usepqpay", "https://github.com/pq402/pq402", "https://www.npmjs.com/package/@pq402xyz/sdk", "https://crates.io/crates/pq402-wire"]);
  expect(pngSize(`public${new URL(organization.logo.url).pathname}`)).toEqual([organization.logo.width, organization.logo.height]);
  expect(website).toMatchObject({ "@type": "WebSite", name: "PQ402", url: "https://pq402.com", publisher: { "@id": organization["@id"] } });
});

it("gives apps that play video the moving version of each page's card, and none to reports, checkouts and receipts", () => {
  type Video = { url: string; type: string };
  const videoOf = (meta: Metadata) => (meta.openGraph as { videos: Video[] }).videos;
  const nameOf = (url: string) => /^(?:https:\/\/pq402\.com)?\/og\/(\w+)\.(?:png|mp4)\?v=/.exec(url)![1];
  expect(nameOf(videoOf(home)[0]!.url)).toBe("home");
  const seen = new Set<string>();
  for (const key of keys) {
    const meta = pageMetadata(key), [image] = meta.openGraph!.images as { url: string }[];
    // The token pages show their still card.
    if (isTokenPage(key)) { expect(meta.openGraph, key).not.toHaveProperty("videos"); continue; }
    const videos = videoOf(meta);
    expect(videos, key).toMatchObject([{ width: 1200, height: 630, type: "video/mp4" }]);
    // Next leaves a video's address as it is, so it has to be a full one.
    expect(videos[0]!.url, key).toMatch(/^https:\/\/pq402\.com\/og\//);
    expect(nameOf(videos[0]!.url), key).toBe(nameOf(image!.url));
    seen.add(videos[0]!.url);
  }
  expect([...seen].map(nameOf).sort()).toEqual(Object.keys(siteCards).sort());
  for (const url of seen) {
    const [path, hash] = url.replace(site.url, "").split("?v=") as [string, string], file = read(`public${path}`);
    expect(createHash("sha256").update(file).digest("hex").slice(0, 8), path).toBe(hash);
    // Messages limits everything a preview loads to about 10 MB.
    expect(file.length, path).toBeLessThan(1_500_000);
  }
  for (const meta of [reportMetadata("11111111111111111111111111111111"), privatePageMetadata("Checkout", "A checkout.")]) expect(meta.openGraph).not.toHaveProperty("videos");
});
