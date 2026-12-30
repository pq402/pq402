import { describe, expect, it } from "vitest";
import {
  agentFromKeypair,
  createFacilitator,
  createPaymentPayload,
  createPq402Client,
  decodeHeaderJson,
  deriveMlDsa44Keypair,
  deriveMlDsa65Keypair,
  encodeHeaderJson,
  HEADER_PAYMENT_REQUIRED,
  HEADER_PAYMENT_RESPONSE,
  HEADER_PAYMENT_SIGNATURE,
  HEADER_PQ402_TRANSACTION,
  NETWORK_EDGENET_PQ,
  NETWORK_LOCAL_SIM,
  nextPaywall,
  RpcError,
  verifyDeliveryReceipt,
  withPq402Paywall,
  type FacilitatorOptions,
  type PaymentRequired,
} from "../src/index.js";
import { base58Encode } from "../src/base58.js";
import { FakeRpc } from "./fake-rpc.js";

function testFacilitator(options: FacilitatorOptions = {}) {
  return createFacilitator({
    keys: {
      ephemeral: false,
      mldsa44: {
        ...(() => {
          const keypair = deriveMlDsa44Keypair(new Uint8Array(32).fill(11));
          const agent = agentFromKeypair(keypair);
          return { ...agent, keypair };
        })(),
      },
      mldsa65: deriveMlDsa65Keypair(new Uint8Array(32).fill(12)),
    },
    rpc: new FakeRpc(),
    autoAirdrop: false,
    payTo: undefined,
    ...options,
  });
}

describe("facilitator verify and settle", () => {
  it.each([
    ["https://edgenet.solana.com", "https://edgenet.solana.com"],
    ["https://user:pass@rpc.example:8443/v2/path-part?api-key=query-part#hash-part", "https://rpc.example:8443"],
    ["http://localhost:8899/path-part", "http://localhost:8899"],
    ["not a url", ""],
  ])("names only the origin of its RPC server in the public status: %s", async (url, shown) => {
    const rpc = Object.assign(new FakeRpc(), { url });
    const status = await testFacilitator({ rpc }).getStatus();
    expect(status.rpcUrl).toBe(shown);
    expect(JSON.stringify(status)).not.toMatch(/user:pass|path-part|query-part|hash-part/);
    // A paywall on the same computer reads blockhashes from the simulator's whole address.
    expect((await testFacilitator({ rpc, network: NETWORK_LOCAL_SIM }).getStatus()).rpcUrl).toBe(url);
  });

  it("lists only the network it can settle", () => {
    const supported = testFacilitator().getSupported();
    expect(supported.origin).toBe("https://pq402.com");
    expect(supported.apiBase).toBe("https://pq402.com/api/v1");
    expect(supported.kinds.map((kind) => kind.network)).toEqual([
      NETWORK_EDGENET_PQ,
    ]);
  });

  it.each([
    ["Transaction simulation failed: Attempt to debit an account but found no record of a prior credit. at https://rpc.example/key-part", "Insufficient funds"],
    ["Transaction simulation failed: Transaction results in an account (1) with insufficient funds for rent at https://rpc.example/key-part", "An account would hold less than the network's minimum. The recipient's address may be new"],
    ["Transaction failed: {\"InsufficientFundsForRent\":{\"account_index\":1}} at https://rpc.example/key-part", "An account would hold less than the network's minimum. The recipient's address may be new"],
    ["Blockhash not found at https://rpc.example/key-part", "Blockhash not found"],
    ["fetch failed for https://user:pass@rpc.example/key-part", "The network didn't accept or confirm the payment"],
  ])("answers a failed settlement with a fixed message: %s", async (raw, shown) => {
    const rpc = new FakeRpc();
    const facilitator = testFacilitator({ rpc });
    const agent = agentFromKeypair(deriveMlDsa44Keypair(new Uint8Array(32).fill(21)));
    const requirements = {
      scheme: "exact", network: NETWORK_EDGENET_PQ, amount: "1000", asset: "SOL", payTo: facilitator.payTo, maxTimeoutSeconds: 60,
      extra: {
        feePayer: base58Encode(facilitator.keys.mldsa44.address), feePayerPublicKey: Buffer.from(facilitator.keys.mldsa44.publicKey).toString("base64"),
        feePayerBump: facilitator.keys.mldsa44.bump, recentBlockhash: base58Encode(new Uint8Array(32).fill(5)),
      },
    };
    const required: PaymentRequired = { x402Version: 2, resource: { url: "https://pq402.com/demo" }, accepts: [requirements] };
    const paymentPayload = await createPaymentPayload({ required, requirements, keys: { agent } });
    // A refusal of the node has a code. Without one the answer was lost, and the facilitator asks for the status instead.
    rpc.sendError = raw.startsWith("fetch failed") ? new Error(raw) : new RpcError(raw, -32002);
    const result = await facilitator.settle({ x402Version: 2, paymentPayload, paymentRequirements: requirements });
    expect(result).toMatchObject({ success: false, errorReason: "settlement_failed", errorMessage: shown });
    expect(JSON.stringify(result)).not.toMatch(/rpc\.example|key-part/);
  });

  it("verifies a partially signed dual ML-DSA-44 payment without broadcasting", async () => {
    const facilitator = testFacilitator();
    const agent = agentFromKeypair(deriveMlDsa44Keypair(new Uint8Array(32).fill(21)));
    const required: PaymentRequired = {
      x402Version: 2,
      resource: { url: "https://pq402.com/demo" },
      accepts: [
        {
          scheme: "exact",
          network: NETWORK_EDGENET_PQ,
          amount: "1000",
          asset: "SOL",
          payTo: facilitator.payTo,
          maxTimeoutSeconds: 60,
          extra: {
            feePayer: base58Encode(facilitator.keys.mldsa44.address),
            feePayerPublicKey: Buffer.from(facilitator.keys.mldsa44.publicKey).toString("base64"),
            feePayerBump: facilitator.keys.mldsa44.bump,
            recentBlockhash: base58Encode(new Uint8Array(32).fill(5)),
          },
        },
      ],
    };
    const payload = await createPaymentPayload({
      required,
      requirements: required.accepts[0]!,
      keys: { agent },
    });
    const result = await facilitator.verify({
      x402Version: 2,
      paymentPayload: payload,
      paymentRequirements: required.accepts[0]!,
    });
    expect(result.isValid).toBe(true);
    expect(result.payer).toBe(base58Encode(agent.address));
  });

  it("settles on Edgenet and returns a verifiable ML-DSA-65 receipt", async () => {
    const facilitator = testFacilitator();
    const required: PaymentRequired = {
      x402Version: 2,
      resource: { url: "https://pq402.com/demo" },
      accepts: [
        {
          scheme: "exact",
          network: NETWORK_EDGENET_PQ,
          amount: "1000",
          asset: "SOL",
          payTo: facilitator.payTo,
          maxTimeoutSeconds: 60,
          extra: {
            feePayer: base58Encode(facilitator.keys.mldsa44.address),
            feePayerPublicKey: Buffer.from(facilitator.keys.mldsa44.publicKey).toString("base64"),
            feePayerBump: facilitator.keys.mldsa44.bump,
            recentBlockhash: base58Encode(new Uint8Array(32).fill(5)),
          },
        },
      ],
    };
    const payload = await createPaymentPayload({
      required,
      requirements: required.accepts[0]!,
      keys: {
        agent: agentFromKeypair(deriveMlDsa44Keypair(new Uint8Array(32).fill(21))),
      },
      resourceUrl: required.resource.url,
    });
    const settled = await facilitator.settle({
      x402Version: 2,
      paymentPayload: payload,
      paymentRequirements: required.accepts[0]!,
    });
    expect(settled.success).toBe(true);
    expect(settled.receipt).toBeDefined();
    expect(verifyDeliveryReceipt(settled.receipt!, facilitator.keys.mldsa65.publicKey).valid).toBe(true);

    const replay = await facilitator.settle({
      x402Version: 2,
      paymentPayload: payload,
      paymentRequirements: required.accepts[0]!,
    });
    expect(replay.success).toBe(false);
  });
});

