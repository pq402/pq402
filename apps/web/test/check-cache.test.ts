import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { base58Encode } from "@pq402xyz/sdk";
import { ed25519 } from "../../../packages/sdk/node_modules/@noble/curves/ed25519.js";

const wallet = base58Encode(ed25519.getPublicKey(new Uint8Array(32).fill(1)));
const SYSTEM = "11111111111111111111111111111111";
const TOKEN = "test-store-token";
const KEY = `pq402:check:v3:${createHmac("sha256", TOKEN).update(wallet).digest("hex")}`;
const NOW = Date.parse("2026-12-24T10:00:00.000Z");

const signedTx = { transaction: { message: { header: { numRequiredSignatures: 1 }, accountKeys: [wallet, SYSTEM] } } };
const stored = (over: object = {}, chain: object = {}, history: object = {}) => JSON.stringify({
  verdict: "exposed", backupKey: "not_open", checkedAt: new Date(NOW - 60_000).toISOString(), ...over,
  chain: { lamports: 7, kind: "wallet", history: { transactions: 3, capped: false, signed: true, read: 3, oldestAt: "2026-01-02T03:04:05.000Z", newestAt: null, ...history }, ...chain },
});

let mainnet: string[], commands: string[][], bodies: string[];
let mainnetAnswer: (method: string) => unknown;
let store: (command: string[], init: RequestInit) => unknown;
let POST: (request: Request) => Promise<Response>;

