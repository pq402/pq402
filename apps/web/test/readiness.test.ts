import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as badge } from "@/app/api/v1/readiness/badge/route";
import { POST as scan } from "@/app/api/v1/readiness/scan/route";
import { baseline } from "@/content/readiness";
import { resetRateLimiters } from "@/lib/rate-limit";
import { NEW_SCANS, resetReadiness } from "@/lib/readiness";
import { badgeText, readinessBadge } from "@/lib/readiness-badge";
import { CAPS, headCommit, parseRepo, readArchive, readTar } from "@/lib/readiness-github";
import { runEngine, SCAN_LIMITS } from "@/lib/readiness-worker";
import { lineUrl, MAX_FINDINGS } from "@/lib/readiness-report";

const SHA = "a".repeat(40), OTHER = "b".repeat(40);
const CODE = 'import { Connection } from "@solana/web3.js";\nexport const MAX_TX_SIZE = 1232;\n';

const pax = (values: Record<string, string>) => Buffer.concat(Object.entries(values).map(([key, value]) => {
  const rest = Buffer.byteLength(` ${key}=${value}\n`);
  let length = rest + String(rest).length;
  if (String(length).length !== String(rest).length) length = rest + String(length).length;
  return Buffer.from(`${length} ${key}=${value}\n`);
}));
function entry(path: string, content: Buffer | string, type = "0", size?: string): Buffer {
  const data = Buffer.from(content);
  const head = Buffer.alloc(512);
  head.write(path, 0, 100);
  head.write(size ?? data.length.toString(8).padStart(11, "0"), 124);
  head.write(type, 156);
  head.write("ustar\0", 257);
  return Buffer.concat([head, data, Buffer.alloc((512 - (data.length % 512)) % 512)]);
}
const tar = (files: Record<string, string>, commit = SHA, more: Buffer[] = []) => Buffer.concat([
  entry("pax_global_header", pax({ comment: commit }), "g"), entry("shop-main/", "", "5"),
  ...Object.entries(files).flatMap(([path, text]) => (path.length > 80 ? [entry("x", pax({ path: `shop-main/${path}` }), "x"), entry("cut", text)] : [entry(`shop-main/${path}`, text)])),
  ...more, Buffer.alloc(1024),
]);
const refs = (sha = SHA, ref = "HEAD") => `001e# service=git-upload-pack\n0000015b${sha} ${ref}\0multi_ack symref=HEAD:refs/heads/main\n003d${sha} refs/heads/main\n0000`;

let asked: string[], commands: string[][], store: Map<string, string>, counts: Map<string, number>;
let head: () => Response, archive: () => Response, storeDown: boolean;
beforeEach(() => {
  asked = []; commands = []; store = new Map(); counts = new Map(); storeDown = false;
  resetRateLimiters(); resetReadiness();
  head = () => new Response(refs());
  archive = () => new Response(gzipSync(tar({ "package.json": '{"dependencies":{"@solana/web3.js":"1"}}', "src/a.ts": CODE, "test/a.ts": CODE })));
  vi.stubEnv("KV_REST_API_URL", ""); vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
  vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
    if (new URL(input).host === "store.example") {
      if (storeDown) throw new Error("down");
      const command = JSON.parse(String(init.body)) as string[];
      commands.push(command);
      const [name, key, value] = command;
      if (name === "GET") return Response.json({ result: store.get(key!) ?? null });
      if (name === "SET") { store.set(key!, value!); return Response.json({ result: "OK" }); }
      if (name === "EVAL") { const at = command[3]!; counts.set(at, (counts.get(at) ?? 0) + 1); return Response.json({ result: [counts.get(at), 321] }); }
      throw new Error(`Unexpected ${name}`);
    }
    asked.push(input);
    expect(init.redirect).toBe("manual");
    expect(JSON.stringify(init.headers)).not.toMatch(/authorization|cookie/i);
    return input.includes("/info/refs") ? head() : archive();
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });
const withStore = () => { vi.stubEnv("KV_REST_API_URL", "https://store.example"); vi.stubEnv("KV_REST_API_TOKEN", "secret-token"); };
const post = async (body: unknown, ip = "203.0.113.7") => {
  const response = await scan(new Request("https://pq402.com/api/v1/readiness/scan", { method: "POST", headers: { "x-forwarded-for": ip }, body: typeof body === "string" ? body : JSON.stringify(body) }));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: response.status, headers: response.headers, body: (await response.json()) as any };
};
const image = (query: string) => badge(new Request(`https://pq402.com/api/v1/readiness/badge${query}`));

