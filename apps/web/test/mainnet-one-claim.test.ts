import {
  buildBridgeTransaction, bytesToBase64, base58Decode, base58Encode, concatBytes, createFacilitator, MainnetRpc, NETWORK_MAINNET_BRIDGE, prepareBridgePayment, signBridgeAuthorization, utf8ToBytes,
  type Facilitator, type FacilitatorRequest, type PaymentPayload, type PaymentStore, type SignedBridgeAuthorization,
} from "@pq402xyz/sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MAINNET_TOOLS } from "../src/lib/agent-chat-rules";
import { forgetAvailability } from "../src/lib/agent-mainnet";
import { PAY_KEEP } from "../src/lib/pay-rules";
import { payKeys } from "../src/lib/pay-store";
import { sweep } from "../src/lib/pay-settle";
import { authorizationKey, buyer, call, MAINNET, newLink, ORIGIN, partner, receiptKey, resetWorld, send, shop, signMainnet, stubRedis, world, type FakeRedis } from "./pay-helpers";

/** With `oneMemo` off, the SDK reads a transfer as if only the asker's memo were in it. What is left is the claim in the store. */
const sdk = vi.hoisted(() => ({ oneMemo: true, only: (_wire: Uint8Array, _hash: string): Uint8Array => { throw new Error("unset"); } }));
vi.mock("@pq402xyz/sdk", async (original) => {
  const real = await original<typeof import("@pq402xyz/sdk")>();
  const checkSignedBridgeTransaction: typeof real.checkSignedBridgeTransaction = (wire, expected) => {
    if (sdk.oneMemo) return real.checkSignedBridgeTransaction(wire, expected);
    const checked = real.checkSignedBridgeTransaction(sdk.only(wire, expected.authorizationHash), expected);
    return "reason" in checked ? checked : { ...checked, transaction: real.base58Encode(wire.slice(1, 65)) };
  };
  return { ...real, checkSignedBridgeTransaction };
});
vi.mock("../src/lib/facilitator", async () => (await import("./pay-world")).facilitatorDouble);
vi.mock("@/lib/facilitator", async () => (await import("./pay-world")).facilitatorDouble);
const lookups = vi.hoisted(() => ({ wait: null as null | (() => Promise<void>) }));
vi.mock("../src/lib/check-lookup", () => ({
  lookupExposure: async (address: string) => {
    await lookups.wait?.();
    return { address, verdict: "exposed", checkedAt: new Date().toISOString(), chain: { lamports: 1, kind: "wallet", history: { transactions: 3, capped: false, signed: true, read: 3, oldestAt: null, newestAt: null } } };
  },
}));
vi.mock("../src/lib/paid-snapshot", () => ({ snapshot: async () => ({ readAt: "2026-12-28T00:00:00.000Z" }) }));

const audit = await import("../src/app/api/v1/paid/mainnet/quantum-audit/route"), snapshot = await import("../src/app/api/v1/paid/mainnet/solana-snapshot/route");
const { POST: settleRoute } = await import("../src/app/api/v1/settle/route");
const PRICE = String(Math.max(MAINNET_TOOLS.check_wallet.price.SOL, MAINNET_TOOLS.read_solana.price.SOL));
const LINK = { ...MAINNET, lineItems: [{ description: "Widget", quantity: 1, unitAmount: PRICE }] };

let redis: FakeRedis;
let store: PaymentStore;
/** The claims of the facilitator are in the store that all routes share, as in production. */
const facilitatorWith = (mainnetFetch: typeof fetch): Facilitator =>
  createFacilitator({ keys: world.facilitator.keys, rpc: world.facilitator.rpc, autoAirdrop: false, store, mainnetRpc: new MainnetRpc({ url: "https://rpc.example", fetch: mainnetFetch, pollMs: 1 }) });

beforeEach(() => {
  resetWorld();
  redis = stubRedis();
  vi.stubEnv("PQ402_AGENT_PAY_TO", shop);
  forgetAvailability();
  sdk.oneMemo = true;
  lookups.wait = null;
  store = {
    claim: async (id, ttl) => { const key = payKeys.claim(id); if (redis.data.has(key)) return false; redis.data.set(key, "1"); redis.ttl.set(key, ttl); return true; },
    release: async (id) => { redis.data.delete(payKeys.claim(id)); },
  };
  const facilitator = world.facilitator = facilitatorWith(world.mainnet.fetch);
  const verify = facilitator.verify.bind(facilitator);
  facilitator.verify = (request) => (sdk.oneMemo ? verify(request) : facilitatorWith(seenBy(request)).verify(request));
});

// ---------------------------------------------------------------------------------------------------------------------
// Transfers with several memos

