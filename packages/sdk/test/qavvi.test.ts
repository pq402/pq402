import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ASSET_SOL,
  ASSET_USDC,
  base58Encode,
  createFacilitator,
  createPaywall,
  deriveMlDsa44Keypair,
  deriveMlDsa65Keypair,
  agentFromKeypair,
  bridgeFetch,
  bridgeMemo,
  bytesToUtf8,
  mainnetWalletFromSecretKey,
  MemoryPaymentStore,
  NETWORK_MAINNET_BRIDGE,
  USDC_MINT,
  verifyDeliveryReceipt,
  type BridgePaymentOptions,
  type BridgeSignRequest,
} from "../src/index.js";
import { loadQavvi } from "../src/qavvi/load.js";
import {
  createQavviBridgeGuard,
  reviewBridgeSolPaymentWithQavvi,
  reviewBridgeUsdcPaymentWithQavvi,
  type QavviBridgeReview,
} from "../src/qavvi/index.js";
import { FakeMainnet } from "./fake-mainnet.js";
import { FakeRpc } from "./fake-rpc.js";
import { fakeEvidence } from "./fake-qavvi.js";

/**
 * Only Qavvi's two review calls are replaced, because they ask a server. The functions that build and read
 * the reviewed message are the real package's. Nothing here uses the network.
 */
const qavvi = vi.hoisted(() => ({ sol: vi.fn(), usdc: vi.fn() }));
vi.mock("@qavvi/capsules/payment", () => ({ reviewMainnetPayment: qavvi.sol }));
vi.mock("@qavvi/capsules/usdc", async (original) => ({ ...(await original<object>()), reviewMainnetUsdcPayment: qavvi.usdc }));

const fill = (n: number) => new Uint8Array(32).fill(n);
const buyer = mainnetWalletFromSecretKey(fill(21));
const seller = mainnetWalletFromSecretKey(fill(22)).address;
const thief = mainnetWalletFromSecretKey(fill(23)).address;
const recentBlockhash = base58Encode(fill(8));
const challenge = "ab".repeat(32);
const terms = { payer: buyer.address, payTo: seller, challenge, recentBlockhash };

type Asked = { message: Uint8Array; sender: string; recipient: string; lamports?: string; amount?: string; challenge: string };
/** What Qavvi answers when a review passes. */
function passed(asked: Asked, transfer: object = {}, rest: object = {}) {
  const { sender, recipient } = asked;
  const money = asked.lamports ? { lamports: asked.lamports } : { amount: asked.amount, mint: USDC_MINT, decimals: 6 };
  return {
    review: fakeEvidence(asked),
    transfer: { sender, recipient, recentBlockhash, format: "v0", ...money, ...transfer },
    workerPin: "pin",
    expiresAt: Date.now() + 60_000,
    sign: () => Promise.reject(new Error("never called")),
    ...rest,
  };
}

beforeEach(() => {
  qavvi.sol.mockReset().mockImplementation(async (asked: Asked) => passed(asked));
  qavvi.usdc.mockReset().mockImplementation(async (asked: Asked) => passed(asked));
});

describe.each([
  ["SOL", qavvi.sol, 152, (amount: bigint | string) => reviewBridgeSolPaymentWithQavvi({ ...terms, lamports: amount })],
  ["USDC", qavvi.usdc, 216, (amount: bigint | string) => reviewBridgeUsdcPaymentWithQavvi({ ...terms, amount })],
] as const)("a Qavvi review of a %s payment", (asset, server, length, review) => {
  it("asks about the exact terms, and returns them", async () => {
    const result = await review(250_000n);
    expect(result).toMatchObject({ asset, payer: buyer.address, payTo: seller, amount: "250000", challenge, recentBlockhash, workerPin: "pin" });
    const [asked] = server.mock.calls[0] as [Asked];
    // Qavvi refuses unknown fields, and any message that isn't its own v0 layout.
    expect(Object.keys(asked).sort()).toEqual(["challenge", "message", "recipient", "sender", asset === "SOL" ? "lamports" : "amount"].sort());
    expect(asked.message).toHaveLength(length);
    expect(asked.message[0]).toBe(0x80);
    expect(asked).toMatchObject({ sender: buyer.address, recipient: seller, challenge });
  });

  it("never hands out Qavvi's own signer, which would pay without the memo", async () => {
    expect(await review("1")).not.toHaveProperty("sign");
  });

  it.each([
    ["recipient", { recipient: thief }],
    ["sender", { sender: thief }],
    ["amount", { lamports: "1", amount: "1" }],
    ["blockhash", { recentBlockhash: base58Encode(fill(9)) }],
  ])("refuses a review of another %s", async (_name, transfer) => {
    server.mockImplementation(async (asked: Asked) => passed(asked, transfer));
    await expect(review(250_000n)).rejects.toThrow("Qavvi reviewed another payment");
  });

  it("refuses a review for another challenge, or one that has expired", async () => {
    server.mockImplementation(async (asked: Asked) => passed(asked, {}, { review: { challenge: "cd".repeat(32) } }));
    await expect(review(1n)).rejects.toThrow("another payment");
    server.mockImplementation(async (asked: Asked) => passed(asked, {}, { expiresAt: Date.now() - 1 }));
    await expect(review(1n)).rejects.toThrow("expired");
  });
});