describe("repository names", () => {
  it.each([
    ["anza-xyz/kit", "anza-xyz/kit"], [" anza-xyz/kit ", "anza-xyz/kit"], ["https://github.com/anza-xyz/kit", "anza-xyz/kit"], ["https://github.com/anza-xyz/kit/", "anza-xyz/kit"],
    ["https://github.com/solana-foundation/solana-web3.js.git", "solana-foundation/solana-web3.js"], ["a/.github", "a/.github"],
  ])("takes %s", (input, repo) => expect(parseRepo(input)).toBe(repo));

  it.each([
    "", "kit", "a/b/c", "/a/b", "a/..", "a/.", "a/...git", "../a", "-a/b", "a_b/c", "a/b?x=1", "a/b#x", "a/b\n", "a/b c", "a/%2e%2e", "a\\b", "a/b\0", "é/b", `${"a".repeat(40)}/b`, `a/${"b".repeat(101)}`, `a/${"b".repeat(300)}`,
    "http://github.com/a/b", "https://github.com.evil.test/a/b", "https://evil.test/a/b", "https://github.com@evil.test/a/b", "https://user:pass@github.com/a/b", "https://github.com:8443/a/b",
    "https://github.com//evil.test/a", "https://gist.github.com/a/b", "https://raw.githubusercontent.com/a/b", "https://github.com/a/b/tree/main", "https://github.com/a/b/../../c/d", "https://github.com/a/b?ref=x",
    "http://169.254.169.254/latest", "http://localhost/a/b", "https://127.0.0.1/a/b", "https://[::1]/a/b", "file:///etc/passwd", "git@github.com:a/b", "ssh://github.com/a/b", "HTTPS://GITHUB.COM/a/b", null, undefined, 1, {}, ["a/b"],
  ].map((input) => [input]))("refuses %j, and asks nobody", async (input) => {
    const parsed = parseRepo(input);
    if (input === "a/b\n") return expect(parsed).toBe("a/b"); // Space around a pasted name.
    expect(parsed).toBeNull();
    expect(await post({ repo: input })).toMatchObject({ status: 400, body: { ok: false, error: "invalid_repo" } });
    expect(asked).toEqual([]);
  });
});

