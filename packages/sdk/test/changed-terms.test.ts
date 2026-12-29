import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPq402Tool } from "../src/agents/index.js";
import {
  agentFromKeypair,
  base58Encode,
  bridgeFetch,
  BridgePaymentError,
  bytesToBase64,
  CheckoutError,
  createFacilitator,
  createPq402Client,
  deriveMlDsa44Keypair,
  deriveMlDsa65Keypair,
  encodeHeaderJson,
  mainnetWalletFromSecretKey,
  MemoryPaymentStore,
  NETWORK_EDGENET_PQ,
  NETWORK_MAINNET_BRIDGE,
  orderDigest,
  payCheckout,
  preparePayment,
  sendPayment,
  type CheckoutOrder,
  type PaymentPayload,
} from "../src/index.js";
import { FakeMainnet } from "./fake-mainnet.js";
import { FakeRpc } from "./fake-rpc.js";

/**
 * A server that answers a payment with a second 402 and other terms. Whoever signs those pays twice, or pays what nobody
 * approved. The same case in `@x402/mcp`: https://github.com/x402-foundation/x402/pull/4150
 */
const fill = (n: number) => new Uint8Array(32).fill(n);
const keypair = deriveMlDsa44Keypair(fill(1));
const keys = { mldsa44: { ...agentFromKeypair(keypair), keypair }, mldsa65: deriveMlDsa65Keypair(fill(2)), ephemeral: false };
const signer = agentFromKeypair(deriveMlDsa44Keypair(fill(5)));
const buyer = mainnetWalletFromSecretKey(fill(21));
const [seller, other] = [mainnetWalletFromSecretKey(fill(22)).address, mainnetWalletFromSecretKey(fill(23)).address];
const authorizationKey = deriveMlDsa65Keypair(fill(24));
const SHOP = "https://shop.test";
const API = `${SHOP}/api/v1`;
const ID = "pl_abcdefghijkmnopq";
/** Far above every price here, so that a limit isn't what stops a second payment. */
const LIMIT = 1_000_000n;

type Network = CheckoutOrder["network"];
interface Offer { network: Network; amount: string; payTo: string }
const flip = (network: Network): Network => (network === NETWORK_EDGENET_PQ ? NETWORK_MAINNET_BRIDGE : NETWORK_EDGENET_PQ);
const changes: Array<[string, (offer: Offer) => Offer]> = [
  ["a higher price", (offer) => ({ ...offer, amount: "2000" })],
  ["a lower price", (offer) => ({ ...offer, amount: "500" })],
  ["another recipient", (offer) => ({ ...offer, payTo: other })],
  ["another network", (offer) => ({ ...offer, network: flip(offer.network) })],
];
/** The second makes clients show the same payment again. That must not become a new one either. */
const reasons = ["insufficient_amount", "transaction_not_finalized"];
const cases = changes.flatMap(([name, change]) => reasons.map((reason) => [name, reason, change] as const));

let chain: FakeMainnet;
let edgenet: FakeRpc;
beforeEach(() => {
  chain = new FakeMainnet();
  chain.sol.set(buyer.address, 1_000_000_000n);
  edgenet = new FakeRpc();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
});
afterEach(() => void vi.useRealTimers());

/** Clients wait between attempts, for up to three minutes. Here that time passes at once. */
async function soon<T>(promise: Promise<T>): Promise<T | Error> {
  let done = false;
  const result = promise.catch((error: Error) => error).finally(() => { done = true; });
  while (!done) {
    await new Promise((resolve) => setImmediate(resolve));
    await vi.advanceTimersByTimeAsync(1_000);
  }
  return result;
}

function required(url: string, { network, amount, payTo }: Offer, submit: "server" | undefined, error?: string) {
  const order: CheckoutOrder = {
    v: 1, checkoutId: ID, mode: "product", merchantName: "Example Shop", title: "Report", invoiceNumber: null,
    lineItems: [{ description: "Report", quantity: 1, unitAmount: amount }], subtotal: amount, discount: "0", total: amount,
    network, asset: "SOL", payTo, splits: null, customerCommitment: null, creditSessionId: null,
  };
  const extra = {
    feePayer: base58Encode(keys.mldsa44.address), feePayerPublicKey: bytesToBase64(keys.mldsa44.publicKey), feePayerBump: keys.mldsa44.bump,
    receiptPublicKey: bytesToBase64(keys.mldsa65.publicKey), recentBlockhash: base58Encode(fill(8)), lastValidBlockHeight: 250,
    ...(network === NETWORK_MAINNET_BRIDGE && submit && { submit }),
    ...(url.startsWith(API) && { order, orderDigest: orderDigest(order) }),
  };
  return { x402Version: 2, ...(error && { error }), resource: { url }, accepts: [{ scheme: "exact", network, asset: "SOL", amount, payTo, maxTimeoutSeconds: 60, extra }] };
}

