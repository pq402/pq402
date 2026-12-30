import { afterEach, describe, expect, it, vi } from "vitest";
import {
  agentFromKeypair,
  bytesToBase64,
  createFacilitator,
  createPaymentPayload,
  createPaywall,
  createPq402Client,
  decodeHeaderJson,
  deriveMlDsa44Keypair,
  deriveMlDsa65Keypair,
  nextPaywall,
  PaymentLimitError,
  preparePayment,
  readTerms,
  selectRequirement,
  usableOffers,
  type PaymentPayload,
  type PaymentRequired,
  type PaymentRequirements,
  type SignedDeliveryReceipt,
} from "../src/index.js";
import { base58Encode } from "../src/base58.js";
import { FakeRpc } from "./fake-rpc.js";

it("waits 30 seconds for terms in a body, and no longer", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    let outcome = "waiting";
    readTerms(new Response(new ReadableStream(), { status: 402 })).catch((error: Error) => (outcome = error.name));
    await vi.advanceTimersByTimeAsync(29_999);
    expect(outcome).toBe("waiting");
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome).toBe("TimeoutError");
  } finally {
    vi.useRealTimers();
  }
});

const fill = (n: number) => new Uint8Array(32).fill(n);
const keypair = deriveMlDsa44Keypair(fill(1));
const signer = agentFromKeypair(keypair);
const agent = agentFromKeypair(deriveMlDsa44Keypair(fill(3)));
const facilitator = () =>
  createFacilitator({
    keys: { mldsa44: { ...signer, keypair }, mldsa65: deriveMlDsa65Keypair(fill(2)), ephemeral: false },
    rpc: new FakeRpc(),
    autoAirdrop: false,
  });

/** A server that asks for `terms` and records whether anyone tried to pay. */
function shop(terms: { amount?: string; asset?: string }) {
  let paid = 0;
  const required: PaymentRequired = {
    x402Version: 2,
    resource: { url: "https://x.test/" },
    accepts: [
      {
        scheme: "exact",
        network: "solana-edgenet-pq",
        amount: "1000",
        asset: "SOL",
        payTo: base58Encode(fill(7)),
        maxTimeoutSeconds: 60,
        extra: {
          feePayer: base58Encode(signer.address),
          feePayerPublicKey: bytesToBase64(signer.publicKey),
          feePayerBump: signer.bump,
          recentBlockhash: base58Encode(fill(5)),
        },
        ...terms,
      },
    ],
  };
  const fetchImpl: typeof fetch = async (_input, init) => {
    if (new Headers(init?.headers).has("PAYMENT-SIGNATURE")) {
      paid += 1;
      return Response.json({ ok: true });
    }
    return Response.json(required, { status: 402 });
  };
  return { fetch: fetchImpl, paid: () => paid };
}

describe("client spending limit", () => {
  it("pays up to the limit and refuses one lamport more, before signing", async () => {
    const atLimit = shop({ amount: "10000000" });
    await createPq402Client({ keys: { agent }, fetch: atLimit.fetch }).fetch("https://x.test/");
    expect(atLimit.paid()).toBe(1);

    const over = shop({ amount: "10000001" });
    const error = await createPq402Client({ keys: { agent }, fetch: over.fetch })
      .fetch("https://x.test/")
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PaymentLimitError);
    expect(error).toMatchObject({ amount: 10_000_001n, maxLamports: 10_000_000n });
    expect(over.paid()).toBe(0);
  });

  it("honours a custom limit", async () => {
    const raised = shop({ amount: "50000000" });
    await createPq402Client({ keys: { agent }, fetch: raised.fetch, maxLamports: 50_000_000n }).fetch("https://x.test/");
    expect(raised.paid()).toBe(1);

    const none = shop({ amount: "1" });
    await expect(
      createPq402Client({ keys: { agent }, fetch: none.fetch, maxLamports: 0n }).fetch("https://x.test/"),
    ).rejects.toThrow(PaymentLimitError);
  });

  it.each([{ amount: "-5" }, { amount: "1.5" }, { amount: "0x10" }, { amount: "" }, { asset: "USDC" }])(
    "refuses terms it cannot price: %o",
    async (terms) => {
      const server = shop(terms);
      await expect(
        createPq402Client({ keys: { agent }, fetch: server.fetch }).fetch("https://x.test/"),
      ).rejects.toThrow();
      expect(server.paid()).toBe(0);
    },
  );

  it.each([Number(undefined), "abc"])("refuses when the limit is %s, which isn't a number", async (limit) => {
    const maxLamports = limit as unknown as bigint;
    const server = shop({ amount: "5000000000" });
    await expect(createPq402Client({ keys: { agent }, fetch: server.fetch, maxLamports }).fetch("https://x.test/")).rejects.toThrow(PaymentLimitError);
    expect(server.paid()).toBe(0);
    const answer = await server.fetch("https://x.test/");
    await expect(preparePayment("https://x.test/", answer, { signer: agent, maxLamports, fetch: server.fetch })).rejects.toThrow(PaymentLimitError);
    expect(server.paid()).toBe(0);
  });

  it("refuses an amount that would wrap around u64", async () => {
    const server = shop({ amount: "18446744073709551617" });
    await expect(
      createPq402Client({ keys: { agent }, fetch: server.fetch, maxLamports: 2n ** 70n }).fetch("https://x.test/"),
    ).rejects.toThrow(/u64/);
    expect(server.paid()).toBe(0);
  });
});