describe("reading from GitHub", () => {
  it("asks only github.com and codeload.github.com, for the newest commit and its archive", async () => {
    await post({ repo: "Shop/App" });
    expect(asked).toEqual(["https://github.com/Shop/App.git/info/refs?service=git-upload-pack", `https://codeload.github.com/Shop/App/tar.gz/${SHA}`]);
  });
  it("reads the commit without the rest of the list, also in small pieces", async () => {
    let sent = 0;
    head = () => new Response(new ReadableStream({ pull(controller) { controller.enqueue(Buffer.from(sent < 400 ? refs().padEnd(400, "0").slice(sent, sent + 40) : "0".repeat(40))); sent += 40; } }));
    expect(await headCommit("a/b")).toBe(SHA);
    expect(sent).toBeLessThan(1_000);
  });
  it("follows a renamed repository on the same host only", async () => {
    const answers = [Response.redirect("https://github.com/new/name.git/info/refs?service=git-upload-pack", 301), new Response(refs())];
    head = () => answers.shift()!;
    expect(await headCommit("old/name")).toBe(SHA);
    for (const location of ["https://evil.test/info/refs", "http://github.com/a/b/info/refs", "https://169.254.169.254/info/refs", "https://github.com:444/info/refs", "https://x@github.com/info/refs"]) {
      asked = [];
      head = () => new Response(null, { status: 302, headers: { location } });
      await expect(headCommit("a/b"), location).rejects.toMatchObject({ code: "github_unavailable" });
      expect(asked).toHaveLength(1);
    }
    asked = [];
    head = () => Response.redirect("https://github.com/a/b.git/info/refs", 302);
    await expect(headCommit("a/b")).rejects.toMatchObject({ code: "github_unavailable" });
    expect(asked).toHaveLength(3);
  });
  it.each([["never settles", () => new Promise<void>(() => undefined)], ["rejects", () => Promise.reject(new Error("cancel failed"))]])("doesn't wait for a body whose cancel %s", async (_, cancel) => {
    const body = (text = "") => new ReadableStream({ start(controller) { if (text) controller.enqueue(Buffer.from(text)); }, cancel });
    const answers = [new Response(body(), { status: 301, headers: { location: "https://github.com/new/name.git/info/refs?service=git-upload-pack" } }), new Response(body(refs().padEnd(400, "0")))];
    head = () => answers.shift()!;
    expect(await headCommit("old/name")).toBe(SHA);
    head = () => new Response(body(), { status: 404 });
    await expect(headCommit("a/b")).rejects.toMatchObject({ code: "repo_not_found" });
  }, 5_000);
  it.each([[401, "repo_not_found", 404], [404, "repo_not_found", 404], [429, "github_unavailable", 502], [500, "github_unavailable", 502]])("GitHub's %i means %s", async (status, error, answer) => {
    head = () => new Response("private detail", { status });
    const { status: got, body } = await post({ repo: "a/b" });
    expect([got, body.error]).toEqual([answer, error]);
    expect(JSON.stringify(body)).not.toContain("private detail");
  });
  it("says when there is nothing to scan", async () => {
    head = () => new Response(refs("0".repeat(40), "capabilities^{}"));
    expect(await post({ repo: "a/b" })).toMatchObject({ status: 422, body: { error: "nothing_to_scan" } });
    head = () => new Response(refs());
    archive = () => new Response(gzipSync(tar({ "README.md": "hi" })));
    expect(await post({ repo: "a/b" })).toMatchObject({ status: 422, body: { error: "nothing_to_scan" } });
  });
  it("keeps sources only, with long names, and leaves links out", async () => {
    const long = `src/${"deep/".repeat(30)}a.ts`;
    archive = () => new Response(gzipSync(tar({ "a.md": "x", "node_modules/x/a.ts": CODE, [long]: CODE, "empty.ts": "", "é.ts": CODE }, SHA, [entry("shop-main/link.ts", "", "2"), entry("shop-main/after.ts", CODE)])));
    expect((await readArchive("a/b", SHA)).map(([path, data]) => [path, data.length])).toEqual([[long, CODE.length], ["empty.ts", 0], ["é.ts", CODE.length], ["after.ts", CODE.length]]);
  });
  it("reads the same in pieces of any size", async () => {
    const whole = tar({ "a.ts": CODE.repeat(20), "b.rs": "fn main() {}" });
    const expected = await readTar((async function* () { yield whole; })(), SHA);
    for (const size of [1, 511, 512, 513, 700]) {
      const pieces = async function* () { for (let at = 0; at < whole.length; at += size) yield whole.subarray(at, at + size); };
      expect(await readTar(pieces(), SHA), String(size)).toEqual(expected);
    }
  });
  it.each<[string, () => Buffer]>([
    ["of another commit", () => gzipSync(tar({ "a.ts": CODE }, OTHER))], ["that is cut off", () => gzipSync(tar({ "a.ts": CODE }).subarray(0, 2_000))], ["that isn't gzip", () => Buffer.from("<html>")],
    ["with a broken gzip", () => gzipSync(tar({ "a.ts": CODE })).subarray(0, 60)], ["with a bad size", () => gzipSync(Buffer.concat([entry("shop-main/a.ts", CODE, "0", "99x"), Buffer.alloc(1024)]))],
    ["with a bad header", () => gzipSync(Buffer.concat([entry("g", "999 comment=x\n", "g"), Buffer.alloc(1024)]))],
  ])("refuses an archive %s", async (_name, make) => {
    archive = () => new Response(new Uint8Array(make()));
    expect(await post({ repo: "a/b" })).toMatchObject({ status: 502, body: { error: "github_unavailable" } });
  });
  it("stops at its caps, with no half-made score", async () => {
    const original = { ...CAPS };
    try {
      for (const [cap, value] of [["files", 1], ["sourceBytes", 100], ["packedBytes", 50], ["unpackedBytes", 1_000]] as const) {
        Object.assign(CAPS, original, { [cap]: value });
        const { status, body } = await post({ repo: "a/b" });
        expect([status, body.error], cap).toEqual([413, "repo_too_large"]);
        expect(body.message).toContain("npx @pq402xyz/sdk scan");
      }
    } finally { Object.assign(CAPS, original); }
  });
});

