import { ed25519 } from "@noble/curves/ed25519.js";
import { describe, expect, it } from "vitest";
import {
  agentFromKeypair,
  attachSignature,
  buildDualSignedPaymentMessage,
  bytesToBase64,
  concatBytes,
  createFacilitator,
  createPaymentPayload,
  createPaywall,
  createPq402Client,
  deriveMlDsa44Keypair,
  deriveMlDsa65Keypair,
  encodeHeaderJson,
  expressPaywall,
  MemoryPaymentStore,
  NETWORK_EDGENET_PQ,
  NETWORK_MAINNET_BRIDGE,
  nextPaywall,
  parseTransactionV2,
  RedisRestPaymentStore,
  RpcError,
  serializeMessageV2,
  serializeTransactionV2,
  signBridgeAuthorization,
  unsignedTypedSignatures,
  verifyTypedSignature,
  type FacilitatorRequest,
  type PaymentStore,
} from "../src/index.js";
import { base58Encode } from "../src/base58.js";
import { trimEndChar, u32Le, u64Le } from "../src/bytes.js";
import { SYSTEM_PROGRAM } from "../src/constants.js";
import { FakeRpc } from "./fake-rpc.js";

const fill = (n: number) => new Uint8Array(32).fill(n);
const facilitatorKeypair = deriveMlDsa44Keypair(fill(1));
const feePayer = agentFromKeypair(facilitatorKeypair);
const keys = {
  mldsa44: { ...feePayer, keypair: facilitatorKeypair },
  mldsa65: deriveMlDsa65Keypair(fill(2)),
  ephemeral: false,
};
const agent = agentFromKeypair(deriveMlDsa44Keypair(fill(3)));
const merchant = fill(7);
const thief = fill(9);
const payTo = base58Encode(merchant);

function server(rpc: FakeRpc, store?: PaymentStore) {
  return createFacilitator({ keys, rpc, store, payTo, autoAirdrop: false });
}

type Instruction = { programIndex: number; accountIndexes: number[]; data: Uint8Array };
/** Accounts: 0 facilitator, 1 agent, 2 merchant, 3 thief, 4 System Program. */
const transfer = (from: number, to: number, lamports: bigint): Instruction => ({
  programIndex: 4,
  accountIndexes: [from, to],
  data: concatBytes(u32Le(2), u64Le(lamports)),
});

function customTransaction(instructions: Instruction[], limits: { computeUnitLimit?: number } = {}): Uint8Array {
  const message = serializeMessageV2({
    numRequiredSignatures: 2,
    numReadonlySignedAccounts: 0,
    numReadonlyUnsignedAccounts: 1,
    lifetimeSpecifier: fill(5),
    addresses: [feePayer.address, agent.address, merchant, thief, SYSTEM_PROGRAM],
    instructions,
    ...limits,
  });
  return attachSignature(serializeTransactionV2(message, unsignedTypedSignatures([feePayer, agent])), 1, agent);
}

const requirements = (network: string = NETWORK_EDGENET_PQ, amount = "1000") => ({
  scheme: "exact",
  network,
  amount,
  asset: "SOL",
  payTo,
  maxTimeoutSeconds: 60,
  extra: {
    feePayer: base58Encode(feePayer.address),
    feePayerPublicKey: bytesToBase64(feePayer.publicKey),
    feePayerBump: feePayer.bump,
    recentBlockhash: base58Encode(fill(5)),
  },
});

function envelope(transaction: Uint8Array): FacilitatorRequest {
  const accepted = requirements();
  return {
    x402Version: 2,
    paymentRequirements: accepted,
    paymentPayload: {
      x402Version: 2,
      accepted,
      payload: {
        mode: NETWORK_EDGENET_PQ,
        transaction: bytesToBase64(transaction),
        payer: base58Encode(agent.address),
        feePayer: base58Encode(feePayer.address),
      },
    },
  };
}

async function honestPayment(): Promise<FacilitatorRequest> {
  const accepted = requirements();
  const paymentPayload = await createPaymentPayload({
    required: { x402Version: 2, resource: { url: "https://x.test/secret" }, accepts: [accepted] },
    requirements: accepted,
    keys: { agent },
  });
  return { x402Version: 2, paymentRequirements: accepted, paymentPayload };
}

