import { beforeEach, describe, expect, it } from "vitest";
import {
  agentFromKeypair,
  createFacilitator,
  createPaymentPayload,
  createPaywall,
  decodeHeaderJson,
  deriveMlDsa44Keypair,
  deriveMlDsa65Keypair,
  mainnetWalletFromSecretKey,
  MemoryPaymentStore,
  NETWORK_EDGENET_PQ,
  NETWORK_MAINNET_BRIDGE,
  PAY_TO_SPLITS,
  prepareBridgePayment,
  readTerms,
  SCHEME_EXACT_SPLIT,
  signBridgeAuthorization,
  splitAmounts,
  type Facilitator,
  type PaymentPayload,
  type PaymentRequirements,
  type SignedDeliveryReceipt,
} from "../src/index.js";
import { buildBridgeTransaction } from "../src/bridge/mainnet.js";
import { FakeMainnet } from "./fake-mainnet.js";
import { FakeRpc } from "./fake-rpc.js";

/** docs/PROTOCOL.md, "Whether a payment may exceed the price". */
const fill = (n: number) => new Uint8Array(32).fill(n);
const keypair = deriveMlDsa44Keypair(fill(1));
const keys = { mldsa44: { ...agentFromKeypair(keypair), keypair }, mldsa65: deriveMlDsa65Keypair(fill(2)), ephemeral: false };
const agent = agentFromKeypair(deriveMlDsa44Keypair(fill(5)));
const buyer = mainnetWalletFromSecretKey(fill(21));
const [seller, partner] = [mainnetWalletFromSecretKey(fill(22)).address, mainnetWalletFromSecretKey(fill(23)).address];
const authorizationKey = deriveMlDsa65Keypair(fill(24));
const URL_A = "https://shop.test/report";
const API = "https://facilitator.test/api/v1";
const PRICE = 1_000_000n;

let chain: FakeMainnet;
let facilitator: Facilitator;
beforeEach(() => {
  chain = new FakeMainnet();
  chain.sol.set(buyer.address, 1_000_000_000n);
  facilitator = createFacilitator({ keys, rpc: new FakeRpc(), store: new MemoryPaymentStore(), mainnetRpc: chain.rpc(), payTo: seller, autoAirdrop: false });
});

const shop = (network: typeof NETWORK_EDGENET_PQ | typeof NETWORK_MAINNET_BRIDGE) => {
  const paywall = createPaywall({ networks: [network], payTo: seller, priceLamports: PRICE, facilitator });
  return (init?: RequestInit) => paywall(new Request(URL_A, init), () => new Response("report"));
};
async function show(open: ReturnType<typeof shop>, paymentPayload: PaymentPayload) {
  const response = await open({ method: "POST", headers: { "payment-signature": "body", "content-type": "application/json" }, body: JSON.stringify({ paymentPayload }) });
  const header = response.headers.get("x-pq402-receipt");
  const { error } = response.status === 402 ? ((await response.json()) as { error?: string }) : {};
  return { status: response.status, error, amount: header && decodeHeaderJson<SignedDeliveryReceipt>(header).fields.amount };
}

describe("on Edgenet", () => {
  /** Signs a transfer of `sent`, and says that it accepts the seller's terms. */
  const sign = async (terms: PaymentRequirements, sent: PaymentRequirements): Promise<PaymentPayload> => {
    const required = { x402Version: 2 as const, resource: { url: URL_A }, accepts: [sent] };
    return { ...(await createPaymentPayload({ required, requirements: sent, keys: { agent } })), accepted: terms };
  };

  it.each([[-1n, 402, "insufficient_amount", null], [0n, 200, undefined, "1000000"], [500n, 200, undefined, "1000000"]] as const)(
    "a paywall answers a payment that is off by %s lamports with %s, and the receipt has the price", async (more, status, error, amount) => {
      const open = shop(NETWORK_EDGENET_PQ);
      const [terms] = (await readTerms(await open())).accepts as [PaymentRequirements];
      const payment = await sign(terms, { ...terms, amount: String(PRICE + more) });
      expect(await show(open, payment)).toEqual({ status, error, amount });
    });

  it("a split payment has to be exact", async () => {
    const [plain] = (await readTerms(await shop(NETWORK_EDGENET_PQ)())).accepts as [PaymentRequirements];
    const split = (total: bigint): PaymentRequirements => ({
      ...plain, scheme: SCHEME_EXACT_SPLIT, payTo: PAY_TO_SPLITS, amount: String(total),
      extra: { ...plain.extra, splits: splitAmounts(total, [{ payTo: seller, bps: 9_000 }, { payTo: partner, bps: 1_000 }]) },
    });
    const terms = split(PRICE);
    const verify = async (sent: PaymentRequirements) => facilitator.verify({ x402Version: 2, paymentPayload: await sign(terms, sent), paymentRequirements: terms });
    expect(await verify(terms)).toMatchObject({ isValid: true });
    expect(await verify(split(PRICE + 500n))).toMatchObject({ isValid: false, invalidReason: "split_mismatch" });
  });
});

describe("in Bridge Mode", () => {
  /** Authorizes one amount and sends another. */
  async function pay(open: ReturnType<typeof shop>, authorized: bigint, sent: bigint, bindTransaction = false): Promise<PaymentPayload> {
    const { payload } = await prepareBridgePayment(URL_A, await open(), {
      wallet: buyer, authorizationKey, rpc: chain.rpc(), maxLamports: PRICE, api: API, bindTransaction, fetch: async () => Response.json(await facilitator.getStatus()),
    });
    const body = payload.payload as Extract<PaymentPayload["payload"], { authorization: unknown }>;
    const authorization = signBridgeAuthorization({ ...body.authorization.fields, amount: String(authorized) }, authorizationKey);
    const recentBlockhash = (await chain.rpc().getLatestBlockhash()).blockhash;
    const wire = await buyer.signTransaction(buildBridgeTransaction({ payer: buyer.address, payTo: seller, asset: "SOL", amount: sent, authorizationHash: authorization.hash, recentBlockhash }));
    return { ...payload, payload: { ...body, authorization, transaction: await chain.rpc().sendTransaction(wire) } };
  }

  it.each([
    ["more than was authorized", PRICE, PRICE + 500n, 200, undefined, "1000500"],
    ["more, as authorized", PRICE + 500n, PRICE + 500n, 200, undefined, "1000500"],
    ["the price, though more was authorized", PRICE + 500n, PRICE, 402, "insufficient_amount", null],
  ] as const)("a paywall judges a transfer of %s, and the receipt has what was sent", async (_, authorized, sent, status, error, amount) => {
    const open = shop(NETWORK_MAINNET_BRIDGE);
    expect(await show(open, await pay(open, authorized, sent))).toEqual({ status, error, amount });
  });

  it("a transfer has to be the exact one if the authorization names its digest", async () => {
    const open = shop(NETWORK_MAINNET_BRIDGE);
    expect(await show(open, await pay(open, PRICE, PRICE, true))).toMatchObject({ status: 200, amount: "1000000" });
    expect(await show(open, await pay(open, PRICE, PRICE + 500n, true))).toMatchObject({ status: 402, error: "transaction_digest_mismatch" });
  });
});