describe("the scan's own thread", () => {
  const solana = 'import "@solana/web3.js";\n';
  const files = (text: string): Array<[string, Uint8Array]> => [["a.ts", Buffer.from(solana + text)]];
  it("reads code that repeats a rule thousands of times in moments", async () => {
    for (const line of ["const MAX_TX_SIZE = 1232;\n", "supportedTransactionVersions:new Set([\n"]) {
      const start = performance.now();
      const { high, medium, low, info } = JSON.parse(await runEngine(files(line.repeat(20_000)))).counts;
      expect(high + medium + low + info, line).toBe(20_000);
      expect(performance.now() - start).toBeLessThan(5_000);
    }
  });
  it("is stopped at its limits, while the server keeps answering", async () => {
    const original = { ...SCAN_LIMITS };
    // Rules times files, which is slow.
    const slow: Array<[string, Uint8Array]> = [[".gitignore", Buffer.from("*a*b*c*d*e\n".repeat(90_000))], ...Array.from({ length: 2_000 }, (_, n): [string, Uint8Array] => [`${"abcd".repeat(8)}${n}.ts`, Buffer.from("x")])];
    try {
      SCAN_LIMITS.ms = 400;
      let ticks = 0;
      const timer = setInterval(() => ticks++, 20);
      const start = performance.now();
      await expect(runEngine(slow)).rejects.toMatchObject({ code: "repo_too_large", status: 413 });
      clearInterval(timer);
      expect(performance.now() - start).toBeLessThan(3_000);
      expect(ticks).toBeGreaterThan(3);
      Object.assign(SCAN_LIMITS, original, { heapMb: 16 });
      await expect(runEngine(files("const MAX_TX_SIZE = 1232;\n".repeat(150_000)))).rejects.toMatchObject({ code: "repo_too_large" });
    } finally { Object.assign(SCAN_LIMITS, original); }
    await expect(runEngine(files("const MAX_TX_SIZE = 1232;\n".repeat(60_000)))).rejects.toMatchObject({ code: "repo_too_large" });
  });
});