/** Asks for the first price once. Every later answer, to a payment or not, is a 402 with the changed terms. */
function shop(network: Network, change: (offer: Offer) => Offer, reason: string, submit?: "server") {
  const facilitator = createFacilitator({ keys, rpc: edgenet, store: new MemoryPaymentStore(), mainnetRpc: chain.rpc(), payTo: seller, autoAirdrop: false });
  const first: Offer = { network, amount: "1000", payTo: seller };
  const payments: PaymentPayload[] = [];
  let asked = false;
  const fetchImpl = (async (input, init) => {
    const url = String(input);
    if (url === `${API}/status`) return Response.json(await facilitator.getStatus());
    if (new URL(url).origin !== SHOP) throw new Error(`Unexpected request to ${url}`);
    const { paymentPayload } = JSON.parse(String(init?.body ?? "{}")) as { paymentPayload?: PaymentPayload };
    if (paymentPayload) payments.push(paymentPayload);
    const terms = asked ? required(url, change(first), submit, reason) : required(url, first, submit);
    asked = true;
    return Response.json({ ...terms, charged: "unknown" }, { status: 402, headers: { "payment-required": encodeHeaderJson(terms) } });
  }) as typeof fetch;
  return { fetch: fetchImpl, payments, first };
}

/** Counts what each wallet is asked to sign. */
function wallets() {
  const beforeEdgenetSign = vi.fn();
  const signTransaction = vi.fn(buyer.signTransaction);
  return { beforeEdgenetSign, signTransaction, wallet: { address: buyer.address, signTransaction } };
}

function expectOnePayment({ payments, first }: ReturnType<typeof shop>, { beforeEdgenetSign, signTransaction }: ReturnType<typeof wallets>) {
  const real = first.network === NETWORK_MAINNET_BRIDGE;
  expect([beforeEdgenetSign.mock.calls.length, signTransaction.mock.calls.length]).toEqual(real ? [0, 1] : [1, 0]);
  // It may be shown again, but it stays the same payment on the first terms.
  expect(new Set(payments.map((payment) => JSON.stringify(payment))).size).toBe(1);
  expect(payments[0]!.accepted).toMatchObject(first);
}

describe.each(cases)("a second 402 with %s, for %s, gets no second signature", (_name, reason, change) => {
  it("from the Edgenet client", async () => {
    const server = shop(NETWORK_EDGENET_PQ, change, reason), signing = wallets();
    const { beforeEdgenetSign } = signing;
    const client = createPq402Client({ keys: { agent: signer }, fetch: server.fetch, maxLamports: LIMIT, beforeEdgenetSign });
    expect((await client.fetch(`${SHOP}/report`)).status).toBe(402);
    expect(server.payments).toHaveLength(1);
    expectOnePayment(server, signing);
  });

  it("from preparePayment and sendPayment", async () => {
    const server = shop(NETWORK_EDGENET_PQ, change, reason), signing = wallets();
    const url = `${SHOP}/report`;
    const payment = await preparePayment(url, await server.fetch(url), { signer, api: API, fetch: server.fetch, maxLamports: LIMIT, beforeEdgenetSign: signing.beforeEdgenetSign });
    const result = await sendPayment(payment, { fetch: server.fetch });
    expect([result.response.status, result.receipt]).toEqual([402, null]);
    expect(server.payments).toHaveLength(1);
    expectOnePayment(server, signing);
  });

  it.each([["the buyer", undefined], ["the seller", "server"]] as const)("from the Bridge client, when %s sends the transfer", async (_who, submit) => {
    const server = shop(NETWORK_MAINNET_BRIDGE, change, reason, submit), signing = wallets();
    const result = await soon(bridgeFetch(`${SHOP}/report`, undefined, {
      wallet: signing.wallet, authorizationKey, rpc: chain.rpc(), maxLamports: LIMIT, api: API, fetch: server.fetch,
    }));
    if (result instanceof Error) expect(result).toBeInstanceOf(BridgePaymentError);
    else expect(result).toMatchObject({ response: { status: 402 }, receipt: null });
    expectOnePayment(server, signing);
    expect(chain.landed.size).toBe(submit ? 0 : 1);
  });

  it.each([NETWORK_EDGENET_PQ, NETWORK_MAINNET_BRIDGE] as const)("from a checkout on %s", async (network) => {
    const server = shop(network, change, reason, "server"), signing = wallets();
    const error = await soon(payCheckout(ID, {
      api: API, fetch: server.fetch, signer, wallet: signing.wallet, authorizationKey, rpc: chain.rpc(), maxLamports: LIMIT, beforeEdgenetSign: signing.beforeEdgenetSign,
    }));
    expect(error).toBeInstanceOf(CheckoutError);
    expect(error).toMatchObject({ paid: "unknown" });
    expectOnePayment(server, signing);
  });

  it.each([NETWORK_EDGENET_PQ, NETWORK_MAINNET_BRIDGE] as const)("from the agent tool on %s", async (network) => {
    const server = shop(network, change, reason), signing = wallets();
    const tool = createPq402Tool({
      allowedOrigins: [SHOP], maxPerCall: LIMIT, budget: LIMIT, signer, api: API, fetch: server.fetch, beforeEdgenetSign: signing.beforeEdgenetSign,
      mainnet: { wallet: signing.wallet, authorizationKey, rpc: chain.rpc(), api: API, maxPerCall: { lamports: LIMIT }, budget: { lamports: LIMIT } },
    });
    const result = await soon(tool.execute({ url: `${SHOP}/report`, method: "GET" }));
    expect(result).toMatchObject({ ok: false, payment: { ...server.first, receiptVerified: false } });
    expectOnePayment(server, signing);
    // One price stays reserved, and only in the budget that it came from.
    expect(tool.budget().map((line) => line.reserved)).toEqual(network === NETWORK_EDGENET_PQ ? ["1000", "0", "0"] : ["0", "1000", "0"]);
  });
});
