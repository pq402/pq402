import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { base64ToBytes, type FacilitatorRequest, type SettleResult } from "@pq402xyz/sdk";
import { fakeEdgenet, fill, readVectors } from "../../../tests/support";

const vectors = readVectors<{ valid: { name: string; request: FacilitatorRequest }[]; invalid: { name: string; request: FacilitatorRequest }[] }>("facilitator.json");
const payment = vectors.valid.find((v) => v.name === "exact-price")!.request;
const tooLittle = vectors.invalid.find((v) => v.name === "one-lamport-below-the-price")!.request;
const KEY = "pq402:feed:v1";
const SIGNATURE = "5".repeat(87);

let list: string[], commands: string[][], down: boolean;
let edgenet: ReturnType<typeof fakeEdgenet>;
type Route = { GET: (r: Request) => Promise<Response>; POST: (r: Request) => Promise<Response> };
const route = async (name: "feed" | "settle") => (await import(`@/app/api/v1/${name}/route`)) as unknown as Route;
const readFeed = async (ip = "203.0.113.1") => (await route("feed")).GET(new Request("https://pq402.com/api/v1/feed", { headers: { "x-forwarded-for": ip } }));
const settle = async (body: unknown) => (await route("settle")).POST(new Request("https://pq402.com/api/v1/settle", { method: "POST", body: JSON.stringify(body) }));

beforeEach(() => {
  vi.resetModules();
  delete (globalThis as { __pq402Facilitator?: unknown }).__pq402Facilitator;
  list = []; commands = []; down = false;
  const claimed = new Set<string>();
  edgenet = fakeEdgenet();
  const seed = (n: number) => Buffer.from(fill(n)).toString("base64");
  const env = { KV_REST_API_URL: "https://store.example", KV_REST_API_TOKEN: "t", PQ402_MAINNET_RPC_URL: "", PQ402_EDGENET_RPC_URL: "", PQ402_PAY_TO: "", PQ402_MLDSA44_SEED: seed(1), PQ402_MLDSA65_SEED: seed(3), PQ402_AUTO_AIRDROP: "false" };
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
    if (new URL(input).host !== "store.example") return edgenet.fetch(input, init);
    const command = JSON.parse(String(init.body)) as string[];
    commands.push(command);
    const [name, key, a, b] = command;
    if (name === "SET") return Response.json({ result: claimed.has(key!) ? null : (claimed.add(key!), "OK") });
    if (name === "EVAL") return Response.json({ result: 1 }); // The settlement's record, apart from the feed.
    if (down) throw new Error("store down");
    expect(key).toBe(KEY);
    if (name === "LPUSH") return Response.json({ result: list.unshift(a!) });
    if (name === "LTRIM") { list = list.slice(Number(a), Number(b) + 1); return Response.json({ result: "OK" }); }
    if (name === "LRANGE") return Response.json({ result: list.slice(Number(a), Number(b) + 1) });
    throw new Error(`Unexpected ${name}`);
  });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("starts empty, and says the store answered", async () => {
  const response = await readFeed();
  expect(await response.json()).toEqual({ ok: true, available: true, count: 0, items: [] });
  expect(response.headers.get("Cache-Control")).toBe("public, max-age=0, s-maxage=3, stale-while-revalidate=10");
});

it("a settled payment appears with its real ID, size and time, and nothing private", async () => {
  const settled = (await (await settle(payment)).json()) as SettleResult;
  expect(settled.success).toBe(true);
  const wire = edgenet.sent[0]!;
  const text = await (await readFeed()).text();
  expect(JSON.parse(text)).toEqual({ ok: true, available: true, count: 1, items: [{
    id: settled.transaction, mode: "solana-edgenet-pq", scheme: "ML-DSA-44 · TxV2 0x82", bytes: wire.length, asset: "SOL",
    link: `/inspector?tx=${settled.transaction}`, settledAt: settled.receipt!.fields.settledAt,
  }] });
  expect(base64ToBytes((payment.paymentPayload.payload as { transaction: string }).transaction)).toHaveLength(wire.length);
  const stored = list.join();
  for (const secret of [settled.payer!, settled.receipt!.fields.payTo, settled.receipt!.fields.resource, settled.receipt!.hash]) {
    expect(text).not.toContain(secret);
    expect(stored).not.toContain(secret);
  }
});

