import { afterEach, describe, expect, it, vi } from "vitest";
import {
  agentFromKeypair,
  bytesToBase64,
  createFacilitator,
  createPaywall,
  createPq402Client,
  decodeHeaderJson,
  deriveMlDsa44Keypair,
  deriveMlDsa65Keypair,
  nextPaywall,
  PaymentLimitError,
  type PaymentPayload,
  type PaymentRequired,
  type SignedDeliveryReceipt,
} from "../src/index.js";
import { base58Encode } from "../src/base58.js";
import { FakeRpc } from "./fake-rpc.js";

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

  it("refuses an amount that would wrap around u64", async () => {
    const server = shop({ amount: "18446744073709551617" });
    await expect(
      createPq402Client({ keys: { agent }, fetch: server.fetch, maxLamports: 2n ** 70n }).fetch("https://x.test/"),
    ).rejects.toThrow(/u64/);
    expect(server.paid()).toBe(0);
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
