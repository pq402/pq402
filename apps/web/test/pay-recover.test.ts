import {
  createFacilitator, deriveMlDsa65Keypair, MemoryPaymentStore, recoverReceipt, signBridgeAuthorization, type FacilitatorRequest, type PaymentRequirements, type RecoverResult, type SignedBridgeAuthorization,
} from "@pq402xyz/sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { payKeys } from "../src/lib/pay-store";
import { agent, buyer, byThemselves, call, edgenetId, MAINNET, newLink, newSession, partner, payWith, PRODUCT, receiptKey, refuseSend, resetWorld, shop, signEdgenet, signMainnet, stubRedis, world, type FakeRedis, type Signed } from "./pay-helpers";
import { POST } from "../src/app/api/v1/settle/recover/route";

vi.mock("../src/lib/facilitator", async () => (await import("./pay-world")).facilitatorDouble);
vi.mock("@/lib/facilitator", async () => (await import("./pay-world")).facilitatorDouble);

const post = (body: string, ip = "203.0.113.1") => POST(new Request("https://pq402.com/api/v1/settle/recover", { method: "POST", body, headers: { "x-forwarded-for": ip } }));
/** What `recoverReceipt` of the SDK sends: the signed payment and its terms. */
const requestOf = ({ paymentPayload }: Signed): FacilitatorRequest => ({ x402Version: 2, paymentPayload, paymentRequirements: paymentPayload.accepted });
const recover = async (request: FacilitatorRequest) => {
  const response = await post(JSON.stringify(request));
  return { status: response.status, body: (await response.json()) as RecoverResult & { receipt?: unknown; errorReason?: string } };
};
const NOTHING = { status: 404, body: { recovered: false, errorReason: "receipt_not_found" } };
const idOf = (signed: Signed) => (signed.paymentPayload.payload.mode === "solana-mainnet-bridge" ? (signed.paymentPayload.payload as { transaction: string }).transaction : edgenetId(signed));

const networks = [
  { name: "Edgenet", product: PRODUCT, sign: signEdgenet as (id: string, extras?: object) => Promise<Signed>, chain: () => world.edgenet },
  { name: "Mainnet", product: MAINNET, sign: signMainnet as (id: string, extras?: object) => Promise<Signed>, chain: () => world.mainnet },
];