it("the paid demo route is recorded too", async () => {
  const { getFacilitator } = await import("@/lib/facilitator");
  const { POST } = (await import("@/app/api/v1/demo/protected/route")) as unknown as Route;
  const { wallet } = await import("../../../tests/support");
  const { createPq402Client } = await import("@pq402xyz/sdk");
  const fetchDemo = (async (input: string, init?: RequestInit) => POST(new Request(input, init?.body ? init : { ...init, method: "POST" }))) as typeof fetch;
  const paid = await createPq402Client({ keys: { agent: wallet(2) }, fetch: fetchDemo }).fetch("https://pq402.com/api/v1/demo/protected", { method: "POST" });
  expect(paid.status).toBe(200);
  expect(getFacilitator()).toBeDefined();
  expect(((await (await readFeed()).json()) as { items: { id: string }[] }).items.map((i) => i.id)).toEqual([((await paid.json()) as { transaction: string }).transaction]);
});

it("refused, repeated and failed payments never appear", async () => {
  expect((await settle(tooLittle)).status).toBe(400);
  expect((await settle({})).status).toBe(400);
  expect(list).toHaveLength(0);
  expect((await settle(payment)).status).toBe(200);
  expect((await settle(payment)).status).toBe(400);
  expect(list).toHaveLength(1);
});

it("a feed outage changes no payment, and is not shown as an empty feed", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  down = true;
  expect((await settle(payment)).status).toBe(200);
  const response = await readFeed();
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(await response.json()).toEqual({ ok: true, available: false, count: 0, items: [] });
});

it("without a store it records nothing and reads as unavailable", async () => {
  vi.stubEnv("KV_REST_API_URL", ""); vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
  expect((await settle(payment)).status).toBe(200);
  expect(commands).toEqual([]);
  expect(await (await readFeed()).json()).toMatchObject({ available: false, items: [] });
});

it("keeps the newest 25", async () => {
  list = Array.from({ length: 25 }, (_, i) => JSON.stringify({ id: i.toString(16).padStart(64, "0"), mode: "solana-edgenet-pq", bytes: 7632, asset: "SOL", settledAt: "2026-12-24T00:00:00.000Z" }));
  await settle(payment);
  expect(list).toHaveLength(25);
  const body = (await (await readFeed()).json()) as { count: number; items: { id: string }[] };
  expect(body.count).toBe(25);
  expect(body.items[1]!.id).toBe("0".repeat(64));
  expect(body.items.some((i) => i.id.endsWith("18"))).toBe(false);
});

it("a Bridge Mode settlement has no size and never claims to be free of Ed25519", async () => {
  const { feedItem } = await import("@/lib/feed");
  const settledAt = "2026-12-24T00:00:00.000Z";
  const item = feedItem(payment, { success: true, transaction: SIGNATURE, network: "solana-mainnet-bridge", receipt: { fields: { asset: "USDC", settledAt } } } as unknown as SettleResult);
  expect(item).toEqual({ id: SIGNATURE, mode: "solana-mainnet-bridge", scheme: "ML-DSA-65 Bridge", bytes: null, asset: "USDC", link: `https://explorer.solana.com/tx/${SIGNATURE}`, settledAt });
});

it("drops stored entries that aren't settlements, and extra fields", async () => {
  const good = { id: "a".repeat(64), mode: "solana-edgenet-pq", bytes: 7632, asset: "SOL", settledAt: "2026-12-24T00:00:00.000Z" };
  list = ["{", "null", ...[{ ...good, id: "javascript:alert(1)" }, { ...good, mode: "local-sim" }, { ...good, bytes: null }, { ...good, asset: "X" }, { ...good, settledAt: "soon" }, { ...good, mode: "solana-mainnet-bridge", id: "abc" }, { ...good, payer: "someone", link: "https://evil.example" }].map((x) => JSON.stringify(x))];
  const body = (await (await readFeed()).json()) as { count: number; items: object[] };
  expect(body.items).toEqual([{ ...good, scheme: "ML-DSA-44 · TxV2 0x82", link: `/inspector?tx=${good.id}` }]);
});

it("limits each visitor, and the refusal isn't cached", async () => {
  for (let i = 0; i < 60; i += 1) expect((await readFeed()).status).toBe(200);
  const refused = await readFeed();
  expect(refused.status).toBe(429);
  expect(refused.headers.get("Cache-Control")).toBe("no-store");
  expect((await readFeed("203.0.113.2")).status).toBe(200);
});
