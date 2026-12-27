import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createViteServer } from "vitest/node";
import { githubStars } from "@/lib/github-stars";

const web = resolve(import.meta.dirname, "..");
// Next.js compiles the JSX itself, so tsconfig.json leaves it alone. Here Vite has to.
const server = await createViteServer({ configFile: false, logLevel: "error", appType: "custom", server: { middlewareMode: true, ws: false }, optimizeDeps: { noDiscovery: true }, oxc: { jsx: { runtime: "automatic" } }, resolve: { alias: { "@": resolve(web, "src") } } });
const { StarPill, StarCard } = await (async () => {
  try { return (await server.ssrLoadModule("@/components/GitHubStar")) as { StarPill: ComponentType<{ stars: number | null }>; StarCard: ComponentType<{ children: string }> }; } finally { await server.close(); }
})();
const text = (html: string) => html.replace(/<[^>]+>/g, "");

afterEach(() => vi.unstubAllGlobals());
const answer = (make: () => Response | Promise<Response>) => {
  const fetch = vi.fn<(url: string, init: RequestInit & { next: { revalidate: number } }) => Promise<Response>>(async () => make());
  vi.stubGlobal("fetch", fetch);
  return fetch;
};

describe("githubStars", () => {
  it("returns GitHub's count from 5 up, cached for 15 minutes, with a timeout and no credentials", async () => {
    const fetch = answer(() => Response.json({ stargazers_count: 5 }));
    expect(await githubStars()).toBe(5);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("https://api.github.com/repos/pq402/pq402");
    expect(init.next.revalidate).toBe(900);
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.stringify(init.headers)).not.toMatch(/authorization/i);
  });
  it.each([0, 1, 4, -1, 5.5, "12", null, undefined])("leaves out %s", async (stargazers_count) => {
    answer(() => Response.json({ stargazers_count }));
    expect(await githubStars()).toBeNull();
  });
  it.each([
    ["a rate limit", () => Response.json({ message: "rate limited", stargazers_count: 9 }, { status: 403 })],
    ["a server error", () => new Response("", { status: 502 })],
    ["a body that isn't JSON", () => new Response("<html>")],
    ["null", () => Response.json(null)],
    ["a timeout", () => Promise.reject(new DOMException("late", "TimeoutError"))],
  ])("returns null after %s", async (_, make) => {
    answer(make);
    expect(await githubStars()).toBeNull();
  });
});

describe("star links", () => {
  it("the pill shows a number only when there is one", () => {
    expect(text(renderToStaticMarkup(createElement(StarPill, { stars: null })))).toBe("GitHub");
    expect(text(renderToStaticMarkup(createElement(StarPill, { stars: 1234 })))).toBe("Star1.2K");
  });
  it("both open the repository in a new tab", () => {
    for (const html of [renderToStaticMarkup(createElement(StarPill, { stars: 7 })), renderToStaticMarkup(createElement(StarCard, null, "Open source."))]) {
      expect(html).toContain('href="https://github.com/pq402/pq402" target="_blank" rel="noopener noreferrer"');
    }
  });
  it("the docs and readiness pages have the card", () => {
    for (const page of ["docs", "readiness"]) expect(readFileSync(resolve(web, `src/app/${page}/page.tsx`), "utf8")).toContain("<StarCard>");
  });
});