describe("POST /api/v1/readiness/scan", () => {
  it("runs the real rules, and answers with lines on GitHub at that commit", async () => {
    const { status, headers, body } = await post({ repo: "https://github.com/shop/app" });
    expect(status).toBe(200);
    expect(headers.get("cache-control")).toBe("no-store");
    expect(body).toMatchObject({ repo: "shop/app", commitSha: SHA, score: 90, cached: false, engine: baseline.engine, summary: { complete: true, filesScanned: 3, medium: 1, inTests: 1, notShown: 0 } });
    expect(body.findings).toEqual([{ rule: "legacy-size-limit", severity: "medium", file: "src/a.ts", line: 2, found: expect.any(String), url: `https://github.com/shop/app/blob/${SHA}/src/a.ts#L2` }]);
    expect(body.rules["legacy-size-limit"].fix).toBeTruthy();
    expect(Math.abs(Date.parse(body.scannedAt) - Date.now())).toBeLessThan(10_000);
  });
  it("has no score without Solana code, and shows at most 100 findings", async () => {
    archive = () => new Response(gzipSync(tar({ "a.ts": "export {};\n" })));
    expect((await post({ repo: "a/b" })).body.score).toBeNull();
    resetReadiness();
    archive = () => new Response(gzipSync(tar({ "a.ts": CODE + "const MAX_TX_SIZE = 1232;\n".repeat(150) })));
    const { body } = await post({ repo: "a/b" });
    expect(body.findings).toHaveLength(MAX_FINDINGS);
    expect(body.summary).toMatchObject({ medium: 151, notShown: 51 });
  });
  it("encodes file names in links", () => {
    expect(lineUrl("a/b", SHA, "x y/#?/é\"<.ts", 3)).toBe(`https://github.com/a/b/blob/${SHA}/x%20y/%23%3F/%C3%A9%22%3C.ts#L3`);
  });
  it("refuses bodies that are broken or too long", async () => {
    expect(await post("{")).toMatchObject({ status: 400, body: { error: "invalid_json" } });
    expect(await post("null")).toMatchObject({ status: 400, body: { error: "invalid_repo" } });
    expect(await post({ repo: "a/b", pad: "x".repeat(1_100) })).toMatchObject({ status: 413, body: { error: "body_too_large" } });
  });
  it("answers a scanned commit from the store, whatever the case, and scans a new commit", async () => {
    withStore();
    const first = await post({ repo: "Shop/App" });
    const again = await post({ repo: "shop/app" });
    expect(again.body).toEqual({ ...first.body, cached: true });
    expect(asked.filter((url) => url.includes("codeload"))).toHaveLength(1);
    expect(commands.find(([name, key]) => name === "SET" && key!.includes(":report:"))).toEqual(["SET", `pq402:readiness:report:${baseline.engine}:shop/app@${SHA}`, expect.any(String), "EX", "21600"]);
    head = () => new Response(refs(OTHER));
    archive = () => new Response(gzipSync(tar({ "a.ts": "export {};\n" }, OTHER)));
    expect((await post({ repo: "shop/app" })).body).toMatchObject({ commitSha: OTHER, cached: false });
  });
  it("lets the badge follow a branch back to a commit that was scanned before", async () => {
    await post({ repo: "a/b" });
    head = () => new Response(refs(OTHER));
    archive = () => new Response(gzipSync(tar({ "a.ts": "export {};\n" }, OTHER)));
    await post({ repo: "a/b" });
    expect(await (await image("?repo=a/b")).text()).toContain("no Solana code");
    head = () => new Response(refs());
    expect((await post({ repo: "a/b" })).body.cached).toBe(true);
    expect(await (await image("?repo=a/b")).text()).toContain("90/100");
  });
  it("shares one scan between requests for the same commit, and runs two at most", async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const real = archive();
    const data = Buffer.from(await real.arrayBuffer());
    archive = () => new Response(new ReadableStream({ async start(controller) { await gate; controller.enqueue(data); controller.close(); } }));
    const open = [post({ repo: "a/b" }), post({ repo: "a/b" }), post({ repo: "a/c" })];
    await vi.waitFor(() => expect(asked.filter((url) => url.includes("codeload"))).toHaveLength(2));
    expect(await post({ repo: "a/d" })).toMatchObject({ status: 429, body: { error: "scanner_busy", retryAfterSeconds: 5 } });
    release();
    expect((await Promise.all(open)).map(({ status }) => status)).toEqual([200, 200, 200]);
    expect(asked.filter((url) => url.includes("codeload"))).toHaveLength(2);
  });
  it("limits new scans in the store, by a hash of the address, but not cached ones", async () => {
    withStore();
    for (let n = 0; n < NEW_SCANS.visitor.limit; n++) expect((await post({ repo: `a/r${n}` })).status).toBe(200);
    const refused = await post({ repo: "a/more" });
    expect(refused).toMatchObject({ status: 429, body: { error: "rate_limited", retryAfterSeconds: 321 } });
    expect(refused.headers.get("retry-after")).toBe("321");
    expect((await post({ repo: "a/r0" })).body.cached).toBe(true);
    expect((await post({ repo: "a/more" }, "203.0.113.8")).status).toBe(200);
    expect(JSON.stringify(commands)).not.toContain("203.0.113");
    // A refused visitor doesn't use up the total.
    expect(counts.get("pq402:readiness:rate:total:all")).toBe(NEW_SCANS.visitor.limit + 1);
    counts.set("pq402:readiness:rate:total:all", NEW_SCANS.total.limit);
    expect((await post({ repo: "a/last" }, "203.0.113.9")).status).toBe(429);
  });
  it("still scans and limits while the store is down", async () => {
    withStore();
    storeDown = true;
    for (let n = 0; n < NEW_SCANS.visitor.limit; n++) expect((await post({ repo: `a/r${n}` })).status).toBe(200);
    expect((await post({ repo: "a/more" })).body.error).toBe("rate_limited");
  });
  it("limits every request to 30 a minute", async () => {
    for (let n = 0; n < 30; n++) await post("{");
    expect((await post({ repo: "a/b" })).status).toBe(429);
    expect(asked).toEqual([]);
  });
});

