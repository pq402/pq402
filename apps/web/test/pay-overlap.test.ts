import { beforeEach, describe, expect, it, vi } from "vitest";
import { payKeys } from "../src/lib/pay-store";
import { bearer, call, edgenetId, fastTimers, MAINNET, newLink, newSession, payWith, PRODUCT, refuseSend, resetWorld, signEdgenet, signMainnet, stubRedis, world, type FakeRedis, type Signed } from "./pay-helpers";

vi.mock("../src/lib/facilitator", async () => (await import("./pay-world")).facilitatorDouble);
vi.mock("@/lib/facilitator", async () => (await import("./pay-world")).facilitatorDouble);

const gate = () => { let open!: () => void; const opened = new Promise<void>((resolve) => { open = resolve; }); return { open, opened }; };

describe.each([["Mainnet", MAINNET, "mainnet"], ["the test network", PRODUCT, "edgenet"]] as const)("two requests with one signed payment at a checkout, on %s", (_name, terms, chain) => {
  let redis: FakeRedis;
  beforeEach(() => { resetWorld(); redis = stubRedis(); });
  const sign = async (id: string): Promise<Signed & { transaction: string }> => { if (chain === "mainnet") return signMainnet(id); const signed = await signEdgenet(id); return { ...signed, transaction: edgenetId(signed) }; };
  const sent = () => world[chain].sent;
  const landLast = () => { const found = JSON.parse(redis.data.get(payKeys.attempt(sent()[0]!))!) as { wire: string }; world[chain].land(new Uint8Array(Buffer.from(found.wire, "base64"))); };

  /** Holds the nth call of `method` until `opened`, and then lets it fail or answers it with `instead`. */
  const hold = (method: string, nth: number, opened: Promise<void>, instead?: unknown) => {
    const reached = gate();
    let calls = 0;
    const { fetch } = world[chain];
    const held: typeof fetch = async (url, init) => {
      if ((JSON.parse(String(init!.body)) as { method: string }).method !== method || ++calls !== nth) return fetch(url, init);
      reached.open();
      await opened;
      if (instead === undefined) throw new Error("timeout");
      return Response.json({ jsonrpc: "2.0", id: 1, result: instead });
    };
    const rpc = chain === "mainnet" ? world.facilitator.mainnetRpc! : world.facilitator.rpc;
    (rpc as unknown as { fetchImpl: typeof fetch }).fetchImpl = held;
    return reached.opened;
  };

  it("doesn't call it free when the other one has sent it and this one's lookup fails", async () => {
    const { id } = await newLink(terms);
    const payment = await sign(id);
    const failNow = gate(), wasSent = gate();
    world[chain].onSend = () => { wasSent.open(); };
    const reached = hold("getSignatureStatuses", 1, failNow.opened);
    const second = payWith(id, payment);
    await reached;
    const first = payWith(id, payment);
    await wasSent.opened;
    failNow.open();
    expect(await second).toMatchObject({ status: 503, error: `${chain}_unavailable`, charged: "unknown" });
    landLast();
    expect(await first).toMatchObject({ status: 200 });
    expect(await payWith(id, payment)).toMatchObject({ status: 200, repeated: true });
    expect(new Set(sent())).toEqual(new Set([payment.transaction]));
  });

  it("doesn't call it free when the other one has sent it and this one is refused for another reason", async () => {
    const { id } = await newLink(terms);
    const payment = await sign(id);
    const answerNow = gate(), wasSent = gate();
    world[chain].onSend = () => { wasSent.open(); };
    // A server that takes the blockhash for expired.
    const reached = hold("isBlockhashValid", 1, answerNow.opened, { context: { slot: 1 }, value: false });
    const second = payWith(id, payment);
    await reached;
    const first = payWith(id, payment);
    await wasSent.opened;
    answerNow.open();
    expect(await second).toMatchObject({ status: 409, error: "payment_expired", charged: "unknown" });
    landLast();
    expect(await first).toMatchObject({ status: 200 });
  });

  it("never sends it once the other one was told that it is free", async () => {
    const { id } = await newLink(terms);
    const payment = await sign(id);
    const goOn = gate();
    // The first request has made all its checks and is about to write the payment down.
    const reached = hold("getBlockHeight", 1, goOn.opened, 1_000);
    const first = payWith(id, payment);
    await reached;
    const blockhashes = world[chain].blockhashes;
    world[chain].blockhashes = new Map();
    expect(await payWith(id, payment)).toMatchObject({ status: 409, error: "payment_expired", charged: false });
    world[chain].blockhashes = blockhashes;
    goOn.open();
    expect(await first).toMatchObject({ status: 402, error: "payment_refused", charged: false });
    expect(await payWith(id, payment)).toMatchObject({ status: 402, error: "payment_refused", charged: false });
    expect(sent()).toEqual([]);
  });

  it("leaves a session free for a new payment after a refusal", async () => {
    const { id } = await newSession(terms);
    const payment = await sign(id);
    const blockhashes = world[chain].blockhashes;
    world[chain].blockhashes = new Map();
    for (let i = 0; i < 2; i += 1) expect(await payWith(id, payment)).toMatchObject({ error: "payment_expired", charged: false });
    world[chain].blockhashes = blockhashes;
    expect(redis.ttl.get(payKeys.refused(payment.transaction))).toBe(3_600);
    expect(await payWith(id, await sign(id))).toMatchObject({ status: 200 });
    expect(sent()).toHaveLength(1);
  });

  it.each(["one that waits", "one that is under way already"])("lets the same payment through once a paused link is active again, but not %s", async (kind) => {
    const { id, token } = await newLink(terms);
    const payment = await sign(id);
    const change = async (status: string) => expect((await call("POST", `/pay/links/${id}`, { status }, bearer(token))).status).toBe(200);
    const goOn = gate();
    const under = kind !== "one that waits";
    const reached = under ? hold("getBlockHeight", 1, goOn.opened, 1_000) : null;
    const first = under ? payWith(id, payment) : null;
    await reached;
    await change("paused");
    // It keeps its own reason, however often it is asked.
    for (let i = 0; i < 2; i += 1) expect(await payWith(id, payment)).toMatchObject({ status: 410, error: "link_paused", charged: false });
    await change("active");
    goOn.open();
    if (first) {
      expect(await first).toMatchObject({ status: 402, error: "payment_refused", charged: false });
      expect(sent()).toEqual([]);
    } else {
      expect(await payWith(id, payment)).toMatchObject({ status: 200 });
      expect(sent()).toHaveLength(1);
    }
  });

  it("lets a payment through that had to wait for another one", async () => {
    const { id } = await newSession(terms);
    const [other, payment] = [await sign(id), await sign(id)];
    fastTimers();
    world[chain].onSend = () => undefined;
    expect(await payWith(id, other)).toMatchObject({ charged: "unknown" });
    expect(await payWith(id, payment)).toMatchObject({ status: 409, error: "payment_processing", charged: false });
    world[chain].height += 1_000;
    for (const hash of world[chain].blockhashes.keys()) world[chain].blockhashes.set(hash, world[chain].height + 150);
    expect(await payWith(id, other)).toMatchObject({ error: "payment_expired", charged: false });
    world[chain].onSend = null;
    expect(await payWith(id, payment)).toMatchObject({ status: 200 });
  });

  it("goes on with the identical request after an outage in which nothing was sent", async () => {
    const { id } = await newLink(terms);
    const payment = await sign(id);
    const now = gate();
    void hold("getSignatureStatuses", 1, now.opened);
    now.open();
    expect(await payWith(id, payment)).toMatchObject({ status: 503, charged: "unknown" });
    expect(sent()).toEqual([]);
    expect(await payWith(id, payment)).toMatchObject({ status: 200, repeated: false });
    expect(sent()).toHaveLength(1);
  });

  it("can't tell when the refusal can't be written down", async () => {
    const { id } = await newLink(terms);
    const payment = await sign(id);
    world[chain].blockhashes = new Map();
    redis.fail = ([name]) => name === "EVAL";
    expect(await payWith(id, payment)).toMatchObject({ status: 503, error: "pay_store_unavailable", charged: "unknown" });
    redis.fail = null;
    expect(await payWith(id, payment)).toMatchObject({ error: "payment_expired", charged: false });
  });

  it("still calls it free when the network refused it, also when asked again", async () => {
    const { id } = await newSession(terms);
    const payment = await sign(id);
    world[chain].onSend = () => refuseSend("Transaction simulation failed: insufficient lamports");
    for (let i = 0; i < 2; i += 1) expect(await payWith(id, payment)).toMatchObject({ status: 402, error: "insufficient_funds", charged: false });
    world[chain].onSend = null;
    expect(await payWith(id, await sign(id))).toMatchObject({ status: 200 });
  });

  it("doesn't let a request with the wrong order stop the payment, or call it free once it is sent", async () => {
    const { id } = await newSession(terms);
    const payment = await sign(id);
    const wrong = { ...payment, orderDigest: "0".repeat(64) };
    expect(await payWith(id, wrong)).toMatchObject({ error: "order_expired", charged: false });
    fastTimers();
    world[chain].onSend = () => undefined;
    expect(await payWith(id, payment)).toMatchObject({ status: 503, error: "payment_processing", charged: "unknown" });
    expect((await payWith(id, wrong)).charged).toBe("unknown");
    // The session isn't held for good.
    world[chain].height += 1_000;
    for (let i = 0; i < 2; i += 1) expect(await payWith(id, payment)).toMatchObject({ status: 402, error: "payment_expired", charged: false });
    expect(JSON.parse(redis.data.get(payKeys.checkout(id))!)).toMatchObject({ live: null });
  });
});

it("still delivers a Mainnet transfer that landed after it was refused here", async () => {
  resetWorld(); stubRedis();
  const { id } = await newLink(MAINNET);
  const payment = await signMainnet(id);
  const { blockhashes } = world.mainnet;
  world.mainnet.blockhashes = new Map();
  expect(await payWith(id, payment)).toMatchObject({ error: "payment_expired", charged: false });
  world.mainnet.blockhashes = blockhashes;
  world.mainnet.land(payment.wire);
  expect(await payWith(id, payment)).toMatchObject({ status: 200, repeated: false });
  expect(world.mainnet.sent).toEqual([]);
});
