import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createPq402Tool } from "../src/agents/index.js";
import {
  agentFromKeypair,
  base58Encode,
  bytesToBase64,
  createPaymentPayload,
  createPq402Client,
  createSessionClient,
  deriveMlDsa44Keypair,
  deriveMlDsa65Keypair,
  encodeHeaderJson,
  mainnetWalletFromSecretKey,
  NETWORK_EDGENET_PQ,
  NETWORK_LOCAL_SIM,
  NETWORK_MAINNET_BRIDGE,
  payCheckout,
  prepareBridgePayment,
  preparePayment,
  selectRequirement,
  usableOffers,
  type PaymentRequired,
  type PaymentRequirements,
} from "../src/index.js";

const fill = (n: number) => new Uint8Array(32).fill(n);
const signer = agentFromKeypair(deriveMlDsa44Keypair(fill(3)));
const holder = agentFromKeypair(deriveMlDsa44Keypair(fill(1)));
const receiptPublicKey = bytesToBase64(deriveMlDsa65Keypair(fill(2)).publicKey);
const authorizationKey = deriveMlDsa65Keypair(fill(24));
const wallet = mainnetWalletFromSecretKey(fill(21));
const feePayer = base58Encode(holder.address);

/** The terms of an honest seller. On Mainnet it sends the transfer itself, so nothing here needs an RPC server. */
const offer = (network: string): PaymentRequirements => ({
  scheme: "exact", network, amount: "1000", asset: "SOL", payTo: mainnetWalletFromSecretKey(fill(22)).address, maxTimeoutSeconds: 60,
  extra: {
    feePayer, feePayerPublicKey: bytesToBase64(holder.publicKey), feePayerBump: holder.bump, recentBlockhash: base58Encode(fill(5)), receiptPublicKey,
    ...(network === NETWORK_MAINNET_BRIDGE && { submit: "server", lastValidBlockHeight: 250 }),
  },
});

// A client asks the test network for a blockhash if the terms have none. The real network can end at any time.
beforeAll(() => { vi.stubGlobal("fetch", async () => Response.json({ jsonrpc: "2.0", id: 1, result: { value: { blockhash: base58Encode(fill(5)), lastValidBlockHeight: 250 } } })); });
afterAll(() => { vi.unstubAllGlobals(); });

const SIGNING = "Stopped where it would sign";
/** Runs a client against a seller that answers with `accepts`. Says which terms it was about to sign, or why it refused. */
type Client = (url: string, accepts: unknown[]) => Promise<{ signing: unknown } | { refused: Error }>;
function client(run: (url: string, fetchImpl: typeof fetch, stop: (terms: unknown) => never) => Promise<unknown>): Client {
  return async (url, accepts) => {
    let signing: unknown;
    const stop = (terms: unknown): never => {
      signing = terms;
      throw new Error(SIGNING);
    };
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) =>
      String(input).endsWith("/status")
        ? Response.json({ receiptPublicKey, facilitator: { address: feePayer }, modes: [NETWORK_MAINNET_BRIDGE] })
        : new Response("{}", { status: 402, headers: { "PAYMENT-REQUIRED": encodeHeaderJson({ x402Version: 2, resource: { url }, accepts }) } }));
    const refused = await run(url, fetchImpl, stop).then(() => expect.fail("It paid"), (error: Error) => error);
    return signing === undefined ? { refused } : { signing };
  };
}

const beforeSign = (stop: (terms: unknown) => never) => ({ terms }: { terms: unknown }) => stop(terms);
const bridge = { wallet, authorizationKey };
const agentTool = (fetchImpl: typeof fetch, stop: (terms: unknown) => never, url: string) =>
  createPq402Tool({
    allowedOrigins: [new URL(url).origin], maxPerCall: 1_000n, budget: 1_000n, signer, fetch: fetchImpl, beforeEdgenetSign: stop,
    mainnet: { ...bridge, maxPerCall: { lamports: 1_000n }, budget: { lamports: 1_000n }, beforeSign: beforeSign(stop) },
  }).execute({ url, method: "GET" }).then(({ error }) => Promise.reject(new Error(error?.code)));

