import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createViteServer } from "vitest/node";
import { baseline } from "@/content/readiness";
import { badgeMarkdown, countOf, DEFAULT_SORT, groupFindings, nextSort, readRepo, safeLink, scanProblem, sortReports } from "@/lib/readiness-client";
import type { ReadinessReport } from "@/lib/readiness-types";

const { reports } = baseline;

// Next.js compiles the JSX itself, so tsconfig.json leaves it alone. Here Vite has to.
const server = await createViteServer({ configFile: false, logLevel: "error", appType: "custom", server: { middlewareMode: true, ws: false }, optimizeDeps: { noDiscovery: true }, oxc: { jsx: { runtime: "automatic" } }, resolve: { alias: { "@": resolve(import.meta.dirname, "../src") } } });
type Loaded = Record<string, ComponentType<Record<string, unknown>>>;
const { default: Page, ReportDetails, IndexTable } = await (async () => {
  try {
    const load = async (path: string) => (await server.ssrLoadModule(path)) as Loaded;
    return { ...(await load("@/components/tools/ReadinessReport")), ...(await load("@/components/tools/ReadinessTool")), ...(await load("@/app/readiness/page")) } as Record<"default" | "ReportDetails" | "IndexTable", ComponentType<Record<string, unknown>>>;
  } finally { await server.close(); }
})();
const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&");
const details = (report: ReadinessReport) => renderToStaticMarkup(createElement(ReportDetails, { report }));

/** A made-up report, for what the real ones may not show. */
const made = (over: Partial<ReadinessReport> = {}): ReadinessReport => ({
  repo: "owner/name", commitSha: "a".repeat(40), scannedAt: "2026-12-26T20:01:02.000Z", engine: "0.9.0", score: 90,
  summary: { complete: true, filesScanned: 2, high: 0, medium: 1, low: 0, info: 0, now: 1, activation: 0, inTests: 0, suppressed: 0, notShown: 0 },
  findings: [{ rule: "legacy-size-limit", severity: "medium", file: "src/a.ts", line: 3, found: "1232", url: `https://github.com/owner/name/blob/${"a".repeat(40)}/src/a.ts#L3` }],
  rules: { "legacy-size-limit": { title: "Capped", severity: "medium", when: "now", why: "Why.", fix: "Fix.", link: "https://github.com/x/y" } },
  ...over,
});

describe("the page", () => {
  const html = renderToStaticMarkup(createElement(Page));
  it("lists every repository of the baseline with its score and commit, best first", () => {
    const names = [...html.matchAll(/<th scope="row">.*?<span>([^<]+)<\/span>/g)].map((m) => m[1]);
    expect(names).toEqual(sortReports(reports, DEFAULT_SORT).map((r) => r.repo));
    for (const report of reports) {
      expect(html).toContain(report.commitSha.slice(0, 7));
      if (report.score !== null) expect(html).toContain(`<b>${report.score}</b>`);
    }
    expect(html).toContain('aria-sort="descending"');
    expect(html.match(/aria-expanded="false"/g)).toHaveLength(reports.length);
  });
  it("says what a score is, and what it isn't", () => {
    const words = text(html);
    for (const claim of ["static heuristic checks, not a security audit", "0x82", "SIMD-0759", "1,232 bytes", "@x402/svm", "64 bytes", "100 means that the rules found nothing. It doesn’t prove that a project is ready", "It doesn’t measure a project’s quality or security",
      "Solana Mainnet doesn’t run TransactionV2", "aren’t affiliated with PQ402", "one commit at one time", "don’t count"]) expect(words, claim).toContain(claim);
    expect(words).not.toMatch(/\u2014|vulnerab|partner|endors|certified/i);
  });
  it("gives the points of docs/READINESS-SCAN.md", () => {
    const doc = readFileSync(resolve(import.meta.dirname, "../../../docs/READINESS-SCAN.md"), "utf8");
    for (const name of ["High", "Medium", "Low", "Info"]) {
      const [, ...points] = new RegExp(`\\| ${name} \\| (\\d+) \\| (\\d+) \\| (\\d+) \\|`).exec(doc)!;
      expect(html).toContain(`<td>${name}</td>${points.map((n) => `<td data-num="true">${n}</td>`).join("")}`);
    }
  });
});