function bridgePayment() {
  const accepted = requirements(NETWORK_MAINNET_BRIDGE);
  const authorization = signBridgeAuthorization(
    { payTo, amount: "1000", asset: "SOL", resource: "https://x.test/secret", nonce: "n", expiresAt: "2099-01-01T00:00:00Z" },
    deriveMlDsa65Keypair(fill(11)),
  );
  return { x402Version: 2, accepted, payload: { mode: NETWORK_MAINNET_BRIDGE, authorization } };
}

describe("the facilitator co-signs only the exact payment", () => {
  it("settles an honest payment", async () => {
    const rpc = new FakeRpc();
    const result = await server(rpc).settle(await honestPayment());
    expect(result.success).toBe(true);
    expect(rpc.sent).toHaveLength(1);
    expect(verifyTypedSignature(parseTransactionV2(rpc.sent[0]!), 0)).toBe(true);
  });

  const drains: Array<[string, Uint8Array]> = [
    ["an extra transfer out of the facilitator", customTransaction([transfer(1, 2, 1000n), transfer(0, 3, 900_000_000n)])],
    ["the extra transfer placed first", customTransaction([transfer(0, 3, 900_000_000n), transfer(1, 2, 1000n)])],
    ["a non-transfer System instruction", customTransaction([transfer(1, 2, 1000n), { programIndex: 4, accountIndexes: [0, 3], data: u32Le(1) }])],
    ["an instruction for another program", customTransaction([transfer(1, 2, 1000n), { programIndex: 3, accountIndexes: [0], data: new Uint8Array(1) }])],
    ["an unused extra account", customTransaction([transfer(1, 2, 1000n)])],
    ["changed compute limits", customTransaction([transfer(1, 2, 1000n)], { computeUnitLimit: 1_400_000 })],
  ];
  it.each(drains)("refuses %s", async (_name, transaction) => {
    const rpc = new FakeRpc();
    const result = await server(rpc).settle(envelope(transaction));
    expect(result.success).toBe(false);
    expect(rpc.sent).toHaveLength(0);
  });
});

describe("Ed25519 signers are refused", () => {
  // A correctly signed Ed25519 payer: exactly what an attacker with a broken key could make.
  const secret = fill(13);
  const victim = ed25519.getPublicKey(secret);
  const { message } = buildDualSignedPaymentMessage({
    feePayer: feePayer.address,
    payer: victim,
    payTo: merchant,
    lamports: 1000n,
    recentBlockhash: fill(5),
  });
  const signature = ed25519.sign(message, secret);
  const [feePayerSlot] = unsignedTypedSignatures([feePayer]);

  it("as the payer, even with a valid signature", async () => {
    expect(ed25519.verify(signature, message, victim)).toBe(true);
    const request = envelope(serializeTransactionV2(message, [feePayerSlot!, concatBytes(Uint8Array.of(0), signature)]));
    (request.paymentPayload.payload as { payer: string }).payer = base58Encode(victim);
    const rpc = new FakeRpc();
    expect((await server(rpc).verify(request)).invalidReason).toBe("ed25519_signer_not_allowed");
    expect((await server(rpc).settle(request)).success).toBe(false);
    expect(rpc.sent).toHaveLength(0);
  });

  it("when an ML-DSA-44 key is attached to an Ed25519 address", async () => {
    const [agentSlot] = unsignedTypedSignatures([agent]);
    const unsigned = serializeTransactionV2(message, [feePayerSlot!, agentSlot!]);
    const request = envelope(attachSignature(unsigned, 1, { ...agent, address: victim }));
    expect((await server(new FakeRpc()).verify(request)).invalidReason).toBe("invalid_agent_signature");
  });
});

