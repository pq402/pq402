import { base58Encode, isOnCurve } from "@pq402xyz/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ed25519 } from "../../../packages/sdk/node_modules/@noble/curves/ed25519.js";
import { POST } from "@/app/api/v1/check/batch/route";
import { POST as single } from "@/app/api/v1/check/route";
import { BATCH_BYTES, batchCost, checkBatch, HISTORY_BUDGET_MS, type BatchResult } from "@/lib/check-batch";
import { csvCell, exportName, plainSol, toCsv, toJson } from "@/lib/check-export";
import { BATCH_LIMIT, bitsOf, looksSecret, readBatch, SECRET } from "@/lib/check-input";
import { OFFICIAL, planFor } from "@/lib/check-plan";
import type { Rpc, Verdict } from "@/lib/exposure";
import { checkRateLimiter, checkTotalLimiter, resetRateLimiters, SlidingWindowRateLimiter } from "@/lib/rate-limit";
import { RUBRIC, RUBRIC_REF } from "@/lib/risk-grade";

const key = (n: number) => base58Encode(ed25519.getPublicKey(new Uint8Array(32).fill(n)));
const keys = Array.from({ length: 30 }, (_, i) => key(i + 1));
const offCurve = (() => { for (let i = 0; ; i++) { const b = new Uint8Array(32).fill(7); b[0] = i; if (!isOnCurve(b)) return base58Encode(b); } })();
const SYSTEM = "11111111111111111111111111111111", TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", TOKEN22 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const account = (lamports: number, over = {}) => ({ lamports, owner: SYSTEM, executable: false, space: 0, data: ["", "base64"], ...over });
type Asked = { method: string; params: unknown[] };

/** Accounts by address. An address in neither map has no account and no transactions. */
function chain(accounts: Record<string, unknown>, used: Record<string, boolean | "fail"> = {}, asked: Asked[] = []): Rpc {
  return async (method, params) => {
    asked.push({ method, params });
    if (method === "getMultipleAccounts") return { value: (params[0] as string[]).map((a) => accounts[a] ?? null) };
    const known = used[params[0] as string];
    if (known === "fail") throw new Error("429");
    return known ? [{ signature: "s" }] : [];
  };
}
const batch = (addresses: string[], rpc: Rpc) => checkBatch({ addresses, duplicates: [] }, rpc);
const [a, b, c, d, e] = keys as [string, string, string, string, string];