describe("a lost answer to the paid request", () => {
  /** Settles on a fake chain, then loses the answer. */
  const losing = (lose: () => never) => {
    const rpc = new FakeRpc();
    const paywall = createPaywall({
      priceLamports: 1000,
      payTo: base58Encode(fill(7)),
      rpc,
      facilitator: createFacilitator({ keys: { mldsa44: { ...signer, keypair }, mldsa65: deriveMlDsa65Keypair(fill(2)), ephemeral: false }, rpc, autoAirdrop: false }),
    });
    const fetchImpl = (async (input, init) => {
      const answer = await paywall(new Request(input, init), () => new Response("report"));
      if (answer.status === 200) lose();
      return answer;
    }) as typeof fetch;
    return { rpc, fetch: fetchImpl };
  };

  it.each([new TypeError("fetch failed"), new DOMException("The operation timed out", "TimeoutError")])("names the transaction and keeps the cause: %s", async (cause) => {
    const server = losing(() => {
      throw cause;
    });
    const error = (await createPq402Client({ keys: { agent }, fetch: server.fetch }).fetch("https://x.test/").catch((reason: unknown) => reason)) as Error;
    expect(server.rpc.sent).toHaveLength(1);
    expect(error.message).toMatch(/^The payment may have gone through\. Look up [0-9a-f]{64} before paying again: /);
    expect(error).toMatchObject({ paid: "unknown" });
    expect(error.message).toContain([...server.rpc.landed][0]);
    expect(error.message).toContain(cause.message);
    expect(error.cause).toBe(cause);
    expect(error.name).toBe(cause.name);
  });

  it.each(["init", "Request"])("signs nothing if the signal of the %s is aborted before that", async (where) => {
    const server = losing(() => {
      throw new Error("not reached");
    });
    const { signal, abort } = ((controller) => ({ signal: controller.signal, abort: () => controller.abort() }))(new AbortController());
    const sent: string[] = [];
    const client = createPq402Client({
      keys: { agent },
      beforeEdgenetSign: abort,
      fetch: (input, init) => {
        sent.push(init?.method ?? "GET");
        return server.fetch(input instanceof Request ? input.url : input, { ...init, signal: undefined });
      },
    });
    const request = where === "init" ? client.fetch("https://x.test/", { signal }) : client.fetch(new Request("https://x.test/", { signal }));
    await expect(request).rejects.toMatchObject({ name: "AbortError", message: expect.not.stringContaining("may have gone through") as string });
    expect(sent).toEqual(["GET"]);
    expect(server.rpc.sent).toHaveLength(0);
  });

  it("leaves an error of the first request alone", async () => {
    const cause = new TypeError("fetch failed");
    const client = createPq402Client({ keys: { agent }, fetch: () => Promise.reject(cause) });
    await expect(client.fetch("https://x.test/")).rejects.toBe(cause);
  });
});