describe("a bridge authorization alone never counts as payment", () => {
  it("is not advertised, verified or settled", async () => {
    const rpc = new FakeRpc();
    const facilitator = server(rpc);
    const paymentPayload = bridgePayment();
    const request = { x402Version: 2, paymentPayload, paymentRequirements: paymentPayload.accepted } as FacilitatorRequest;
    const verified = await facilitator.verify(request);
    expect(verified).toMatchObject({ isValid: false, invalidReason: "bridge_transfer_unconfirmed" });
    const settled = await facilitator.settle(request);
    expect(settled.success).toBe(false);
    expect(settled.receipt).toBeUndefined();
    expect(facilitator.getSupported().kinds.map((kind) => kind.network)).toEqual([NETWORK_EDGENET_PQ]);
  });

  it("does not unlock a default paywall", async () => {
    const paywall = createPaywall({ priceLamports: 1000, facilitator: server(new FakeRpc()) });
    const response = await paywall(
      new Request("https://x.test/secret", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ paymentPayload: bridgePayment() }),
      }),
      () => Response.json({ secret: true }),
    );
    expect(response.status).toBe(402);
    expect(await response.text()).not.toContain("secret\":true");
  });

  it("needs a facilitator that checks Mainnet before a paywall will start", () => {
    expect(() => createPaywall({ priceLamports: 1, payTo, facilitator: server(new FakeRpc()), networks: [NETWORK_MAINNET_BRIDGE] })).toThrow(/mainnetRpc|ordinary Mainnet wallet/);
  });
});

describe("a payment is used once", () => {
  it("lets one of several simultaneous requests through", async () => {
    const rpc = new FakeRpc();
    const facilitator = server(rpc);
    const payment = await honestPayment();
    const results = await Promise.all(Array.from({ length: 5 }, () => facilitator.settle(payment)));
    expect(results.filter((result) => result.success)).toHaveLength(1);
    expect(rpc.sent).toHaveLength(1);
  });

  it("rejects later reuse on another server without a shared store", async () => {
    const rpc = new FakeRpc();
    const payment = await honestPayment();
    expect((await server(rpc).settle(payment)).success).toBe(true);
    expect((await server(rpc).settle(payment)).errorReason).toBe("transaction_replayed");
  });

  it("rejects simultaneous reuse across servers with a shared store", async () => {
    const rpc = new FakeRpc();
    const store = new MemoryPaymentStore();
    const payment = await honestPayment();
    const results = await Promise.all([server(rpc, store).settle(payment), server(rpc, store).settle(payment)]);
    expect(results.filter((result) => result.success)).toHaveLength(1);
  });

  it("fails closed when the store is down", async () => {
    const rpc = new FakeRpc();
    const store: PaymentStore = { claim: () => Promise.reject(new Error("down")), release: async () => undefined };
    const result = await server(rpc, store).settle(await honestPayment());
    expect(result.errorReason).toBe("payment_store_unavailable");
    expect(rpc.sent).toHaveLength(0);
  });

  it("does not resend after a preflight failure, and allows a later retry", async () => {
    const rpc = new FakeRpc();
    const facilitator = server(rpc);
    const payment = await honestPayment();
    rpc.sendError = new RpcError("Transaction simulation failed: insufficient lamports", -32002);
    expect((await facilitator.settle(payment)).errorReason).toBe("settlement_failed");
    expect(rpc.sent).toHaveLength(0);
    rpc.sendError = null;
    expect((await facilitator.settle(payment)).success).toBe(true);
  });

  it("keeps the claim when a broadcast may have gone out", async () => {
    const rpc = new FakeRpc();
    const facilitator = server(rpc);
    const payment = await honestPayment();
    rpc.sendError = new Error("socket hang up");
    expect((await facilitator.settle(payment)).errorReason).toBe("settlement_failed");
    rpc.sendError = null;
    expect((await facilitator.settle(payment)).errorReason).toBe("transaction_replayed");
  });
});