describe("402 middleware and client", () => {
  it("returns 402, then serves the resource after an Edgenet payment", async () => {
    const facilitator = testFacilitator();
    const handler = nextPaywall(
      async () => Response.json({ secret: "pq-demo" }),
      {
        priceLamports: 1000,
        facilitator,
        networks: [NETWORK_EDGENET_PQ],
        description: "demo",
      },
    );

    const unpaid = await handler(new Request("https://pq402.com/api/v1/demo/protected"));
    expect(unpaid.status).toBe(402);
    expect(unpaid.headers.get("cache-control")).toBe("no-store");
    const required = decodeHeaderJson<PaymentRequired>(unpaid.headers.get(HEADER_PAYMENT_REQUIRED)!);
    expect(required.accepts[0]?.network).toBe(NETWORK_EDGENET_PQ);

    const client = createPq402Client({
      preferredNetwork: NETWORK_EDGENET_PQ,
      keys: {
        agent: agentFromKeypair(deriveMlDsa44Keypair(new Uint8Array(32).fill(21))),
      },
      fetch: (input, init) => handler(new Request(input, init)),
    });

    const paid = await client.fetch("https://pq402.com/api/v1/demo/protected");
    expect(paid.status).toBe(200);
    expect(await paid.json()).toEqual({ secret: "pq-demo" });
    expect(paid.headers.get(HEADER_PAYMENT_RESPONSE)).toBeTruthy();
    expect(paid.headers.get(HEADER_PQ402_TRANSACTION)).toBeTruthy();
  });

  it("rejects a missing payment header through the web adapter", async () => {
    const facilitator = testFacilitator();
    const handler = withPq402Paywall(async () => Response.json({ ok: true }), {
      priceLamports: "1000",
      facilitator,
      networks: [NETWORK_EDGENET_PQ],
    });
    const response = await handler(new Request("https://example.test/paid"));
    expect(response.status).toBe(402);
    expect(response.headers.get(HEADER_PAYMENT_SIGNATURE)).toBeNull();
    expect(encodeHeaderJson({ ok: true }).length).toBeGreaterThan(0);
  });
});