describe.each(["memory", "Redis"])("recovering a checkout's receipt with %s", (kind) => {
  let redis: FakeRedis | null;
  beforeEach(() => {
    resetWorld();
    redis = kind === "Redis" ? stubRedis() : null;
    // The facilitator and the checkouts share their claims, as on the site.
    class Shared extends MemoryPaymentStore {
      override async claimHolder(id: string) { return redis?.data.get(payKeys.claim(id)) ?? super.claimHolder(id); }
      override async claim(id: string, seconds: number, holder?: string) { return !redis?.data.has(payKeys.claim(id)) && super.claim(id, seconds, holder); }
    }
    world.payments = new Shared();
    const { keys, rpc, mainnetRpc } = world.facilitator;
    world.facilitator = createFacilitator({ keys, rpc, mainnetRpc: mainnetRpc!, store: world.payments, autoAirdrop: false });
  });

  // As on the site, where Mainnet needs the shared store.
  describe.each(networks.filter(({ product }) => kind === "Redis" || product === PRODUCT))("on $name", ({ product, sign, chain }) => {
    it("returns the receipt that the lost answer had, to the SDK too", async () => {
      for (const make of [newLink, newSession]) {
        const { id } = await make(product);
        const signed = await sign(id);
        expect(await recover(requestOf(signed))).toMatchObject(NOTHING);
        const paid = await payWith(id, signed);
        expect(paid.status, paid.message).toBe(200);
        const found = await recover(requestOf(signed));
        expect(found).toEqual({ status: 200, body: { recovered: true, reissued: false, receipt: paid.receipt, transaction: idOf(signed), network: product.network } });
        const { paymentPayload: payload } = signed;
        const viaSdk = await recoverReceipt(
          { url: payload.resource!.url, payload, terms: payload.accepted, payer: paid.receipt.fields.payer, transaction: idOf(signed), receiptKey: receiptKey.publicKey, api: "https://pq402.com/api/v1" },
          { fetch: (async (_url, init) => post(String(init!.body))) as typeof fetch },
        );
        expect(viaSdk).toEqual({ receipt: paid.receipt, reissued: false, reason: null });
      }
    });

    it("hands out the receipt alone, and changes, sends and delivers nothing", async () => {
      const { id } = await newLink({ ...product, title: "Secret title", redirectUrl: "https://shop.example.com/thanks", customerFields: { email: "required" }, promoCodes: [{ code: "PROMOTEN2026", percentBps: 1_000 }], splits: [{ payTo: shop, bps: 7_000 }, { payTo: partner, bps: 3_000 }] });
      const signed = await sign(id, { promoCode: "PROMOTEN2026", customer: { email: "buyer@example.com" } });
      const paid = await payWith(id, signed);
      expect(paid.status, paid.message).toBe(200);
      const before = JSON.stringify([redis && [...redis.data], redis && [...redis.sets].map(([key, set]) => [key, [...set]]), chain().sent]);
      const found = await recover(requestOf(signed));
      expect(Object.keys(found.body).sort()).toEqual(["network", "receipt", "recovered", "reissued", "transaction"]);
      expect(found.body.receipt).toEqual(paid.receipt);
      for (const secret of ["Secret title", "buyer@example.com", "thanks", "PROMOTEN2026", "Widget", String(paid.customerSalt)]) expect(JSON.stringify(found.body)).not.toContain(secret);
      expect(JSON.stringify([redis && [...redis.data], redis && [...redis.sets].map(([key, set]) => [key, [...set]]), chain().sent])).toBe(before);
      // Still used up everywhere else.
      expect(await world.facilitator.settle(requestOf(signed))).toMatchObject({ success: false, errorReason: "transaction_replayed" });
      const other = await newLink(product);
      expect(await payWith(other.id, { paymentPayload: signed.paymentPayload })).not.toMatchObject({ status: 200 });
    });

    it("answers any other term as if nothing had been paid", async () => {
      const { id } = await newLink(product);
      const signed = await sign(id);
      const unknown = await recover(requestOf(signed));
      expect(unknown).toMatchObject(NOTHING);
      expect((await payWith(id, signed)).status).toBe(200);
      const change = async (edit: (terms: PaymentRequirements, request: FacilitatorRequest) => void) => {
        const request = structuredClone(requestOf(signed));
        edit(request.paymentRequirements, request);
        request.paymentPayload.accepted = request.paymentRequirements;
        return recover(request);
      };
      const refused = [
        await change((terms) => { terms.amount = "1999999"; }),
        await change((terms) => { terms.asset = "lamports"; }),
        await change((terms) => { terms.extra = { ...terms.extra, orderDigest: "ab".repeat(32) }; }),
        await change((terms) => { delete terms.extra!.orderDigest; }),
        await change((_, request) => { request.paymentPayload.resource = { url: "https://pq402.com/api/v1/pay/pl_1111111111111111" }; }),
        await change((_, request) => { delete request.paymentPayload.resource; }),
      ];
      for (const { status, body } of refused) {
        expect(body).not.toHaveProperty("receipt");
        expect(status === 404 ? { status, body } : status).toEqual(status === 404 ? unknown : 400);
      }
      if (product === PRODUCT) expect(refused.map(({ status }) => status)).toEqual([404, 404, 404, 404, 404, 404]);
      expect((await recover(requestOf(signed))).status).toBe(200);
    });

    it("says that a payment on its way isn't known yet, and only to its payer", async () => {
      const { id } = await newLink(product);
      const signed = await sign(id);
      let release = () => {};
      chain().onSend = () => { chain().down = (method) => method !== "getGenesisHash"; release(); };
      const paying = payWith(id, signed);
      await new Promise<void>((resolve) => { release = resolve; });
      const early = await recover(requestOf(signed));
      expect(early).toMatchObject({ status: 503, body: { recovered: false, errorReason: "settlement_unknown", transaction: idOf(signed) } });
      const other = structuredClone(requestOf(signed));
      other.paymentPayload.resource = { url: "https://pq402.com/api/v1/pay/pl_1111111111111111" };
      const refused = await recover(other);
      // The Mainnet authorization names the URL itself.
      expect(refused).toMatchObject(product === PRODUCT ? NOTHING : { status: 400, body: { errorReason: "resource_mismatch" } });
      expect((await paying).charged).toBe("unknown");
      chain().onSend = null; chain().down = null;
      const paid = await payWith(id, signed);
      expect(paid.status, paid.message).toBe(200);
      expect((await recover(requestOf(signed))).body.receipt).toEqual(paid.receipt);
    });

    it("gives one receipt or none while the payment is settled by several requests", async () => {
      const { id } = await newSession(product);
      const signed = await sign(id);
      const asking = Array.from({ length: 12 }, async (_, i) => { for (let n = 0; n < i * 4; n += 1) await new Promise(setImmediate); return recover(requestOf(signed)); });
      const [answers, ...paid] = await Promise.all([Promise.all(asking), payWith(id, signed), payWith(id, signed), payWith(id, signed)]);
      const receipt = paid.find(({ status }) => status === 200)!.receipt;
      for (const { status, body } of answers) {
        expect([200, 404, 503]).toContain(status);
        if (status === 200) expect(body.receipt).toEqual(receipt);
      }
      expect((await recover(requestOf(signed))).body.receipt).toEqual(receipt);
      expect(new Set(chain().sent).size).toBe(1);
    });

    it("answers a refused payment as if it had never been made", async () => {
      const { id } = await newLink(product);
      const signed = await sign(id);
      chain().onSend = () => refuseSend("Transaction simulation failed: insufficient lamports");
      expect(await payWith(id, signed)).toMatchObject({ status: 402, error: "insufficient_funds", charged: false });
      if (redis) expect(JSON.parse(redis.data.get(payKeys.attempt(idOf(signed)))!)).toMatchObject({ state: "dead" });
      expect(await recover(requestOf(signed))).toMatchObject(NOTHING);
    });

    it("refuses a receipt that isn't signed with its own key", async () => {
      const { id } = await newLink(product);
      const signed = await sign(id);
      await payWith(id, signed);
      const { keys, rpc, mainnetRpc } = world.facilitator;
      world.facilitator = createFacilitator({ keys: { ...keys, mldsa65: deriveMlDsa65Keypair(new Uint8Array(32).fill(77)) }, rpc, mainnetRpc: mainnetRpc!, store: world.payments, autoAirdrop: false });
      expect(await recover(requestOf(signed))).toMatchObject({ status: 410, body: { recovered: false, errorReason: "receipt_unreadable" } });
    });

    it.runIf(kind === "Redis")("says so when the store can't be read, never that nothing was paid", async () => {
      const { id } = await newLink(product);
      const signed = await sign(id);
      const paid = await payWith(id, signed);
      for (const part of ["pay:attempt:", "pay:receipt:"]) {
        redis!.fail = (command) => command.some((text) => text.includes(part));
        expect(await recover(requestOf(signed))).toMatchObject({ status: 503, body: { recovered: false, errorReason: "payment_store_unavailable" } });
      }
      // Without the order's digest, trouble with the receipt doesn't show that there is one.
      const stranger = structuredClone(requestOf(signed));
      stranger.paymentRequirements.extra = { ...stranger.paymentRequirements.extra, orderDigest: "ab".repeat(32) };
      if (product === PRODUCT) expect(await recover(stranger)).toMatchObject(NOTHING);
      redis!.fail = null;
      redis!.data.delete(payKeys.receipt(paid.receipt.hash));
      expect((await recover(requestOf(signed))).status).toBe(503);
    });
  });

  it.runIf(kind === "Redis")("needs the payer's own authorization on Mainnet, where the transaction is public", async () => {
    const { id } = await newLink(MAINNET);
    const signed = await signMainnet(id);
    expect((await payWith(id, signed)).status).toBe(200);
    const { fields } = (signed.paymentPayload.payload as { authorization: SignedBridgeAuthorization }).authorization;
    const forged = structuredClone(requestOf(signed));
    for (const nonce of [fields.nonce, "ab".repeat(16)]) {
      (forged.paymentPayload.payload as { authorization: SignedBridgeAuthorization }).authorization = signBridgeAuthorization({ ...fields, nonce }, deriveMlDsa65Keypair(new Uint8Array(32).fill(66)));
      const { status, body } = await recover(forged);
      expect([400, 404]).toContain(status);
      expect(JSON.stringify(body)).not.toContain(buyer.address);
      expect(body).not.toHaveProperty("receipt");
    }
  });

  it.runIf(kind === "Redis")("finds a transfer that the payer sent without PQ402", async () => {
    const { id } = await newLink(MAINNET);
    const signed = await signMainnet(id);
    world.mainnet.land(signed.wire);
    const paid = await payWith(id, byThemselves(signed));
    expect(paid.status, paid.message).toBe(200);
    expect((await recover(requestOf(signed))).body.receipt).toEqual(paid.receipt);
  });

  it("leaves ordinary payments as they were", async () => {
    const { id } = await newLink();
    const signed = await signEdgenet(id, {}, agent);
    const request = requestOf(signed);
    const settled = await world.facilitator.settle(request);
    expect(settled.success, settled.errorMessage).toBe(true);
    expect((await recover(request)).body).toEqual({ recovered: true, reissued: false, receipt: settled.receipt, transaction: settled.transaction, network: settled.network });
    expect(await call("GET", `/pay/receipts/${settled.receipt!.hash}`)).toMatchObject({ status: 404 });
  });
});