it("refuses a USDC review for another token", async () => {
  qavvi.usdc.mockImplementation(async (asked: Asked) => passed(asked, { mint: thief }));
  await expect(reviewBridgeUsdcPaymentWithQavvi({ ...terms, amount: 1n })).rejects.toThrow("another token");
});

describe("the real @qavvi/capsules", () => {
  it("accepts these messages, and stops at the network", async () => {
    const network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
    try {
      const payment = await vi.importActual<typeof import("@qavvi/capsules/payment")>("@qavvi/capsules/payment");
      const usdc = await vi.importActual<typeof import("@qavvi/capsules/usdc")>("@qavvi/capsules/usdc");
      qavvi.sol.mockImplementation(payment.reviewMainnetPayment);
      qavvi.usdc.mockImplementation(usdc.reviewMainnetUsdcPayment);
      // Its own checks of the message and terms run first, so reaching the network means they passed.
      await expect(reviewBridgeSolPaymentWithQavvi({ ...terms, lamports: 1_000n })).rejects.toThrow();
      expect(network).toHaveBeenCalledTimes(1);
      await expect(reviewBridgeUsdcPaymentWithQavvi({ ...terms, amount: 1_000n })).rejects.toThrow();
      expect(network).toHaveBeenCalledTimes(2);
      for (const [url] of network.mock.calls) expect(new URL(String(url)).host).toBe("qavvi.xyz");
      // And it refuses other terms by itself.
      const [asked] = qavvi.sol.mock.calls[0] as Parameters<typeof payment.reviewMainnetPayment>;
      await expect(payment.reviewMainnetPayment({ ...asked, recipient: thief })).rejects.toThrow();
      await expect(payment.reviewMainnetPayment({ ...asked, lamports: "999" })).rejects.toThrow();
      expect(network).toHaveBeenCalledTimes(2);
    } finally {
      network.mockRestore();
    }
  });
});

describe("a missing @qavvi/capsules", () => {
  const missing = (message: string) => () => Promise.reject(Object.assign(new Error(message), { code: "ERR_MODULE_NOT_FOUND" }));
  it("says how to install it", async () => {
    await expect(loadQavvi(missing("Cannot find package '@qavvi/capsules' imported from app.js"))).rejects.toThrow("npm install @qavvi/capsules");
  });
  it("doesn't blame it for other failures", async () => {
    await expect(loadQavvi(missing("Cannot find package 'other'"))).rejects.toThrow("Cannot find package 'other'");
    await expect(loadQavvi(() => Promise.reject(new Error("broken")))).rejects.toThrow("broken");
  });
});