const MALFORMED = "Malformed offer, or unsupported payment flow or asset transfer method";
const SHOP = "https://shop.test/report";
const CLIENTS: [name: string, url: string, network: string, run: Client, empty: string][] = [
  ["createPq402Client", SHOP, NETWORK_EDGENET_PQ, client((url, fetchImpl, stop) => createPq402Client({ keys: { agent: signer }, fetch: fetchImpl, beforeEdgenetSign: stop }).fetch(url)), MALFORMED],
  ...([[SHOP, NETWORK_EDGENET_PQ], ["http://localhost/report", NETWORK_LOCAL_SIM]] as const).map(([at, network]): (typeof CLIENTS)[number] =>
    ["preparePayment", at, network, client(async (url, fetchImpl, stop) => preparePayment(url, await fetchImpl(url), { signer, fetch: fetchImpl, beforeEdgenetSign: stop })), MALFORMED]),
  ["prepareBridgePayment", SHOP, NETWORK_MAINNET_BRIDGE, client(async (url, fetchImpl, stop) => prepareBridgePayment(url, await fetchImpl(url), { ...bridge, maxLamports: 1_000n, fetch: fetchImpl, beforeSign: beforeSign(stop) })), "The server doesn't accept Bridge Mode payments in SOL or USDC"],
  ...[NETWORK_EDGENET_PQ, NETWORK_MAINNET_BRIDGE].map((network): (typeof CLIENTS)[number] =>
    ["createPq402Tool", SHOP, network, client((url, fetchImpl, stop) => agentTool(fetchImpl, stop, url)), "unsupported_terms"]),
];

/** Items of a server's list that no client can pay. */
const NOT_OFFERS = [null, 0, 1e308, true, "", NETWORK_EDGENET_PQ, [], [null], {}, { network: null }, { network: [NETWORK_EDGENET_PQ] }, { extra: null }];
const INCOMPLETE = [{ network: NETWORK_EDGENET_PQ }, { ...offer(NETWORK_MAINNET_BRIDGE), amount: ["1000"] }, { ...offer(NETWORK_EDGENET_PQ), payTo: null }];

it("picks from the rest of the list, in the server's order", () => {
  const [first, second] = [offer(NETWORK_MAINNET_BRIDGE), offer(NETWORK_EDGENET_PQ)];
  const accepts = [null, first, {}, second, 1] as PaymentRequirements[];
  const required: PaymentRequired = { x402Version: 2, resource: { url: SHOP }, accepts };
  expect(usableOffers(accepts)).toEqual([first, second]);
  expect(selectRequirement(required)).toBe(second);
  expect(selectRequirement(required, NETWORK_MAINNET_BRIDGE)).toBe(first);
});

it("createPaymentPayload refuses malformed terms that were picked without the check", async () => {
  const beforeEdgenetSign = vi.fn();
  for (const change of [{ payTo: undefined }, { payTo: null }, { amount: ["1000"] }, { asset: {} }]) {
    const requirements = { ...offer(NETWORK_EDGENET_PQ), ...change } as unknown as PaymentRequirements;
    const required = { x402Version: 2, resource: { url: SHOP }, accepts: [requirements] };
    await expect(createPaymentPayload({ required, requirements, keys: { agent: signer }, beforeEdgenetSign })).rejects.toThrow(MALFORMED);
  }
  expect(beforeEdgenetSign).not.toHaveBeenCalled();
});