/** The message has one signer, so its accounts start at 69 and the instructions follow the blockhash. */
const countAt = (wire: Uint8Array) => 69 + 32 * wire[68]! + 32;
const withMemo = (wire: Uint8Array, data: Uint8Array) => {
  const at = countAt(wire), memoProgram = wire[68]! - 2;
  return concatBytes(wire.subarray(0, at), Uint8Array.of(wire[at]! + 1), wire.subarray(at + 1), Uint8Array.of(memoProgram, 0, data.length), data);
};
sdk.only = (wire, hash) => {
  const at = countAt(wire), kept: Uint8Array[] = [];
  for (let offset = at + 1, i = 0; i < wire[at]!; i += 1) {
    const end = offset + 2 + wire[offset + 1]!, next = end + 1 + wire[end]!;
    if (wire[offset] !== wire[68]! - 2 || new TextDecoder().decode(wire.subarray(end + 1, next)) === `pq402:${hash}`) kept.push(wire.subarray(offset, next));
    offset = next;
  }
  return buyer.signTransaction(concatBytes(wire.subarray(0, at), Uint8Array.of(kept.length), ...kept)) as Uint8Array;
};
/** Mainnet, as someone sees it who reads only the memo of this request. */
const seenBy = (request: FacilitatorRequest): typeof fetch => async (url, init) => {
  const answer = (await (await world.mainnet.fetch(url, init)).json()) as { result?: { transaction?: { message?: { accountKeys: string[]; instructions: Array<{ programIdIndex: number; data: string }> } } } };
  const message = answer.result?.transaction?.message;
  const { hash } = (request.paymentPayload.payload as unknown as { authorization: SignedBridgeAuthorization }).authorization;
  if (message) message.instructions = message.instructions.filter(({ programIdIndex, data }) => programIdIndex !== message.accountKeys.length - 2 || new TextDecoder().decode(base58Decode(data)) === `pq402:${hash}`);
  return Response.json(answer);
};

/** Something that can be bought. `ask` sends the payment, and says whether it was accepted. */
interface Purchase { hash: string; price?: number; reference?: string; again: boolean; ask: (transfer: Transfer) => Promise<boolean> }
interface Transfer { id: string; wire: Uint8Array }
const asked = (payload: PaymentPayload, { id, wire }: Transfer, sendIt: boolean): PaymentPayload => {
  const { authorization, mode } = payload.payload as unknown as Record<string, unknown>;
  return { ...payload, payload: { mode, authorization, transaction: id, ...(sendIt && { signedTransaction: bytesToBase64(wire) }) } as unknown as PaymentPayload["payload"] };
};
const hashOf = (payload: PaymentPayload) => (payload.payload as unknown as { authorization: SignedBridgeAuthorization }).authorization.hash;

let made = 0;
async function atSettle(): Promise<Purchase> {
  const resource = `https://shop.example/report-${(made += 1)}`;
  const requirements = { scheme: "exact", network: NETWORK_MAINNET_BRIDGE, amount: PRICE, asset: "SOL", payTo: shop, maxTimeoutSeconds: 300, extra: {} };
  const authorization = signBridgeAuthorization({ network: NETWORK_MAINNET_BRIDGE, payTo: shop, amount: PRICE, asset: "SOL", resource, nonce: bytesToBase64(crypto.getRandomValues(new Uint8Array(16))), expiresAt: new Date(Date.now() + 300_000).toISOString() }, authorizationKey);
  const payload = { x402Version: 2, resource: { url: resource }, accepted: requirements, payload: { mode: NETWORK_MAINNET_BRIDGE, authorization } } as unknown as PaymentPayload;
  return {
    hash: authorization.hash, again: false,
    ask: async (transfer) => {
      const response = await settleRoute(new Request(`${ORIGIN}/api/v1/settle`, { method: "POST", body: JSON.stringify({ x402Version: 2, paymentPayload: asked(payload, transfer, false), paymentRequirements: requirements }) }));
      return ((await response.json()) as { success: boolean }).success;
    },
  };
}
const atCheckout = (sendIt: boolean) => async (): Promise<Purchase> => {
  const { id } = await newLink(LINK);
  const { paymentPayload, orderDigest } = await signMainnet(id);
  return { hash: hashOf(paymentPayload), again: true, ask: async (transfer) => (await call("POST", `/pay/${id}`, { orderDigest, paymentPayload: asked(paymentPayload, transfer, sendIt) })).ok === true };
};
const atAgent = (name: "check_wallet" | "read_solana", sendIt: boolean) => async (): Promise<Purchase> => {
  const route = name === "check_wallet" ? audit : snapshot;
  const url = `${ORIGIN}${MAINNET_TOOLS[name].path}${name === "check_wallet" ? `?address=${(made += 1) % 2 ? partner : shop}` : ""}`;
  const status = (async () => Response.json({ receiptPublicKey: bytesToBase64(receiptKey.publicKey), modes: [NETWORK_MAINNET_BRIDGE], replayProtection: { ready: true } })) as typeof fetch;
  const { payload } = await prepareBridgePayment(url, await route.GET(new Request(url)), { wallet: buyer, authorizationKey, maxLamports: 10n ** 12n, fetch: status });
  return {
    hash: hashOf(payload), price: MAINNET_TOOLS[name].price.SOL, again: true,
    ask: async (transfer) => {
      const answer = (await (await route.POST(new Request(url, { method: "POST", body: JSON.stringify({ paymentPayload: asked(payload, transfer, sendIt) }) }))).json()) as { ok?: boolean; result?: { address?: string } };
      // Whoever pays for one address never gets the data of another one.
      if (answer.ok && name === "check_wallet") expect(answer.result!.address).toBe(new URL(url).searchParams.get("address"));
      return answer.ok === true;
    },
  };
};
async function atQr(): Promise<Purchase> {
  const { id } = await newLink(LINK);
  const { paymentPayload, orderDigest } = await signMainnet(id);
  const { authorization } = paymentPayload.payload as unknown as { authorization: SignedBridgeAuthorization };
  const { attemptId } = await call("POST", `/pay/${id}/qr`, { orderDigest, authorization });
  expect((await send("POST", `/pay/qr/${String(attemptId)}`, { account: buyer.address })).status).toBe(200);
  const { reference } = JSON.parse(redis.data.get(payKeys.qr(String(attemptId)))!) as { reference: string };
  return { hash: authorization.hash, reference, again: true, ask: async () => (await call("GET", `/pay/qr/${String(attemptId)}/status`)).state === "paid" };
}
const WAYS: Record<string, () => Promise<Purchase>> = {
  "/settle": atSettle, "a checkout": atCheckout(false), "a checkout that sends it": atCheckout(true), "a QR code": atQr,
  "the wallet audit": atAgent("check_wallet", false), "the wallet audit that sends it": atAgent("check_wallet", true), "the snapshot": atAgent("read_solana", false), "the snapshot that sends it": atAgent("read_solana", true),
};
const NAMES = Object.keys(WAYS);
const PAIRS = NAMES.flatMap((a, i) => NAMES.slice(i).map((b) => [a, b] as const));