describe("a report", () => {
  it("links each finding of the baseline to its line at the scanned commit", () => {
    for (const report of reports) {
      const html = details(report);
      expect(html).toContain(`https://github.com/${report.repo}/tree/${report.commitSha}`);
      expect(html).toContain(`/api/v1/readiness/badge?repo=${report.repo}`);
      expect(text(html)).toContain(badgeMarkdown(report.repo));
      expect(text(html)).toContain("npx @pq402xyz/sdk scan path/to/repository");
      for (const { url, line, rule } of report.findings) {
        expect(url.startsWith(`https://github.com/${report.repo}/blob/${report.commitSha}/`) && url.endsWith(`#L${line}`), url).toBe(true);
        expect(report.rules[rule], rule).toBeDefined();
      }
      for (const { rule, findings } of groupFindings(report)) {
        expect(text(html)).toContain(rule.fix);
        expect(html).toContain(findings[0]!.url.replace(/&/g, "&amp;").replace(/'/g, "&#x27;"));
      }
    }
  });
  it("shows an open row, and only that one", () => {
    const { repo } = reports[0]!;
    const html = renderToStaticMarkup(createElement(IndexTable, { reports, open: repo, setOpen: () => undefined }));
    expect(html.match(/aria-expanded="true"/g)).toHaveLength(1);
    expect(html.match(/What to do:|These rules found nothing|no Solana code to score/g)).not.toBeNull();
  });
  it("treats what a repository says as text, and never links elsewhere", () => {
    const [finding] = made().findings;
    const html = details(made({ findings: [{ ...finding!, file: "<img src=x onerror=alert(1)>.ts", url: "javascript:alert(1)" }, { ...finding!, url: "https://github.com.evil.test/x" }, { ...finding!, rule: "constructor" }] }));
    expect(html).not.toMatch(/<img src=x|href="(?!https:\/\/github\.com\/)/);
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;.ts:3");
    expect(safeLink("https://github.com/a/b")).toBe("https://github.com/a/b");
  });
  it("says so when there is no score, nothing found, or something left out", () => {
    const empty = { ...made().summary, medium: 0, now: 0 };
    expect(text(details(made({ score: null, findings: [], summary: empty })))).toContain("no Solana code to score");
    expect(text(details(made({ score: 100, findings: [], summary: empty })))).toContain("doesn’t prove that the project is ready");
    const partial = text(details(made({ summary: { ...made().summary, complete: false, notShown: 1200, inTests: 1 } })));
    for (const words of ["findings may be missing", "1,200 more findings not shown", "1 finding, not counted"]) expect(partial).toContain(words);
    expect(renderToStaticMarkup(createElement(IndexTable, { reports: [made({ score: null })], open: null, setOpen: () => undefined }))).toContain("No Solana code found");
  });
});

describe("sorting", () => {
  const list = [made({ repo: "b/b", score: 70 }), made({ repo: "a/a", score: null }), made({ repo: "C/c", score: 90, summary: { ...made().summary, medium: 5, info: 99 } })];
  const names = (key: "score" | "findings" | "repo", descending: boolean) => sortReports(list, { key, descending }).map((r) => r.repo);
  it("orders by score, findings and name, with no score last", () => {
    expect(names("score", true)).toEqual(["C/c", "b/b", "a/a"]);
    expect(names("score", false)).toEqual(["b/b", "C/c", "a/a"]);
    expect(names("findings", true)).toEqual(["C/c", "a/a", "b/b"]);
    expect(names("repo", false)).toEqual(["a/a", "b/b", "C/c"]);
    expect(countOf(list[2]!)).toBe(5);
  });
  it("a second press turns the order around", () => {
    expect(nextSort(DEFAULT_SORT, "score")).toEqual({ key: "score", descending: false });
    expect(nextSort(DEFAULT_SORT, "repo")).toEqual({ key: "repo", descending: false });
    expect(nextSort(DEFAULT_SORT, "findings")).toEqual({ key: "findings", descending: true });
  });
});

describe("the form", () => {
  it("reads a slug or a GitHub link, and nothing else", () => {
    for (const input of ["anza-xyz/kit", " https://github.com/anza-xyz/kit ", "https://github.com/anza-xyz/kit.git", "github.com", "http://www.github.com/anza-xyz/kit/"]) {
      expect(readRepo(input), input).toBe(input === "github.com" ? null : "anza-xyz/kit");
    }
    for (const input of ["", "a", "a/..", "https://evil.test/a/b", "https://github.com.evil.test/a/b", "https://github.com/a/b/tree/main", "a/b?x", "https://user@github.com/a/b", "-a/b"]) expect(readRepo(input), input).toBeNull();
  });
  it("has clear words for every error, and the command where it helps", () => {
    for (const error of ["invalid_json", "invalid_repo", "body_too_large", "repo_not_found", "repo_too_large", "nothing_to_scan", "rate_limited", "scanner_busy", "github_unavailable", "something_new"]) {
      const problem = scanProblem({ error });
      expect(problem.message.length, error).toBeGreaterThan(20);
      expect(problem.message).not.toContain(error);
    }
    expect(scanProblem({ error: "repo_too_large" }).showCommand).toBe(true);
    expect(scanProblem({ error: "rate_limited", retryAfterSeconds: 30 }).message).toContain("in 30 seconds");
    expect(scanProblem({ error: "rate_limited", retryAfterSeconds: 600 }).message).toContain("in 10 minutes");
  });
});