it.each(CLIENTS)("%s at %s skips what can't be an offer on %s, and refuses if nothing else is left", async (name, url, network, run, empty) => {
  const good = offer(network);
  const alone = await run(url, [good]);
  expect(alone).toHaveProperty("signing");
  for (const item of [...NOT_OFFERS, ...INCOMPLETE]) {
    // An agent never pays real money because an offer of test money can't be used.
    const strict = name === "createPq402Tool" && network === NETWORK_MAINNET_BRIDGE && (item as { network?: unknown } | null)?.network === NETWORK_EDGENET_PQ;
    const outcome = strict ? { refused: expect.objectContaining({ message: empty }) } : { signing: expect.objectContaining({ network }) };
    for (const accepts of [[item, good], [good, item], [item, item, good]]) expect(await run(url, accepts), JSON.stringify(item)).toEqual(outcome);
  }
  for (const item of NOT_OFFERS) expect(await run(url, [item]), JSON.stringify(item)).toEqual({ refused: expect.objectContaining({ message: empty }) });
  // Bridge Mode has another message for another network or asset.
  for (const item of INCOMPLETE) expect([empty, MALFORMED]).toContain(((await run(url, [item])) as { refused?: Error }).refused?.message);
});

const session = client((url, fetchImpl, stop) =>
  createSessionClient({ wallet: signer, api: new URL(url).origin, receiptKey: receiptPublicKey, fetch: fetchImpl, beforeEdgenetSign: stop }).open({ cap: 1_000 }));
const sessionOffer = (): PaymentRequirements => {
  const terms = offer(NETWORK_EDGENET_PQ);
  return { ...terms, payTo: feePayer, extra: { ...terms.extra, session: { maxLifetimeSeconds: 3_600, serverTime: "2026-12-28T00:00:00.000Z", endpoints: { "txv2/size": "10000" } } } };
};
const CHECKOUT = "pl_abcdefghijkmnopq";
const checkout = client((url, fetchImpl, stop) => payCheckout(CHECKOUT, { signer, api: url.slice(0, url.indexOf("/pay/")), fetch: fetchImpl, beforeEdgenetSign: stop }));

/** As text, because `__proto__` is an ordinary key only in JSON. */
const JUNK = [
  "null", "0", "-1", "1.5", "1000", "1e308", "true", '""', '"x"', '"1000"', `"${"9".repeat(400)}"`, `"${"1".repeat(44)}"`, "[]", "[null]", '["1000"]', '["SOL"]', "{}", '{"length":32}',
  '{"toString":1}', '[{"toString":1}]', '{"toString":null,"valueOf":null}', '{"__proto__":null}', '{"__proto__":{"network":"solana-edgenet-pq"},"constructor":null,"hasOwnProperty":1}', "[".repeat(3_000) + "]".repeat(3_000),
];
type Spot = [holder: Record<string, unknown>, key: string];
const spots = (value: unknown): Spot[] =>
  value && typeof value === "object" ? Object.keys(value).flatMap((key) => [[value as Record<string, unknown>, key] as Spot, ...spots((value as Record<string, unknown>)[key])]) : [];

it.each([
  ...CLIENTS.filter(([name]) => name !== "createPq402Tool").map(([name, url, network, run]) => [name, network, url, run, () => offer(network)] as const),
  ["createSessionClient", NETWORK_EDGENET_PQ, SHOP, session, sessionOffer] as const,
  ["payCheckout", NETWORK_EDGENET_PQ, `https://shop.test/api/v1/pay/${CHECKOUT}`, checkout, () => offer(NETWORK_EDGENET_PQ)] as const,
])("%s on %s refuses every malformed field with an error of its own, and never signs for one that says what is paid", async (_, __, url, run, make) => {
  expect(await run(url, [make()])).toHaveProperty("signing");
  for (let index = 0; index < spots(make()).length; index += 1) {
    for (const junk of [undefined, ...JUNK]) {
      const terms = make();
      const [holder, key] = spots(terms)[index]!;
      if (junk === undefined) delete holder[key];
      else holder[key] = JSON.parse(junk);
      const label = `${key}: ${junk?.slice(0, 60)}`;
      const result = await run(url, [terms]);
      if ("refused" in result) {
        for (const raw of [TypeError, RangeError, SyntaxError]) expect(result.refused, label).not.toBeInstanceOf(raw);
      } else for (const name of ["scheme", "network", "amount", "asset", "payTo"] as const) expect(typeof terms[name], label).toBe("string");
    }
  }
}, 60_000);