/** One transfer to the shop that names every one of these purchases. */
function transferFor(purchases: Purchase[], extra: string[] = []): Transfer {
  const [first, ...others] = purchases;
  const amount = Math.max(...purchases.map(({ price }) => price ?? Number(PRICE)));
  let wire = buildBridgeTransaction({ payer: buyer.address, payTo: shop, asset: "SOL", amount: BigInt(amount), authorizationHash: first!.hash, recentBlockhash: world.mainnet.newBlockhash() });
  for (const { hash } of others) wire = withMemo(wire, utf8ToBytes(`pq402:${hash}`));
  for (const text of extra) wire = withMemo(wire, utf8ToBytes(text));
  // How a QR code finds its transfer.
  for (const { reference } of purchases) if (reference) wire = withMemo(wire, base58Decode(reference));
  const signed = buyer.signTransaction(wire) as Uint8Array;
  return { id: base58Encode(signed.slice(1, 65)), wire: signed };
}
const receipts = () => [...redis.data.keys()].filter((key) => key.startsWith(payKeys.receipt(""))).length;

describe("one Mainnet transfer that names two purchases", () => {
  it.each(PAIRS)("is refused at %s and at %s, whoever is first", async (a, b) => {
    const purchases = [await WAYS[a]!(), await WAYS[b]!()];
    for (const order of [purchases, [...purchases].reverse()]) {
      const transfer = transferFor(order);
      world.mainnet.land(transfer.wire);
      for (const purchase of order) expect(await purchase.ask(transfer)).toBe(false);
    }
    expect(receipts()).toBe(0);
  });

  it.each(PAIRS)("pays for only one of them even if the memos aren't looked at: %s and %s", async (a, b) => {
    sdk.oneMemo = false;
    for (const mode of ["in turn", "the other way round", "at once"]) {
      const purchases = [await WAYS[a]!(), await WAYS[b]!()];
      if (mode === "the other way round") purchases.reverse();
      const transfer = transferFor(purchases);
      if (!a.endsWith("sends it") && !b.endsWith("sends it")) world.mainnet.land(transfer.wire);
      const before = receipts();
      const won = [false, false];
      const round = async () => {
        const ask = async (i: number) => { if (await purchases[i]!.ask(transfer)) won[i] = true; };
        if (mode === "at once") await Promise.all([ask(0), ask(1)]); else { await ask(0); await ask(1); }
      };
      await round();
      // Everyone asks again, as after an answer that was lost.
      await round();
      if (!world.mainnet.landed.has(transfer.id)) world.mainnet.land(transfer.wire);
      await round();
      await sweep(20);
      expect(won.filter(Boolean), mode).toHaveLength(1);
      const winner = purchases[won.indexOf(true)]!;
      expect(receipts() - before, mode).toBe(winner.again ? 1 : 0);
      // The one that was paid still gets its answer.
      if (winner.again) expect(await winner.ask(transfer), mode).toBe(true);
    }
  });
});