describe("the batch audit", () => {
  it("grades with the same rubric, in input order, and totals only exposed keys", async () => {
    const result = await batch([d, offCurve, a, c, b, e], chain(
      { [a]: account(250e9), [b]: account(2e9), [c]: account(1e9, { owner: TOKEN, space: 165 }), [offCurve]: account(900e9) }, { [e]: true }));
    expect(result.results.map((r) => [r.address, r.verdict, r.grade, r.lamports, r.kind])).toEqual([
      [d, "unused", "A", 0, "none"], [offCurve, "no_key", null, 900e9, "wallet"], [a, "exposed", "F", 250e9, "wallet"],
      [c, "not_wallet", null, 1e9, "token account"], [b, "exposed", "D", 2e9, "wallet"], [e, "exposed", "B", 0, "none"],
    ]);
    expect(result.totals).toEqual({ addresses: 6, grades: { A: 1, B: 1, C: 0, D: 1, E: 0, F: 1 }, ungraded: 2, unread: 0, exposed: 3, exposedLamports: 252e9, complete: true });
    expect(result.results[2]!.reasons).toContainEqual({ term: "Result", detail: "Grade F. Key public, 100 SOL or more." });
    expect(result.rubric).toEqual(RUBRIC_REF);
  });
  it("matches every limit of the rubric", async () => {
    const steps = RUBRIC.filter((step) => step.from !== null);
    const { results } = await batch(keys.slice(0, 5), chain(Object.fromEntries(steps.map((step, i) => [keys[i], account(step.from!)]))));
    expect(results.map((r) => r.grade)).toEqual(steps.map((step) => step.grade));
  });
  it("reads all accounts at once, a byte each, and history only where there is no account", async () => {
    const asked: Asked[] = [];
    await batch([a, b, offCurve], chain({ [a]: account(5) }, {}, asked));
    expect(asked.map(({ method, params }) => [method, params[0]])).toEqual([["getMultipleAccounts", [a, b, offCurve]], ["getSignaturesForAddress", b]]);
    expect(asked[0]!.params[1]).toMatchObject({ dataSlice: { length: 1 } });
  });
  it("tells mints from other token accounts", async () => {
    const { results } = await batch([a, b, c, d], chain({
      [a]: account(1, { owner: TOKEN, space: 82 }), [b]: account(1, { owner: TOKEN22, space: 866, data: ["AQ==", "base64"] }),
      [c]: account(1, { owner: TOKEN22, space: 200, data: ["Ag==", "base64"] }), [d]: account(1, { owner: TOKEN, space: 355, data: ["AQ==", "base64"] }),
    }));
    expect(results.map((r) => r.kind)).toEqual(["token mint", "token mint", "token account", "token account"]);
  });
  it("marks only what couldn't be read as unconfirmed, without a grade, and says that totals are incomplete", async () => {
    const result = await batch([a, b, c], chain({ [a]: account(5e9), [c]: { lamports: "9" } }, { [b]: "fail" }));
    expect(result.results.map((r) => [r.verdict, r.grade, r.lamports])).toEqual([["exposed", "D", 5e9], ["unconfirmed", null, 0], ["unconfirmed", null, null]]);
    expect(result.totals).toMatchObject({ unread: 2, complete: false, exposed: 1, exposedLamports: 5e9 });
  });
  it("guesses nothing when Mainnet is down or gives an answer of the wrong length", async () => {
    for (const rpc of [async () => { throw new Error("https://rpc.example/?api-key=secret"); }, async () => ({ value: [account(5)] }), async () => null] as Rpc[]) {
      const result = await batch([a, offCurve], rpc);
      expect(result.results.map((r) => [r.verdict, r.grade, r.lamports])).toEqual([["unconfirmed", null, null], ["no_key", null, null]]);
      expect(result.totals).toMatchObject({ unread: 2, complete: false });
      expect(JSON.stringify(result)).not.toContain("secret");
    }
  });
  it("stops waiting for slow histories", async () => {
    vi.useFakeTimers();
    try {
      const work = batch([a, b], async (method, params) => (method === "getMultipleAccounts" ? { value: [null, null] } : params[0] === a ? [] : new Promise(() => {})));
      await vi.advanceTimersByTimeAsync(HISTORY_BUDGET_MS);
      expect((await work).results.map((r) => r.verdict)).toEqual(["unused", "unconfirmed"]);
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });
});

describe("POST /api/v1/check/batch", () => {
  let asked: string[];
  beforeEach(() => {
    resetRateLimiters();
    asked = [];
    vi.stubGlobal("fetch", vi.fn(async (_: string, init: RequestInit) => {
      const { method, params } = JSON.parse(String(init.body)); asked.push(method);
      return Response.json({ result: method === "getMultipleAccounts" ? { value: params[0].map(() => account(5)) } : [] });
    }));
  });
  afterEach(() => vi.unstubAllGlobals());
  const send = (body: string, visitor = "203.0.113.9") => POST(new Request("https://pq402.com/api/v1/check/batch", { method: "POST", body, headers: { "x-forwarded-for": visitor } }));
  const post = (addresses: unknown, visitor?: string) => send(JSON.stringify({ addresses }), visitor);

  it("removes repeats and says which", async () => {
    const response = await post([a, b, ` ${a} `, b]);
    const body = (await response.json()) as BatchResult;
    expect([response.status, response.headers.get("cache-control")]).toEqual([200, "no-store"]);
    expect(body.results.map((r) => r.address)).toEqual([a, b]);
    expect(body.duplicates).toEqual([{ position: 3, sameAs: 1 }, { position: 4, sameAs: 2 }]);
    expect(body.totals.exposedLamports).toBe(10);
    expect(asked).toEqual(["getMultipleAccounts"]);
  });
  it("refuses malformed input with the positions, never the values, and reads nothing", async () => {
    const secret = "5".repeat(88);
    const cases: [string, number, unknown][] = [
      ["nope", 400, { error: "invalid_json" }],
      ...["null", "{}", '{"addresses":[]}', '{"addresses":"x"}'].map((body): [string, number, unknown] => [body, 400, { error: "addresses_required" }]),
      [JSON.stringify({ addresses: [a, secret, b, 5, null] }), 400, { error: "invalid_addresses", positions: [2, 4, 5] }],
      [JSON.stringify({ addresses: keys.slice(0, 26) }), 400, { error: "too_many_addresses", max: 25, received: 26 }],
      [" ".repeat(BATCH_BYTES + 1), 413, { error: "body_too_large" }],
    ];
    for (const [body, status, answer] of cases) {
      const response = await send(body);
      expect([response.status, await response.json()]).toEqual([status, answer]);
    }
    expect(asked).toEqual([]);
  });
  it("shares the limits of single checks, by the reads it makes", async () => {
    expect([1, 6, 7, 25].map(batchCost)).toEqual([1, 1, 2, 4]);
    for (let i = 0; i < 5; i++) expect((await post(keys.slice(0, 25))).status).toBe(200);
    const refused = await post([a]);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await single(new Request("https://pq402.com/api/v1/check", { method: "POST", body: "{}", headers: { "x-forwarded-for": "203.0.113.9" } }))).status).toBe(429);
    while (checkTotalLimiter.check("all", 4).allowed);
    expect((await post(keys.slice(0, 25), "203.0.113.10")).status).toBe(429);
    expect(checkRateLimiter.check("203.0.113.11").allowed).toBe(true);
  });
  it("logs nothing", async () => {
    const spies = (["log", "warn", "error", "info"] as const).map((name) => vi.spyOn(console, name).mockImplementation(() => {}));
    await post([a]); await post(["x"]);
    for (const spy of spies) { expect(spy).not.toHaveBeenCalled(); spy.mockRestore(); }
  });
});

