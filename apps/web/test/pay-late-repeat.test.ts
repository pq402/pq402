import { bytesToBase64, NETWORK_MAINNET_BRIDGE, prepareBridgePayment, type PaymentPayload } from "@pq402xyz/sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MAINNET_TOOLS } from "../src/lib/agent-chat-rules";
import { forgetAvailability } from "../src/lib/agent-mainnet";
import { authorizationKey, buyer, byThemselves, MAINNET, newLink, ORIGIN, payWith, receiptKey, refuseSend, resetWorld, shop, signMainnet, stubRedis, world, type Signed } from "./pay-helpers";

vi.mock("../src/lib/facilitator", async () => (await import("./pay-world")).facilitatorDouble);
vi.mock("@/lib/facilitator", async () => (await import("./pay-world")).facilitatorDouble);
vi.mock("../src/lib/paid-snapshot", () => ({ snapshot: async () => ({ reading: 1 }) }));

const { GET, POST } = await import("../src/app/api/v1/paid/mainnet/solana-snapshot/route");
const SNAPSHOT = `${ORIGIN}${MAINNET_TOOLS.read_solana.path}`;
const statusFetch = (async () => Response.json({ receiptPublicKey: bytesToBase64(receiptKey.publicKey), modes: [NETWORK_MAINNET_BRIDGE], replayProtection: { ready: true } })) as typeof fetch;

type Answer = Record<string, unknown> & { status: number };
interface Purchase { signed: Signed; wire: Uint8Array; pay: (signed: Signed) => Promise<Answer> }
const atCheckout = async (): Promise<Purchase> => {
  const { id } = await newLink(MAINNET);
  const signed = await signMainnet(id);
  return { signed, wire: signed.wire, pay: (one) => payWith(id, one) };
};
const atAgentRoute = async (): Promise<Purchase> => {
  const payment = await prepareBridgePayment(SNAPSHOT, await GET(new Request(SNAPSHOT)), { wallet: buyer, authorizationKey, maxLamports: 10n ** 12n, fetch: statusFetch });
  return {
    signed: { paymentPayload: payment.payload, orderDigest: payment.terms.extra!.orderDigest as string }, wire: payment.signedTransaction,
    pay: async ({ paymentPayload, orderDigest }) => { const response = await POST(new Request(SNAPSHOT, { method: "POST", body: JSON.stringify({ paymentPayload, orderDigest }) })); return { ...((await response.json()) as object), status: response.status }; },
  };
};

/** The authorization is good for ten minutes. */
const elevenMinutesLater = () => { const now = Date.now.bind(Date); vi.spyOn(Date, "now").mockImplementation(() => now() + 11 * 60_000); };
const countLookups = () => { const seen = { lookups: 0 }; world.mainnet.down = (method) => { if (method === "getSignatureStatuses") seen.lookups += 1; return false; }; return seen; };
const withInner = (signed: Signed, change: object): Signed => ({ ...signed, paymentPayload: { ...signed.paymentPayload, payload: { ...signed.paymentPayload.payload, ...change } as PaymentPayload["payload"] } });