describe("payment stores", () => {
  it("expires claims in memory", async () => {
    let now = 0;
    const store = new MemoryPaymentStore({ now: () => now });
    expect(await store.claim("a", 1)).toBe(true);
    expect(await store.claim("a", 1)).toBe(false);
    now = 1001;
    expect(await store.claim("a", 1)).toBe(true);
  });

  it("claims atomically over Redis REST and rejects errors", async () => {
    const commands: unknown[] = [];
    const replies = [{ result: "OK" }, { result: null }, { error: "WRONGPASS" }];
    const store = new RedisRestPaymentStore({
      url: "https://redis.test",
      token: "test",
      fetch: async (_url, init) => {
        commands.push(JSON.parse(String(init?.body)));
        return Response.json(replies.shift());
      },
    });
    expect(await store.claim("id", 60)).toBe(true);
    expect(await store.claim("id", 60)).toBe(false);
    await expect(store.claim("id", 60)).rejects.toThrow();
    expect(commands[0]).toEqual(["SET", "pq402:payment:id", "1", "NX", "EX", "60"]);
  });

  it("reads over Redis REST where the writes go, because a copy in another region can be behind", async () => {
    const commands: string[][] = [];
    const store = new RedisRestPaymentStore({
      url: "https://redis.test",
      token: "test",
      fetch: async (_url, init) => {
        commands.push(JSON.parse(String(init?.body)) as string[]);
        return Response.json({ result: commands.length === 1 ? "text" : null });
      },
    });
    expect([await store.readRecord("id"), await store.claimHolder("id")]).toEqual(["text", null]);
    const script = "return redis.call('GET', KEYS[1])";
    expect(commands).toEqual([["EVAL", script, "1", "pq402:payment:record:id"], ["EVAL", script, "1", "pq402:payment:id"]]);
  });
});

describe("malformed input is rejected, not thrown", () => {
  const bad: Array<[string, unknown]> = [
    ["null", null],
    ["an empty object", {}],
    ["a missing accepted block", { x402Version: 2, paymentPayload: {}, paymentRequirements: requirements() }],
    ["a truncated transaction", envelope(new Uint8Array([0x82, 2, 0, 1]))],
    ["a non-v2 transaction", envelope(new Uint8Array([1, 2, 3]))],
  ];
  it.each(bad)("handles %s", async (_name, request) => {
    const facilitator = server(new FakeRpc());
    expect((await facilitator.verify(request as FacilitatorRequest)).isValid).toBe(false);
    expect((await facilitator.settle(request as FacilitatorRequest)).success).toBe(false);
  });

  it("rejects a negative or fractional price", async () => {
    for (const amount of ["-1", "1.5", ""]) {
      const request = await honestPayment();
      request.paymentRequirements = { ...request.paymentRequirements, amount };
      request.paymentPayload = { ...request.paymentPayload, accepted: request.paymentRequirements };
      expect((await server(new FakeRpc()).verify(request)).isValid).toBe(false);
    }
  });

  it("answers 402 to garbage payment headers", async () => {
    const handler = nextPaywall(() => Response.json({ ok: true }), { priceLamports: 1000, facilitator: server(new FakeRpc()) });
    for (const header of ["%%%", encodeHeaderJson(null), encodeHeaderJson({})]) {
      const response = await handler(new Request("https://x.test/", { headers: { "PAYMENT-SIGNATURE": header } }));
      expect(response.status).toBe(402);
    }
  });
});

describe("Express adapter", () => {
  it("settles an Edgenet payment sent in the JSON body", async () => {
    const middleware = expressPaywall(() => ({ secret: "ok" }), { priceLamports: 1000, facilitator: server(new FakeRpc()) });
    const client = createPq402Client({
      keys: { agent },
      fetch: async (_input, init) => {
        let status = 0;
        const headers = new Headers();
        let sent = "";
        const response = {
          status(code: number) {
            status = code;
            return response;
          },
          setHeader: (name: string, value: string) => headers.set(name, value),
          json: () => undefined,
          send: (body: unknown) => void (sent = String(body)),
        };
        await middleware(
          {
            method: init?.method ?? "GET",
            originalUrl: "/paid",
            headers: { host: "x.test", ...Object.fromEntries(new Headers(init?.headers)) },
            body: init?.body ? JSON.parse(String(init.body)) : undefined,
          },
          response,
          (error) => {
            throw error;
          },
        );
        return new Response(sent, { status, headers });
      },
    });
    const response = await client.fetch("https://x.test/paid");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ secret: "ok" });
  });
});

describe("trimEndChar", () => {
  it.each([["https://a.b///", "/", "https://a.b"], ["a//b", "/", "a//b"], ["YQ==", "=", "YQ"], ["===", "=", ""], ["", "/", ""]])("%s without its last %s", (value, char, result) => {
    expect(trimEndChar(value, char)).toBe(result);
  });
  it("takes linear time on a long run that isn't at the end", () => {
    const value = `${"/".repeat(5_000_000)}x`;
    const started = performance.now();
    expect(trimEndChar(value, "/")).toBe(value);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