/** A new server: empty memory, same Redis. */
async function freshServer() {
  vi.resetModules();
  ({ POST } = await import("@/app/api/v1/check/route"));
}
async function check(body: object = {}) {
  const response = await POST(new Request("https://pq402.com/api/v1/check", { method: "POST", body: JSON.stringify({ address: wallet, ...body }), headers: { "x-forwarded-for": "203.0.113.9" } }));
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  return response.json();
}

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  for (const name of ["KV_REST_API_URL", "KV_REST_API_TOKEN", "PQ402_MAINNET_RPC_URL"]) vi.stubEnv(name, "");
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://store.example");
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", TOKEN);
  mainnet = []; commands = []; bodies = [];
  const saved = new Map<string, string>();
  store = ([name, key, value]) => (name === "SET" ? (saved.set(key!, value!), "OK") : saved.get(key!) ?? null);
  mainnetAnswer = (method) => method === "getAccountInfo" ? { value: { lamports: 5, owner: SYSTEM, executable: false } } : method === "getSignaturesForAddress" ? [{ signature: "a" }] : signedTx;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (url === "https://store.example") {
      commands.push(body); bodies.push(String(init.body));
      return Response.json({ result: await store(body, init) });
    }
    mainnet.push(body.method);
    return Response.json({ result: await mainnetAnswer(body.method) });
  }));
  await freshServer();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("shared check cache", () => {
  it("stores a complete answer for five minutes, without the address", async () => {
    const result = await check();
    expect(commands).toEqual([["GET", KEY], ["SET", KEY, expect.any(String), "EX", "300"]]);
    for (const body of bodies) expect(body).not.toContain(wallet);
    const value = JSON.parse(commands[1]![2]!);
    expect(Object.keys(value).sort()).toEqual(["backupKey", "chain", "checkedAt", "verdict"]);
    expect({ address: wallet, ...value }).toEqual(result);
  });

  it("answers another server from Redis, with the address put back", async () => {
    const first = await check();
    await freshServer();
    mainnet = [];
    expect(await check()).toEqual(first);
    expect(await check({ history: false })).toEqual(first);
    expect(mainnet).toEqual([]);
    expect(commands.filter(([name]) => name === "GET")).toHaveLength(2);
  });

  it("counts the five minutes from the check, not from the Redis hit", async () => {
    store = ([name]) => (name === "GET" ? stored({ checkedAt: new Date(NOW - 299_000).toISOString() }) : "OK");
    expect((await check()).chain.lamports).toBe(7);
    vi.setSystemTime(NOW + 2_000);
    expect((await check()).chain.lamports).toBe(5);
  });

  it.each([
    ["not JSON", "{"], ["null", "null"], ["a number", 5], ["an unknown verdict", stored({ verdict: "safe" })],
    ["no history", stored({}, { history: null })], ["no chain", JSON.stringify({ verdict: "exposed", chain: null, checkedAt: new Date(NOW).toISOString() })],
    ["an unknown account type", stored({}, { kind: "x" })], ["a negative balance", stored({}, { lamports: -1 })],
    ["a balance as text", stored({}, { lamports: "7" })], ["more read than found", stored({}, {}, { read: 9 })],
    ["nothing read", stored({}, {}, { read: 0, signed: null })], ["a bad flag", stored({}, {}, { signed: "yes" })],
    ["an unread backup key", stored({ backupKey: "unread" })], ["an unknown backup key", stored({ backupKey: "yes" })], ["no backup key", stored({ backupKey: undefined })],
    ["a bad time", stored({ checkedAt: "today" })], ["an old time", stored({ checkedAt: new Date(NOW - 301_000).toISOString() })],
    ["a bad activity time", stored({}, {}, { oldestAt: "long ago" })], ["a missing activity time", stored({}, {}, { newestAt: undefined })],
    ["a future time", stored({ checkedAt: new Date(NOW + 60_000).toISOString() })],
  ])("treats %s as a miss", async (_, value) => {
    store = ([name]) => (name === "GET" ? value : "OK");
    expect((await check()).chain.lamports).toBe(5);
  });

  it("drops unknown fields from a stored value", async () => {
    store = () => stored({ address: "someone else", extra: 1 }, { extra: 1 }, { extra: 1 });
    const result = await check();
    expect(result.address).toBe(wallet);
    expect(JSON.stringify(result)).not.toContain("extra");
  });

  it("still answers when Redis is down, and logs nothing", async () => {
    const logs = (["log", "info", "warn", "error"] as const).map((name) => vi.spyOn(console, name));
    store = () => { throw new Error(`refused ${TOKEN}`); };
    expect((await check()).verdict).toBe("exposed");
    // Left alone for a while after a failure.
    expect(commands).toHaveLength(1);
    for (const log of logs) expect(log).not.toHaveBeenCalled();
  });

  it("gives up on a slow Redis after about half a second", async () => {
    store = (_, init) => new Promise((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)));
    const start = performance.now();
    expect((await check()).verdict).toBe("exposed");
    expect(performance.now() - start).toBeLessThan(1_500);
  });

  it("works without Redis", async () => {
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");
    expect((await check()).verdict).toBe("exposed");
    expect(commands).toEqual([]);
  });

  it("does not keep an answer whose history or transactions could not be read", async () => {
    const working = mainnetAnswer;
    for (const failing of ["getSignaturesForAddress", "getTransaction"]) {
      await freshServer();
      mainnetAnswer = (method) => (method === failing ? undefined : working(method));
      await check();
      mainnet = [];
      await check();
      expect(mainnet).toContain(failing);
    }
    expect(commands.filter(([name]) => name === "SET")).toEqual([]);
  });

  it("never serves a quick answer to a request for history", async () => {
    expect((await check({ history: false })).chain.history).toBeNull();
    mainnet = [];
    expect((await check({ history: false })).chain.history).toBeNull();
    expect(mainnet).toEqual([]);
    expect(commands.filter(([name]) => name === "SET")).toEqual([]);
    expect((await check()).chain.history).toMatchObject({ signed: true, read: 1 });
  });

  it("reads Mainnet once for the page's two requests, and for visitors who ask together", async () => {
    const [quick, full, again] = await Promise.all([check({ history: false }), check(), check()]);
    expect(quick.chain.history).toBeNull();
    expect(full.chain.history).toMatchObject({ signed: true });
    expect(again).toEqual(full);
    expect(mainnet.sort()).toEqual(["getAccountInfo", "getSignaturesForAddress", "getTransaction"]);
    expect(commands.map(([name]) => name)).toEqual(["GET", "SET"]);
  });
});