describe.each([["a checkout", atCheckout], ["the agent's route", atAgentRoute]])("a Mainnet payment asked about after its authorization expired, at %s", (_, buy) => {
  beforeEach(() => { resetWorld(); stubRedis(); vi.stubEnv("PQ402_AGENT_PAY_TO", shop); forgetAvailability(); });

  it("counts when PQ402's send was refused and the buyer's own landed in time", async () => {
    const { signed, wire, pay } = await buy();
    world.mainnet.onSend = () => refuseSend("insufficient lamports");
    expect(await pay(signed)).toMatchObject({ status: 402, error: "insufficient_funds", charged: false });
    world.mainnet.land(wire);
    elevenMinutesLater();
    const answer = await pay(signed);
    expect(answer).toMatchObject({ status: 200, ok: true, repeated: false });
    // One transfer, one receipt, however it is asked for.
    for (const again of [signed, byThemselves(signed)]) expect(await pay(again)).toMatchObject({ status: 200, repeated: true, receipt: answer.receipt });
    expect(world.mainnet.sent).toHaveLength(1);
  });

  it("counts when PQ402 never heard of it before", async () => {
    const { signed, wire, pay } = await buy();
    world.mainnet.land(wire);
    elevenMinutesLater();
    expect(await pay(signed)).toMatchObject({ status: 200, repeated: false });
    expect(world.mainnet.sent).toEqual([]);
  });

  it("is never sent when it hasn't landed", async () => {
    const { signed, pay } = await buy();
    elevenMinutesLater();
    for (let i = 0; i < 2; i += 1) expect(await pay(signed)).toMatchObject({ status: 402, error: "authorization_expired", charged: false });
    expect([world.mainnet.sent, world.mainnet.simulations]).toEqual([[], 0]);
  });

  it("doesn't count when it landed after the authorization expired, and isn't called free", async () => {
    const { signed, wire, pay } = await buy();
    elevenMinutesLater();
    world.mainnet.land(wire);
    expect(await pay(signed)).toMatchObject({ status: 402, error: "authorization_expired", charged: "unknown" });
  });

  it("stays unknown while Mainnet doesn't answer", async () => {
    const { signed, wire, pay } = await buy();
    world.mainnet.land(wire);
    elevenMinutesLater();
    world.mainnet.down = (method) => method === "getSignatureStatuses";
    expect(await pay(signed)).toMatchObject({ status: 503, error: "mainnet_unavailable", charged: "unknown" });
    world.mainnet.down = null;
    expect(await pay(signed)).toMatchObject({ status: 200 });
  });

  it.each<[string, () => void]>([
    ["is behind", () => { world.mainnet.behind = 20 * 60_000; }],
    ["is behind another one that isn't", () => { world.mainnet.lag = 3_000; }],
    ["can't say how far it is", () => { world.mainnet.down = (method) => method === "getAccountInfo"; }],
  ])("isn't called free by a server that doesn't know the transfer and %s", async (_name, stale) => {
    const { signed, wire, pay } = await buy();
    const landedAt = Math.floor(Date.now() / 1000);
    elevenMinutesLater();
    stale();
    expect(await pay(signed)).toMatchObject({ status: 402, error: "authorization_expired", charged: "unknown" });
    Object.assign(world.mainnet, { behind: 0, lag: 0, down: null });
    world.mainnet.land(wire, { blockTime: landedAt });
    expect(await pay(signed)).toMatchObject({ status: 200 });
    expect(world.mainnet.sent).toEqual([]);
  });

  it("is still called free by servers a few slots apart, and the chain's clock is read once for many requests", async () => {
    const { signed, pay } = await buy();
    elevenMinutesLater();
    Object.assign(world.mainnet, { behind: 15_000, lag: 5 });
    let clocks = 0;
    world.mainnet.down = (method) => { if (method === "getAccountInfo") clocks += 1; return false; };
    for (const answer of await Promise.all([pay(signed), pay(signed), pay(signed)])) expect(answer).toMatchObject({ error: "authorization_expired", charged: false });
    expect(clocks).toBe(1);
  });

  it("causes no lookup of its own with a forged authorization or another transaction", async () => {
    const { signed, wire, pay } = await buy();
    const { authorization } = signed.paymentPayload.payload as unknown as { authorization: { fields: object } };
    const changed = wire.slice(); changed[changed.length - 1]! ^= 1;
    elevenMinutesLater();
    for (const change of [{ authorization: { ...authorization, fields: { ...authorization.fields, amount: "1" } } }, { signedTransaction: bytesToBase64(changed) }]) {
      const seen = countLookups();
      expect(await pay(withInner(signed, change))).toMatchObject({ status: 402, charged: false });
      // The one that every refused Mainnet payment gets, to tell whether it may be called free.
      expect(seen.lookups).toBe(1);
    }
    expect(world.mainnet.sent).toEqual([]);
  });
});