it("a costly request waits until enough of the window is free, and a refusal costs nothing", () => {
  let now = 0;
  const limiter = new SlidingWindowRateLimiter({ limit: 4, windowMs: 10_000, now: () => now });
  for (const at of [0, 1000, 2000]) { now = at; limiter.check("x"); }
  expect(limiter.check("x", 3)).toEqual({ allowed: false, retryAfterSeconds: 9 });
  expect(limiter.check("x").allowed).toBe(true);
  now = 12_000;
  expect(limiter.check("x", 3).allowed).toBe(true);
});

describe("the pasted list", () => {
  it("is split on lines, commas and spaces", () => {
    expect(readBatch(` ${a},${b}\n\n${c}; ${d}\t${e} `)).toEqual({ addresses: [a, b, c, d, e] });
    expect(bitsOf(a)).toHaveLength(256);
  });
  it("names what is wrong", () => {
    expect(readBatch(" \n")).toEqual({ error: "Paste at least one address first." });
    expect(readBatch(keys.slice(0, BATCH_LIMIT + 1).join(" "))).toMatchObject({ error: expect.stringContaining("26 addresses") });
    expect(readBatch(`${a} nope ${b} 0x12`)).toMatchObject({ error: expect.stringContaining("Entries 2 and 4") });
  });
  it("refuses every common shape of a secret, without repeating it", () => {
    const bytes = new Uint8Array(64).fill(9);
    const secrets = [base58Encode(bytes), `"${base58Encode(bytes)}"`, JSON.stringify([...bytes]), [...bytes].join(", "), Buffer.from(bytes).toString("hex"), `0x${"ab".repeat(32)}`, Array(12).fill("abandon").join(" "), Array(24).fill("zoo").join("\n")];
    for (const secret of secrets) expect(readBatch(`${a}\n${secret}`), secret).toEqual({ error: SECRET });
    expect(looksSecret(keys.join("\n"))).toBe(false);
  });
});

