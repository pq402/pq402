import { base64ToBytes, bytesToBase64, signBridgeAuthorization, type CheckoutOrder } from "@pq402xyz/sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { forgetBlockhash } from "../src/lib/pay-checkout";
import { sweep } from "../src/lib/pay-settle";
import { authorizationKey, bearer, buyer, byThemselves, call, MAINNET, newLink, newSession, otherBuyer, payWith, PRODUCT, resetWorld, signEdgenet, signMainnet, world, type Answer } from "./pay-helpers";

vi.mock("../src/lib/facilitator", async () => (await import("./pay-world")).facilitatorDouble);
vi.mock("@/lib/facilitator", async () => (await import("./pay-world")).facilitatorDouble);
beforeEach(() => resetWorld());

const scan = (qr: string, wallet = buyer) => call("POST", `/pay/qr/${qr}`, { account: wallet.address }) as Promise<Answer & { transaction: string }>;
const state = async (qr: string) => (await call("GET", `/pay/qr/${qr}/status`)).state;
const status = async (id: string) => (await call("GET", `/checkout/sessions/${id}`)).session.status;
async function show(id: string): Promise<string> {
  const terms = (await call("POST", `/pay/${id}`, {})).accepts[0]!;
  const order = terms.extra!.order as CheckoutOrder;
  const authorization = signBridgeAuthorization({
    payTo: order.payTo, amount: order.total, asset: order.asset, resource: `https://pq402.com/api/v1/pay/${id}`, nonce: bytesToBase64(crypto.getRandomValues(new Uint8Array(16))),
    expiresAt: new Date(Date.now() + 900_000).toISOString(), order: terms.extra!.orderDigest as string,
  }, authorizationKey);
  return (await call("POST", `/pay/${id}/qr`, { orderDigest: terms.extra!.orderDigest, authorization })).attemptId as string;
}
/** A stranger's transaction with the same reference address and memo, but without the buyer's signature. */
function copied(transaction: string): Uint8Array { const wire = base64ToBytes(transaction).slice(); wire.set(crypto.getRandomValues(new Uint8Array(64)), 1); return wire; }
/** Lists the newest first and keeps to the limit, as a real server does. */
function listLikeAServer(): void {
  const { fetch } = world.mainnet;
  world.facilitator.mainnetRpc!.call = (async (method: string, params: unknown[]) => {
    const { result } = (await (await fetch("", { body: JSON.stringify({ method, params }) })).json()) as { result: unknown };
    return method === "getSignaturesForAddress" ? (result as unknown[]).reverse().slice(0, (params[1] as { limit: number }).limit) : result;
  }) as never;
}

describe("strangers and QR codes", () => {
  it("doesn't take a stranger's failed transaction for the buyer's", async () => {
    const { id } = await newSession(MAINNET);
    const qr = await show(id);
    const { transaction } = await scan(qr);
    world.mainnet.land(copied(transaction), { err: { InstructionError: [0, "Custom"] } });
    expect([await state(qr), await status(id)]).toEqual(["waiting", "processing"]);
    expect(await scan(qr, otherBuyer)).toMatchObject({ status: 409, error: "qr_in_use" });
  });
  it("lets phones that never pay hold a session only five times", async () => {
    const { id } = await newSession(MAINNET);
    for (let i = 0; i < 5; i += 1) {
      expect((await scan(await show(id))).status).toBe(200);
      world.mainnet.height += 500;
      forgetBlockhash();
    }
    expect(await scan(await show(id))).toMatchObject({ status: 409, error: "qr_limit" });
    expect((await payWith(id, await signMainnet(id))).status).toBe(200);
  });
  it.each([20, 60])("finds the payment under %i later transactions with its reference", async (count) => {
    const { id } = await newSession(MAINNET);
    const qr = await show(id);
    const { transaction } = await scan(qr);
    world.mainnet.land(await buyer.signTransaction(base64ToBytes(transaction)));
    for (let i = 0; i < count; i += 1) world.mainnet.land(copied(transaction));
    listLikeAServer();
    expect([await state(qr), await status(id)]).toEqual(["paid", "paid"]);
  });
  it("still records a second transaction of one code, under many others with its reference", async () => {
    const { id, token } = await newSession(MAINNET);
    const qr = await show(id);
    const first = await scan(qr);
    world.mainnet.height += 200;
    forgetBlockhash();
    const second = await scan(qr);
    world.mainnet.land(await buyer.signTransaction(base64ToBytes(first.transaction)));
    expect(await state(qr)).toBe("paid");
    for (let i = 0; i < 60; i += 1) world.mainnet.land(copied(second.transaction));
    world.mainnet.land(await buyer.signTransaction(base64ToBytes(second.transaction)));
    listLikeAServer();
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 660_000);
    await sweep();
    const { payments } = await call("GET", "/pay/dashboard", undefined, bearer(token));
    expect(payments).toMatchObject([{ duplicate: true }, { duplicate: false }]);
  });
  it("keeps the session held when there are too many to check", async () => {
    const { id } = await newSession(MAINNET);
    const qr = await show(id);
    const { transaction } = await scan(qr);
    for (let i = 0; i < 50; i += 1) world.mainnet.land(copied(transaction));
    listLikeAServer();
    world.mainnet.height += 500;
    forgetBlockhash();
    expect([await state(qr), await status(id)]).toEqual(["processing", "processing"]);
  });
});

it("doesn't give out the salt of a commitment that covers the seller's order ID", async () => {
  const { id } = await newSession({ ...PRODUCT, orderId: "1042", customerFields: { email: "optional" } });
  const signed = await signEdgenet(id, { customer: { email: "buyer@example.com" } });
  const terms = await call("POST", `/pay/${id}`, { customer: { email: "buyer@example.com" } });
  expect(terms.accepts[0]!.extra).not.toHaveProperty("customerSalt");
  const paid = await payWith(id, signed);
  expect(paid.status).toBe(200);
  expect(paid).not.toHaveProperty("customerSalt");
});
it("never says that a payment which the payer sent cost nothing", async () => {
  const { id } = await newLink({ ...MAINNET, promoCodes: [{ code: "TEN", percentBps: 1_000 }] });
  const signed = await signMainnet(id, { promoCode: "TEN" });
  world.mainnet.land(signed.wire);
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 3_700_000);
  expect(await payWith(id, byThemselves(signed))).toMatchObject({ status: 410, error: "order_expired", charged: "unknown" });
});
it.each(["\u200D", "\u2800", "\u034F", "\uFE0F"])("refuses a name that nobody can see (%j)", async (merchantName) => {
  expect(await call("POST", "/pay/links", { ...PRODUCT, merchantName })).toMatchObject({ status: 400, error: "invalid_merchantName" });
});