describe("a Bridge Mode payment with the Qavvi guard", () => {
  const PRICE = 1_000_000n;
  const URL_A = "https://shop.test/report";
  const API = "https://facilitator.test/api/v1";
  const keypair = deriveMlDsa44Keypair(fill(1));
  const receiptKey = deriveMlDsa65Keypair(fill(2));
  let chain: FakeMainnet;
  let signTransaction: ReturnType<typeof vi.fn<(transaction: Uint8Array) => Uint8Array | Promise<Uint8Array>>>;

  beforeEach(() => {
    chain = new FakeMainnet();
    chain.sol.set(buyer.address, 1_000_000_000n);
    chain.usdc.set(buyer.address, 5_000_000n);
    chain.usdc.set(seller, 0n);
    signTransaction = vi.fn(buyer.signTransaction);
  });

  function pay(options: Partial<BridgePaymentOptions>) {
    const facilitator = createFacilitator({
      keys: { mldsa44: { ...agentFromKeypair(keypair), keypair }, mldsa65: receiptKey, ephemeral: false },
      rpc: new FakeRpc(), store: new MemoryPaymentStore(), mainnetRpc: chain.rpc(), payTo: seller, autoAirdrop: false,
    });
    const paywall = createPaywall({ networks: [NETWORK_MAINNET_BRIDGE], payTo: seller, priceLamports: PRICE, priceUsdc: PRICE, facilitator });
    return bridgeFetch(URL_A, undefined, {
      wallet: { address: buyer.address, signTransaction },
      authorizationKey: deriveMlDsa65Keypair(fill(24)),
      rpc: chain.rpc(),
      api: API,
      fetch: (async (input, init) =>
        String(input) === `${API}/status` ? Response.json(await facilitator.getStatus()) : paywall(new Request(input, init), () => new Response("report"))) as typeof fetch,
      ...options,
    });
  }

  it.each([
    [ASSET_SOL, { maxLamports: PRICE }],
    [ASSET_USDC, { maxUsdc: PRICE }],
  ])("reviews a %s payment, then pays, with the authorization's hash as the challenge", async (asset, limit) => {
    const reviews: QavviBridgeReview[] = [];
    const onReview = (review: QavviBridgeReview) => {
      expect(signTransaction).not.toHaveBeenCalled();
      reviews.push(review);
    };
    const { response, receipt, payment } = await pay({ ...limit, beforeSign: createQavviBridgeGuard({ onReview }) });
    expect(await response.text()).toBe("report");
    expect(verifyDeliveryReceipt(receipt!, receiptKey.publicKey).valid).toBe(true);
    expect(reviews).toHaveLength(1);
    expect(reviews[0]).toMatchObject({ asset, payer: buyer.address, payTo: seller, amount: String(PRICE), challenge: receipt!.fields.authorizationHash });
    // What the wallet signed is PQ402's transaction, which names the same authorization.
    expect(bytesToUtf8(payment!.signedTransaction)).toContain(bridgeMemo(reviews[0]!.challenge));
  });

  it.each([
    ["Qavvi reviews another recipient", () => qavvi.sol.mockImplementation(async (asked: Asked) => passed(asked, { recipient: thief })), {}],
    ["Qavvi reviews another amount", () => qavvi.sol.mockImplementation(async (asked: Asked) => passed(asked, { lamports: "2000000" })), {}],
    ["Qavvi can't be reached", () => qavvi.sol.mockRejectedValue(new Error("offline")), {}],
    ["onReview throws", () => undefined, { onReview: () => Promise.reject(new Error("no")) }],
  ])("signs and sends nothing if %s", async (_name, arrange, options) => {
    arrange();
    await expect(pay({ maxLamports: PRICE, beforeSign: createQavviBridgeGuard(options) })).rejects.toThrow();
    expect(signTransaction).not.toHaveBeenCalled();
    expect(chain.calls).not.toContain("sendTransaction");
  });

  it("refuses terms that the authorization doesn't cover, and assets it can't review", async () => {
    let request!: BridgeSignRequest;
    await pay({ maxLamports: PRICE, beforeSign: (given) => void (request = given) });
    const guard = createQavviBridgeGuard();
    for (const change of [{ payTo: thief }, { amount: "1" }, { asset: ASSET_USDC }]) {
      await expect(guard({ ...request, terms: { ...request.terms, ...change } })).rejects.toThrow("doesn't match");
    }
    const { authorization } = request;
    const other = { ...authorization, fields: { ...authorization.fields, asset: "BONK" } };
    await expect(guard({ ...request, authorization: other, terms: { ...request.terms, asset: "BONK" } })).rejects.toThrow("BONK");
    expect(qavvi.sol).not.toHaveBeenCalled();
  });

  it("gives beforeSign copies, so it can't change the payment", async () => {
    const { receipt } = await pay({
      maxLamports: PRICE,
      beforeSign: (request) => {
        request.terms.payTo = thief;
        request.authorization.fields.payTo = thief;
        request.transaction.fill(0);
      },
    });
    expect(receipt!.fields).toMatchObject({ payTo: seller, amount: String(PRICE) });
  });
});