describe("the exports", () => {
  const report = async () => batch([a, offCurve, b], chain({ [a]: account(1_500_000_001), [b]: { bad: true } }));
  it("quotes what CSV needs quoted", () => {
    expect([csvCell("plain"), csvCell('a "b", c'), csvCell("a\nb"), csvCell(null), csvCell(12)]).toEqual(["plain", '"a ""b"", c"', '"a\nb"', "", "12"]);
  });
  it("disarms spreadsheet formulas", () => {
    for (const text of ["=1+1", "+1", "-1", "@SUM(A1)", " =1", "\uFF1D1"]) expect(csvCell(text)).toBe(`'${text}`);
    expect(csvCell("\t=1")).toBe(`"'\t=1"`);
    expect(csvCell("\r=1")).toBe(`"'\r=1"`);
    expect(csvCell('=HYPERLINK("x","y")')).toBe(`"'=HYPERLINK(""x"",""y"")"`);
  });
  it("writes one row for each address, with the time, source and rubric", async () => {
    const result = await report();
    const lines = toCsv(result).split("\r\n");
    expect(lines).toHaveLength(5);
    expect(lines[0]).toBe("address,grade,verdict,account,sol,lamports,reasons,checked_at,source,rubric_version,rubric");
    expect(lines[1]).toContain(`${a},D,exposed,wallet,1.500000001,1500000001,`);
    expect(lines[3]).toContain(`${b},,unconfirmed,,,,`);
    for (const line of lines.slice(1, 4)) expect(line.endsWith(`,${result.checkedAt},"Solana Mainnet accounts, confirmed commitment",1,https://pq402.com/check`)).toBe(true);
    expect(lines.join("")).toMatch(/^[\x20-\x7e]+$/);
  });
  it("keeps the whole answer in JSON", async () => {
    const result = await report();
    expect(JSON.parse(toJson(result))).toEqual(result);
    expect(Object.keys(result)).toEqual(["results", "totals", "duplicates", "checkedAt", "source", "rubric"]);
  });
  it("writes SOL without separators or rounding, and dates the file", () => {
    expect([0, 1, 1e9, 1_234_500_000_000, 100e9].map(plainSol)).toEqual(["0", "0.000000001", "1", "1234.5", "100"]);
    expect(exportName("2026-12-26T08:05:00.000Z", "csv")).toBe("pq402-batch-audit-2026-12-26T0805Z.csv");
  });
});

it("raise RUBRIC_REF.version when a limit changes", () => {
  expect([RUBRIC_REF.version, RUBRIC.map((step) => step.from)]).toEqual([1, [null, 0, 1e7, 1e9, 1e10, 1e11]]);
});

describe("the migration plan", () => {
  const verdicts: Verdict[] = ["exposed", "unused", "no_key", "not_wallet", "unconfirmed"];
  const text = (verdict: Verdict) => JSON.stringify(planFor(verdict));
  it("is honest for every verdict", () => {
    for (const verdict of verdicts) {
      const { summary, stages } = planFor(verdict);
      expect(stages.map((stage) => stage.when)).toEqual(["Now", ...(["no_key", "not_wallet"].includes(verdict) ? [] : ["When Solana’s key registry opens"]), "When Mainnet activates it", "At any time"]);
      expect(summary, verdict).toContain("Mainnet doesn’t accept post-quantum signatures yet");
      expect(text(verdict)).toContain(OFFICIAL);
      expect(text(verdict)).toContain("Solana targets February 2027 for Solana 3.0. The date can change, and the Mainnet feature gate isn’t assigned yet");
      expect(text(verdict)).toContain("Beware of anyone selling");
      expect(text(verdict)).toMatch(/small (test|amount) first/);
      expect(text(verdict)).not.toMatch(/hurry|urgent|act now|before it’s too late|guarantee|invest|—/i);
    }
  });
  it("fits the verdict", () => {
    for (const verdict of ["exposed", "unused", "unconfirmed"] as const) expect(text(verdict)).toContain("fresh Ed25519 address doesn’t fix it");
    for (const verdict of ["exposed", "unused", "not_wallet", "unconfirmed"] as const) expect(text(verdict)).toContain("/wallet");
    expect(text("unused")).toContain("publishes the key");
    expect(text("no_key")).toContain("Find who controls it");
    expect(text("not_wallet")).toContain("Find the wallet that controls it");
    expect(planFor("unconfirmed").stages[0]!.steps[0]!.title).toBe("Check this address again");
    expect(new Set(verdicts.map(text)).size).toBe(5);
  });
});