describe("GET /api/v1/readiness/badge", () => {
  it("shows the index's score, then a newer live one", async () => {
    const listed = baseline.reports[0]!;
    const response = await image(`?repo=${listed.repo.toUpperCase()}`);
    expect(response.headers.get("content-type")).toContain("image/svg+xml");
    expect(response.headers.get("cache-control")).toBe("public, max-age=3600");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await response.text()).toContain(`Solana 3.0 Readiness: ${listed.score}/100`);
    expect(asked).toEqual([]);
    await post({ repo: listed.repo });
    expect(await (await image(`?repo=${listed.repo}`)).text()).toContain("90/100");
  });
  it("keeps the index's score if the live one is older or broken", async () => {
    withStore();
    const { repo, score } = baseline.reports[0]!;
    for (const saved of [JSON.stringify({ score: 1, scannedAt: "2026-01-01T00:00:00.000Z" }), "{", JSON.stringify({ score: "<script>", scannedAt: "2027-01-01T00:00:00.000Z" })]) {
      store.set(`pq402:readiness:latest:${repo.toLowerCase()}`, saved);
      expect(await (await image(`?repo=${repo}`)).text()).toContain(`${score}/100`);
    }
  });
  it("never starts a scan, and refuses other addresses", async () => {
    expect(await (await image("?repo=nobody/here")).text()).toContain("not scanned");
    for (const query of ["", "?repo=", "?repo=https://evil.test/a/b", "?repo=a/%22onload%3D1"]) expect((await image(query)).status, query).toBe(400);
    expect(asked).toEqual([]);
    for (let n = 0; n < 60; n++) await image("?repo=a/b");
    expect((await image("?repo=a/b")).status).toBe(429);
  });
  it("draws only fixed words, a number and the site's colors", () => {
    expect([null, { score: null }, { score: 0 }, { score: 100 }].map(badgeText)).toEqual(["not scanned", "no Solana code", "0/100", "100/100"]);
    for (const latest of [null, { score: null }, { score: 7 }, { score: 100 }]) {
      const svg = readinessBadge(latest);
      expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" .*<\/svg>$/);
      expect(svg).not.toMatch(/script|href|url\(|audit/i);
      for (const color of svg.match(/#[0-9A-F]{6}/g)!) expect(["#FFFFFF", "#F5F5F5", "#EBEBEB", "#393838", "#5C5C5C", "#C2310B"]).toContain(color);
    }
  });
});

it("every listed report is complete: a commit, a time, a score and links to that commit", () => {
  expect(baseline.reports.length).toBeGreaterThanOrEqual(6);
  expect(new Set(baseline.reports.map(({ repo }) => repo)).size).toBe(baseline.reports.length);
  for (const { repo, commitSha, scannedAt, engine, score, findings, rules, summary } of baseline.reports) {
    expect(parseRepo(repo)).toBe(repo);
    expect(commitSha).toMatch(/^[0-9a-f]{40}$/);
    expect(new Date(scannedAt).toISOString()).toBe(scannedAt);
    expect(engine).toBe(baseline.engine);
    expect(score === null || (Number.isInteger(score) && score >= 0 && score <= 100)).toBe(true);
    expect(findings.length + summary.notShown).toBe(summary.high + summary.medium + summary.low + summary.info);
    for (const { rule, file, line, url } of findings) { expect(rules[rule]).toBeDefined(); expect(url).toBe(lineUrl(repo, commitSha, file, line)); }
  }
});