describe("paywall setup", () => {
  afterEach(() => vi.unstubAllEnvs());
  const facilitatorUrl = "https://facilitator.test/api/v1";

  it("will not start against a hosted facilitator without a seller address", () => {
    vi.stubEnv("PQ402_PAY_TO", "");
    expect(() => createPaywall({ priceLamports: 1000, facilitatorUrl })).toThrow(/payTo is required/);
    expect(() => createPaywall({ priceLamports: 1000, facilitatorUrl, payTo: base58Encode(fill(7)) })).not.toThrow();
    vi.stubEnv("PQ402_PAY_TO", base58Encode(fill(7)));
    expect(() => createPaywall({ priceLamports: 1000, facilitatorUrl })).not.toThrow();
  });

  it.each([0, -1, 1.5, "abc", "", 2n ** 64n])("rejects the price %s", (priceLamports) => {
    expect(() => createPaywall({ priceLamports, facilitator: facilitator() })).toThrow(/priceLamports/);
  });
});

it("a receipt names the resource that was served, not the one the payer wrote", async () => {
  const handler = nextPaywall(() => Response.json({ ok: true }), { priceLamports: 1000, facilitator: facilitator() });
  const client = createPq402Client({
    keys: { agent },
    fetch: (input, init) => {
      if (!init?.body) return handler(new Request(input, init));
      const body = JSON.parse(String(init.body)) as { paymentPayload: PaymentPayload };
      body.paymentPayload.resource = { url: "https://elsewhere.test/expensive" };
      return handler(new Request(input, { ...init, body: JSON.stringify(body) }));
    },
  });
  const response = await client.fetch("https://shop.test/report");
  expect(response.status).toBe(200);
  const receipt = decodeHeaderJson<SignedDeliveryReceipt>(response.headers.get("X-PQ402-RECEIPT")!);
  expect(receipt.fields.resource).toBe("https://shop.test/report");
});

it("a payment that isn't confirmed in time tells the payer which transaction to look up", async () => {
  const rpc = new FakeRpc();
  rpc.confirmError = new Error("timed out");
  const slow = createFacilitator({
    keys: { mldsa44: { ...signer, keypair }, mldsa65: deriveMlDsa65Keypair(fill(2)), ephemeral: false },
    rpc,
    autoAirdrop: false,
  });
  const handler = nextPaywall(() => Response.json({ ok: true }), { priceLamports: 1000, facilitator: slow });
  const client = createPq402Client({ keys: { agent }, fetch: (input, init) => handler(new Request(input, init)) });
  const response = await client.fetch("https://shop.test/report");
  expect(response.status).toBe(402);
  expect(((await response.json()) as PaymentRequired).error).toBe("settlement_failed");
  expect(response.headers.get("X-PQ402-TRANSACTION")).toBe([...rpc.landed][0]);
});

