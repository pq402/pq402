import {
  base58Encode, bytesToBase64, createPaymentPayload, signBridgeAuthorization, type PaymentRequired, type PaymentRequirements, type SignedBridgeAuthorization,
} from "@pq402xyz/sdk";
import { beforeEach, expect, it, vi } from "vitest";
import { agent, authorizationKey, buyer, byThemselves, call, MAINNET, newLink, payWith, resetWorld, signMainnet, world, type Signed } from "./pay-helpers";

vi.mock("../src/lib/facilitator", async () => (await import("./pay-world")).facilitatorDouble);
vi.mock("@/lib/facilitator", async () => (await import("./pay-world")).facilitatorDouble);
beforeEach(resetWorld);

// docs/PROTOCOL.md, "Whether a payment may exceed the price": a checkout is stricter than the facilitator.
const more = (terms: PaymentRequirements) => String(BigInt(terms.amount) + 500n);
const utf8 = (text: string) => new TextEncoder().encode(text);
const u64 = (value: string) => { const bytes = new Uint8Array(8); new DataView(bytes.buffer).setBigUint64(0, BigInt(value), true); return bytes; };
/** The same transaction with other bytes of the same length in it, and no signature. */
function replaced(wire: Uint8Array, changes: Array<[Uint8Array, Uint8Array]>): Uint8Array {
  const copy = wire.slice().fill(0, 1, 65);
  for (const [from, to] of changes) {
    const at = Buffer.from(copy).indexOf(from);
    expect(at).toBeGreaterThan(65);
    copy.set(to, at);
  }
  return copy;
}

it("refuses more than the price on Edgenet before anything is sent", async () => {
  const { id } = await newLink();
  const answer = await call("GET", `/pay/${id}`);
  const terms = answer.accepts[0]!;
  const { orderDigest } = terms.extra!;
  // Without its order, which the client would compare with the amount.
  const requirements = { ...terms, extra: { ...terms.extra, order: undefined, orderDigest: undefined }, amount: more(terms) };
  const signed = await createPaymentPayload({ required: answer as unknown as PaymentRequired, requirements, keys: { agent } });
  expect(await payWith(id, { orderDigest: orderDigest as string, paymentPayload: { ...signed, accepted: terms } })).toMatchObject({ status: 402, error: "amount_mismatch", charged: false });
  expect(world.edgenet.sent).toEqual([]);
});

/** Signs for the price as a client does, then sends more, and authorizes it too if asked. */
async function signMore(id: string, authorizeMore: boolean): Promise<Signed & { wire: Uint8Array }> {
  const signed = await signMainnet(id);
  const { accepted } = signed.paymentPayload;
  const inner = signed.paymentPayload.payload as unknown as { authorization: SignedBridgeAuthorization };
  const authorization = authorizeMore ? signBridgeAuthorization({ ...inner.authorization.fields, amount: more(accepted) }, authorizationKey) : inner.authorization;
  const unsigned = replaced(signed.wire, [[u64(accepted.amount), u64(more(accepted))], [utf8(inner.authorization.hash), utf8(authorization.hash)]]);
  const wire = await buyer.signTransaction(unsigned);
  const payload = { ...inner, authorization, transaction: base58Encode(wire.subarray(1, 65)), signedTransaction: bytesToBase64(wire) };
  return { ...signed, wire, paymentPayload: { ...signed.paymentPayload, payload: payload as never } };
}

it("refuses more than the price on Mainnet before anything is sent", async () => {
  const { id } = await newLink(MAINNET);
  expect(await payWith(id, await signMore(id, false))).toMatchObject({ status: 402, error: "insufficient_amount", charged: false });
  expect(await payWith(id, await signMore(id, true))).toMatchObject({ status: 402, error: "amount_mismatch", charged: false });
  expect(world.mainnet.sent).toEqual([]);
});

it("takes a larger transfer that the buyer has already sent, and the receipt has what moved", async () => {
  const { id } = await newLink(MAINNET);
  const signed = await signMore(id, false);
  world.mainnet.land(signed.wire);
  const paid = await payWith(id, byThemselves(signed));
  expect(paid.status, paid.message).toBe(200);
  expect(BigInt(paid.receipt.fields.amount)).toBe(BigInt((paid.order as { total: string }).total) + 500n);
});