describe("the shared claim", () => {
  const claimOf = ({ id }: Transfer) => redis.data.get(payKeys.claim(`mainnet:${id}`));
  const REPEATABLE = NAMES.filter((name) => name !== "/settle");

  it.each(REPEATABLE)("lets the same purchase ask again, also at the same moment and after the claim has expired: %s", async (name) => {
    const purchase = await WAYS[name]!(), transfer = transferFor([purchase]);
    if (!name.endsWith("sends it")) world.mainnet.land(transfer.wire);
    const answers = await Promise.all([1, 2, 3].map(() => purchase.ask(transfer)));
    expect(answers).toContain(true);
    expect(await purchase.ask(transfer)).toBe(true);
    redis.data.delete(payKeys.claim(`mainnet:${transfer.id}`));
    expect(await purchase.ask(transfer)).toBe(true);
    expect(receipts()).toBe(1);
  });

  it.each(REPEATABLE)("is written in one step with the payment, so a store that fails leaves neither: %s", async (name) => {
    const purchase = await WAYS[name]!(), transfer = transferFor([purchase]);
    if (!name.endsWith("sends it")) world.mainnet.land(transfer.wire);
    redis.fail = (command) => command[0] === "EVAL" && command.includes(payKeys.claim(`mainnet:${transfer.id}`));
    expect(await purchase.ask(transfer)).toBe(false);
    expect([claimOf(transfer), redis.data.has(payKeys.attempt(transfer.id)), receipts(), world.mainnet.sent]).toEqual([undefined, false, 0, []]);
    redis.fail = null;
    expect(await purchase.ask(transfer)).toBe(true);
  });

  it.each(REPEATABLE)("survives an answer of the store that was lost: %s", async (name) => {
    const purchase = await WAYS[name]!(), transfer = transferFor([purchase]);
    if (!name.endsWith("sends it")) world.mainnet.land(transfer.wire);
    redis.late = (command) => command[0] === "EVAL" && command.includes(payKeys.claim(`mainnet:${transfer.id}`));
    await purchase.ask(transfer);
    redis.late = null;
    expect(await purchase.ask(transfer)).toBe(true);
    expect(receipts()).toBe(1);
  });

  it("honors what was recorded before, in either form, and a settled payment whose claim is gone", async () => {
    sdk.oneMemo = false;
    for (const name of REPEATABLE) {
      for (const holder of ["1", "pay:pl_1111111111111111"]) {
        const purchase = await WAYS[name]!(), transfer = transferFor([purchase]);
        world.mainnet.land(transfer.wire);
        redis.data.set(payKeys.claim(`mainnet:${transfer.id}`), holder);
        expect(await purchase.ask(transfer), name).toBe(false);
        expect(claimOf(transfer)).toBe(holder);
      }
      const [first, second] = [await WAYS["a checkout"]!(), await WAYS[name]!()], transfer = transferFor([first!, second!]);
      world.mainnet.land(transfer.wire);
      expect(await first!.ask(transfer)).toBe(true);
      redis.data.delete(payKeys.claim(`mainnet:${transfer.id}`));
      expect(await second!.ask(transfer), name).toBe(false);
    }
  });

  it("frees a session whose QR code got a transfer that paid for something else", async () => {
    const purchase = await atQr(), transfer = transferFor([purchase]);
    world.mainnet.land(transfer.wire);
    redis.data.set(payKeys.claim(`mainnet:${transfer.id}`), "1");
    expect(await purchase.ask(transfer)).toBe(false);
    // Paying again with the same code still works.
    const next = transferFor([purchase]);
    world.mainnet.land(next.wire);
    expect(await purchase.ask(next)).toBe(true);
    expect(receipts()).toBe(1);
  });

  it("outlives every route that still takes the transfer", async () => {
    const { getFacilitator, paymentStore } = await vi.importActual<typeof import("../src/lib/facilitator")>("../src/lib/facilitator");
    const commands: string[][] = [];
    vi.stubGlobal("fetch", async (_: string, init: RequestInit) => { commands.push(JSON.parse(String(init.body)) as string[]); return Response.json({ result: "OK" }); });
    expect(getFacilitator()).toBeDefined();
    await paymentStore().claim("mainnet:x", 172_800);
    await paymentStore().claim("x", 60);
    expect(commands.map((command) => command.at(-1))).toEqual([String(PAY_KEEP.mainnetClaim), "60"]);
    expect(PAY_KEEP.mainnetClaim).toBeGreaterThan(PAY_KEEP.qrRecord + 86_400);
  });
});
