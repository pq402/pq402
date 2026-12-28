import { beforeEach, expect, it, vi } from "vitest";
import { payOnMainnet, pendingPayments, resumePayment, mainnetAvailable, type MainnetOrder } from "../src/lib/agent-mainnet-client";
import { MAINNET_TOOLS } from "../src/lib/agent-chat-rules";
import { checkSigned } from "../src/lib/quantum-proof";
import { GET as auditRoute } from "../src/app/api/v1/paid/mainnet/quantum-audit/route";
import { GET as snapshotRoute } from "../src/app/api/v1/paid/mainnet/solana-snapshot/route";
import { forgetAvailability } from "../src/lib/agent-mainnet";
import { bytesToBase64, NETWORK_MAINNET_BRIDGE } from "@pq402xyz/sdk";
import { authorizationKey, buyer, ORIGIN, receiptKey, resetWorld, shop, stubRedis, world } from "./pay-helpers";

vi.mock("../src/lib/facilitator", async () => (await import("./pay-world")).facilitatorDouble);
vi.mock("@/lib/facilitator", async () => (await import("./pay-world")).facilitatorDouble);
vi.mock("@/lib/paid-audit", async (load) => ({ ...(await load<object>()), audit: async (address: string) => ({ address, audited: true }) }));
vi.mock("../src/lib/paid-audit", async (load) => ({ ...(await load<object>()), audit: async (address: string) => ({ address, audited: true }) }));
vi.mock("../src/lib/paid-snapshot", async (load) => ({ ...(await load<object>()), snapshot: async () => ({ slot: 7 }) }));

/** The browser's side against the real routes. Only Mainnet, the store and the lookups are stand-ins. */
let stored: Map<string, string>;
let loseAnswer: boolean;
let simulated: unknown;
beforeEach(() => {
  resetWorld();
  stubRedis();
  forgetAvailability();
  vi.stubEnv("PQ402_AGENT_PAY_TO", shop);
  stored = new Map(); loseAnswer = false; simulated = null;
  const chain = world.mainnet.fetch;
  world.mainnet.fetch = (async (url, init) => ((JSON.parse(String(init!.body)) as { method: string }).method === "simulateTransaction" ? Response.json({ jsonrpc: "2.0", id: 1, result: { value: { err: simulated } } }) : chain(url, init))) as typeof fetch;
  Object.assign(world.facilitator.mainnetRpc!, { fetchImpl: world.mainnet.fetch });
  const redis = fetch;
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    if (String(input).startsWith("https://redis.example")) return redis(input, init);
    const url = new URL(String(input), ORIGIN);
    if (url.pathname === "/api/v1/status") return Response.json({ receiptPublicKey: bytesToBase64(receiptKey.publicKey), modes: [NETWORK_MAINNET_BRIDGE], replayProtection: { ready: true } });
    const response = await (url.pathname === MAINNET_TOOLS.check_wallet.path ? auditRoute : snapshotRoute)(new Request(url, { method: init?.method, headers: init?.headers, body: init?.body }));
    if (init?.method === "POST" && loseAnswer) throw new TypeError("Failed to fetch");
    return response;
  });
  vi.stubGlobal("window", { location: { origin: ORIGIN }, localStorage: {
    get length() { return stored.size; }, key: (i: number) => [...stored.keys()][i] ?? null, getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { stored.set(key, value); }, removeItem: (key: string) => { stored.delete(key); },
  } });
});
const wallet = { name: "Test wallet", address: buyer.address, signTransaction: async (bytes: Uint8Array) => buyer.signTransaction(bytes) };
const pay = (change: Partial<MainnetOrder> = {}) => payOnMainnet({ tool: "read_solana", asset: "USDC", limit: 1_000_000, authorizationKey, wallet, ...change });

it("is offered", async () => { expect(await mainnetAvailable()).toBe(true); });

it.each([["check_wallet", "SOL"], ["check_wallet", "USDC"], ["read_solana", "SOL"]] as const)("pays the real route for %s in %s", async (tool, asset) => {
  const result = await pay({ tool, asset, ...(tool === "check_wallet" && { address: shop }) });
  expect(result).toMatchObject({ kind: "settled", bought: { receiptValid: true, data: tool === "check_wallet" ? { address: shop, audited: true } : { slot: 7 } } });
  for (const signed of result.signed) expect(await checkSigned(signed)).toMatchObject({ valid: true });
  expect(world.mainnet.sent).toHaveLength(1);
});

it("claims a lost answer from the real route without a second transfer", async () => {
  loseAnswer = true;
  expect(await pay()).toMatchObject({ kind: "unknown" });
  loseAnswer = false;
  expect(await resumePayment(pendingPayments()[0]!)).toMatchObject({ kind: "settled", bought: { data: { slot: 7 } } });
  expect(new Set(world.mainnet.sent).size).toBe(1);
  expect(stored.size).toBe(0);
});

it("reports a wallet that can't pay as not paid", async () => {
  simulated = { InstructionError: [2, { Custom: 1 }] };
  expect(await pay()).toMatchObject({ kind: "failed", reason: expect.not.stringMatching(/identical/) });
  expect(world.mainnet.sent).toEqual([]);
  expect(stored.size).toBe(0);
});