describe("payment flows and asset transfer methods", () => {
  const UNKNOWN = [
    ...["escrow", "Authorization", "Upfront", "", null, 1, true, ["authorization"], {}].map((paymentFlow) => ({ paymentFlow })),
    ...["eip3009", "", null, 0, false, {}].map((assetTransferMethod) => ({ assetTransferMethod })),
    { paymentFlow: "authorization", assetTransferMethod: "permit2" },
    { paymentFlow: "upfront", assetTransferMethod: "permit2" },
  ];
  const message = /payment flow or asset transfer method/;
  const terms = async (extra: object = {}): Promise<PaymentRequired> => {
    const required = (await (await shop({}).fetch("https://x.test/")).json()) as PaymentRequired;
    Object.assign(required.accepts[0]!.extra!, extra);
    return required;
  };

  it("pays offers without the fields, or with a flow that it knows", async () => {
    for (const extra of [{}, { paymentFlow: "authorization" }, { paymentFlow: "upfront" }]) {
      const required = await terms(extra);
      expect(usableOffers(required.accepts)).toEqual(required.accepts);
      expect(selectRequirement(required)).toBe(required.accepts[0]);
      expect((await createPaymentPayload({ required, requirements: required.accepts[0]!, keys: { agent } })).accepted).toBe(required.accepts[0]);
    }
    const upfront = await terms({ paymentFlow: "upfront" });
    const send = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => (init ? Response.json({ ok: true }) : Response.json(upfront, { status: 402 })));
    expect((await createPq402Client({ keys: { agent }, fetch: send }).fetch("https://x.test/")).status).toBe(200);
    expect(send).toHaveBeenCalledTimes(2);
    expect(usableOffers([])).toEqual([]);
  });

  it.each(UNKNOWN)("never signs, sends or funds a wallet for %j", async (extra) => {
    const required = await terms(extra);
    const beforeEdgenetSign = vi.fn();
    const calls = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json(required, { status: 402 }));
    expect(() => selectRequirement(required)).toThrow(message);
    await expect(createPaymentPayload({ required, requirements: required.accepts[0]!, keys: { agent }, beforeEdgenetSign })).rejects.toThrow(message);
    await expect(preparePayment("https://x.test/", Response.json(required, { status: 402 }), { fetch: calls, beforeEdgenetSign })).rejects.toThrow(message);
    expect(calls).not.toHaveBeenCalled();
    await expect(createPq402Client({ keys: { agent }, fetch: calls, beforeEdgenetSign }).fetch("https://x.test/")).rejects.toThrow(message);
    expect(calls).toHaveBeenCalledTimes(1);
    expect(beforeEdgenetSign).not.toHaveBeenCalled();
  });

  it("skips such an offer for one that it can pay, also with a preferred network", async () => {
    const required = await terms({ paymentFlow: "escrow" });
    const good = (await terms()).accepts[0]!;
    required.accepts.push(good);
    expect(selectRequirement(required)).toBe(good);
    expect(selectRequirement(required, "solana-edgenet-pq")).toBe(good);
  });

  it("keeps the server's order, whatever the flows are", async () => {
    const [upfront, bare, escrow, named] = await Promise.all([{ paymentFlow: "upfront" }, {}, { paymentFlow: "escrow" }, { paymentFlow: "authorization" }].map(async (extra) => (await terms(extra)).accepts[0]!));
    const usable = usableOffers([upfront!, bare!, escrow!, named!]);
    expect(usable).toHaveLength(3);
    [upfront, bare, named].forEach((offer, i) => expect(usable[i]).toBe(offer));
    expect(selectRequirement({ x402Version: 2, resource: { url: "x" }, accepts: [upfront!, bare!] })).toBe(upfront);
  });

  it("skips an empty item, whatever is next to it", async () => {
    const empty = null as unknown as PaymentRequirements;
    const [upfront, bare, escrow] = await Promise.all([{ paymentFlow: "upfront" }, {}, { paymentFlow: "escrow" }].map(async (extra) => (await terms(extra)).accepts[0]!));
    for (const offer of [upfront!, bare!]) {
      for (const accepts of [[offer, empty], [empty, offer]]) {
        expect(usableOffers(accepts)).toEqual([offer]);
        expect(selectRequirement({ x402Version: 2, resource: { url: "x" }, accepts })).toBe(offer);
      }
    }
    for (const accepts of [[empty], [escrow!, empty], [empty, escrow!]]) expect(() => usableOffers(accepts)).toThrow(message);
  });
});

describe("where a client will send a payment", () => {
  const pay = async (url: string, answer?: Partial<Response>) => {
    const server = shop({});
    const client = createPq402Client({
      keys: { agent },
      fetch: async (input, init) => Object.defineProperties(await server.fetch(input, init), Object.getOwnPropertyDescriptors(answer ?? {})),
    });
    const result = await client.fetch(url).then(() => "paid", (error: Error) => error.message);
    return { result, paid: server.paid() };
  };

  it("pays over https and on localhost", async () => {
    for (const url of ["https://x.test/", "http://localhost:3001/a", "http://127.0.0.1:3001/a", "http://[::1]:3001/a"]) {
      expect(await pay(url)).toEqual({ result: "paid", paid: 1 });
    }
  });

  it.each(["http://x.test/", "http://localhost.x.test/", "http://127.0.0.1.x.test/"])("refuses %s", async (url) => {
    expect(await pay(url)).toEqual({ result: expect.stringContaining("https"), paid: 0 });
  });

  it("refuses to follow a redirect to another seller", async () => {
    const { result, paid } = await pay("https://x.test/", { url: "https://y.test/", redirected: true });
    expect(result).toContain("https://y.test/");
    expect(paid).toBe(0);
  });
});
