import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentFromKeypair, base58Encode, bytesToBase64, createSessionClient, deriveMlDsa44Keypair, encodeHeaderJson, generateMlDsa65Keypair, mainnetWalletFromSecretKey, NETWORK_EDGENET_PQ, NETWORK_MAINNET_BRIDGE, signDeliveryReceipt, type DeliveryReceiptFields } from "@pq402xyz/sdk";
import { MAINNET_TOOLS } from "../src/lib/agent-chat-rules";
import { payOnMainnet } from "../src/lib/agent-mainnet-client";
import { askPrice, payWithCertificate, RunError, serverNow } from "../src/lib/agent-policy-client";
import { runLivePayment } from "../src/lib/live-payment";
import { payAndRun } from "../src/lib/paid-client";
import { paidEndpoints } from "../src/lib/paid-endpoints";
import { api, askAgainIn, CheckoutError, getQuote, receiptKey as fetchReceiptKey, submit } from "../src/lib/pay-client-flow";
import { shownStatus } from "@/components/pay/Checkout";
import { nextQrState, qrWords } from "@/components/pay/CheckoutQr";
import { recorder } from "../src/lib/sandbox-client";
import { spendSession } from "../src/lib/session-client";
import { recheckTestNetwork } from "../src/lib/test-network-client";
import { connectWallet, type StandardWallet } from "../src/lib/wallet-standard";
import { receiptKey } from "./stub-edgenet";

/** A real server on this computer that stops in the middle: before it answers, or after the headers. Only the clock is moved. */
const seed = (n: number) => new Uint8Array(32).fill(n);
const shop = mainnetWalletFromSecretKey(seed(41)).address, payer = base58Encode(agentFromKeypair(deriveMlDsa44Keypair(seed(3))).address);
const id = "pl_1111111111111111";
const { fetch: realFetch, setTimeout: realTimeout } = globalThis;
let server: Server, base: string, answer: RequestListener, requests: { path: string; body: string }[];

const silence: RequestListener = () => undefined;
const headersOnly = (status = 200, headers: Record<string, string> = {}): RequestListener => (_, response) => { response.writeHead(status, { "content-type": "application/json", ...headers }); response.write("{"); };
const say = (response: Parameters<RequestListener>[1], status: number, body: unknown) => { response.writeHead(status, { "content-type": "application/json" }); response.end(JSON.stringify(body)); };

beforeEach(async () => {
  requests = [];
  server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += String(chunk); }).on("end", () => { requests.push({ path: request.url!, body }); answer(request, response); });
  });
  await new Promise<void>((done) => { server.listen(0, "127.0.0.1", done); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const kept = new Map<string, string>();
  const storage = { get length() { return kept.size; }, key: (i: number) => [...kept.keys()][i] ?? null, getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key) };
  vi.stubGlobal("window", { location: { origin: base, hostname: "127.0.0.1" }, sessionStorage: storage, localStorage: storage });
  vi.stubGlobal("location", { origin: base });
  vi.stubGlobal("fetch", (input: string, init?: RequestInit) => realFetch(new URL(input, base), init));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(async () => {
  vi.useRealTimers(); vi.unstubAllGlobals();
  server.closeAllConnections();
  await new Promise((done) => { server.close(done); });
});

const WAITING = "still waiting after four minutes";
/** What `work` came to, or that it was still waiting. The clock moves only once the server has the request. */
async function outcome<T>(work: Promise<T>): Promise<T | Error | typeof WAITING> {
  let end: T | Error | undefined;
  void work.then((value) => { end = value; }, (error: Error) => { end = error; });
  for (let seconds = 0; seconds <= 240; seconds += 5) {
    for (let i = 0; i < 4 && end === undefined; i += 1) await new Promise((done) => { realTimeout(done, 10); });
    if (end !== undefined) return end;
    await vi.advanceTimersByTimeAsync(5_000);
  }
  return WAITING;
}

describe("a checkout whose server stops answering", () => {
  const url = "https://pq402.com/api/v1/pay/x", order = { checkoutId: id };
  const payment = { url, payload: { payload: { mode: NETWORK_EDGENET_PQ } }, terms: { scheme: "exact", network: NETWORK_EDGENET_PQ, amount: "5", asset: "SOL", payTo: shop }, payer, transaction: "ab".repeat(32), receiptKey: bytesToBase64(receiptKey.publicKey) };
  const send = () => outcome(submit(id, { v: 1, state: "sent", at: 0, payment, order, credit: null, details: null } as never));

  it.each<[string, RequestListener]>([["at all", silence], ["after the headers of a refusal", headersOnly(402)], ["after the headers of an error", headersOnly(503)], ["after the headers of an answer without a receipt", headersOnly(200)]])("never calls a sent payment unpaid: %s", async (_, stall) => {
    answer = stall;
    expect(await send()).toMatchObject({ name: "CheckoutError", charged: "unknown", message: expect.stringMatching(/may have gone through, so check it before you pay again/) });
    // Sent once. Whether to send the same payment again is for the page.
    expect(requests).toHaveLength(1);
  });
  it.each([
    [429, { error: "rate_limited", message: "Too many requests. Try again in 9 seconds.", charged: "unknown" }], [429, {}], [503, {}],
    [503, { error: "mainnet_unavailable", message: "Mainnet isn’t answering. Send the identical request again. It can’t be paid twice.", charged: "unknown" }],
  ])("says that the payment may have gone through, whatever the refusal says: %s %o", async (status, body) => {
    answer = (_, response) => say(response, status, body);
    const { message } = (await send()) as Error;
    expect(message).toMatch(/The payment may have gone through, so check it before you pay again\.$/);
    expect(message).not.toMatch(/try again/i);
  });
  it("and repeats a refusal that is certain as it is", async () => {
    answer = (_, response) => say(response, 402, { error: "x", message: "Refused.", charged: false });
    expect(await send()).toMatchObject({ message: "Refused.", charged: false });
  });
  it("takes a valid receipt as proof, even if the rest never comes", async () => {
    const fields: DeliveryReceiptFields = { mode: NETWORK_EDGENET_PQ, network: NETWORK_EDGENET_PQ, transaction: payment.transaction, payer, payTo: shop, amount: "5", asset: "SOL", resource: url, settledAt: new Date().toISOString() };
    const receipt = signDeliveryReceipt(fields, receiptKey);
    answer = headersOnly(200, { "X-PQ402-Receipt": encodeHeaderJson(receipt) });
    expect(await send()).toMatchObject({ receipt: { id: receipt.hash, receipt: { fields } }, redirectUrl: null });
  });
  it.each<[string, RequestListener]>([["at all", silence], ["after the headers", headersOnly(402)]])("ends the wait for a price and for a key: %s", async (_, stall) => {
    answer = stall;
    const offline = { name: "CheckoutError", code: "offline", charged: false };
    expect(await outcome(getQuote(id, NETWORK_EDGENET_PQ, {}))).toMatchObject(offline);
    expect(await outcome(api("/pay/qr/qa_1/status"))).toMatchObject(offline);
    expect(await outcome(fetchReceiptKey({} as never))).toMatchObject(offline);
  });
});

it("a look at the test network that never ends doesn’t stop the next one", async () => {
  answer = silence;
  recheckTestNetwork();
  await outcome(new Promise((done) => { setTimeout(done, 21_000); }));
  recheckTestNetwork();
  await outcome(new Promise((done) => { setTimeout(done, 21_000); }));
  expect(requests.map(({ path }) => path)).toEqual(["/api/v1/status", "/api/v1/status"]);
});

describe("what the buyer is told", () => {
  const open = (retryAfter = 0) => new CheckoutError("no_answer", "", "unknown", retryAfter);
  it("the page asks again by itself for two minutes, whatever the server wants, and then says so", () => {
    expect(askAgainIn(open(), 0)).toBe(3_000);
    expect(askAgainIn(open(10), 60_000)).toBe(10_000);
    expect(askAgainIn(open(), 118_000)).toBeNull();
    expect(askAgainIn(open(3_600), 0)).toBeNull();
    expect(askAgainIn(new CheckoutError("invalid_receipt", "", "unknown"), 0)).toBeNull();
  });
  it("a QR code that may be paid isn't offered again", () => {
    expect(qrWords("waiting", false, true)).toMatch(/^Scan the code/);
    for (const words of [qrWords("waiting", true, true), qrWords("processing", true, true), qrWords("processing", false, true), qrWords("paid", false, true), qrWords("paid", true, false)]) {
      expect(words).toMatch(/don’t pay again/i);
      expect(words).not.toMatch(/scan/i);
    }
    // A server that is behind can miss what another one saw.
    expect([nextQrState("processing", "waiting"), nextQrState("paid", "waiting"), nextQrState("waiting", "waiting")]).toEqual(["processing", "paid", "waiting"]);
    expect([nextQrState("processing", "failed"), nextQrState("processing", "expired"), nextQrState("waiting", "processing")]).toEqual(["failed", "expired", "processing"]);
  });
  it("a session that expires while it may be paid stays on the page", () => {
    expect(shownStatus("open", true, true)).toBe("open");
    expect([shownStatus("open", true, false), shownStatus("open", false, false), shownStatus("paid", true, true)]).toEqual(["expired", "open", "paid"]);
  });
});

describe("a wallet that never answers", () => {
  const never = () => new Promise<never>(() => undefined);
  const wallet = (connect: () => Promise<unknown>) => ({ name: "Quiet", icon: "", chains: ["solana:mainnet"], accounts: [], features: { "standard:connect": { connect }, "solana:signTransaction": { signTransaction: never } } }) as unknown as StandardWallet;
  const quiet = { name: "WalletError", code: "failed", message: expect.stringMatching(/^Quiet didn’t finish\. Nothing was sent\./) };
  it("while it connects", async () => { expect(await outcome(connectWallet(wallet(never)))).toMatchObject(quiet); });
  it("while it signs", async () => {
    const connected = await connectWallet(wallet(async () => ({ accounts: [{ address: shop, chains: ["solana:mainnet"] }] })));
    expect(await outcome(connected.signTransaction(new Uint8Array(3)))).toMatchObject(quiet);
  });
});

describe("the agent's payments", () => {
  const order = { endpoint: "edgenet/slot" as never, amount: 5 };
  const agent = agentFromKeypair(deriveMlDsa44Keypair(seed(3)));
  const server44 = agentFromKeypair(deriveMlDsa44Keypair(seed(4)));
  const edgenet = (path: string, amount = "5") => ({ x402Version: 2, resource: { url: `${base}${path}` }, accepts: [{ scheme: "exact", network: NETWORK_EDGENET_PQ, amount, asset: "SOL", payTo: payer, maxTimeoutSeconds: 60, extra: { feePayer: base58Encode(server44.address), feePayerPublicKey: bytesToBase64(server44.publicKey), feePayerBump: server44.bump, recentBlockhash: base58Encode(crypto.getRandomValues(new Uint8Array(32))), signatureScheme: "ml-dsa-44" } }] });

  it("end the wait before anything is signed", async () => {
    answer = silence;
    expect(await outcome(askPrice(order))).toBeInstanceOf(TypeError);
    // Falls back to this computer's clock.
    expect(await outcome(serverNow())).toEqual(expect.any(Number));
  });
  it.each<[string, RequestListener]>([["at all", silence], ["after the headers", headersOnly(200)], ["after the headers of an error", headersOnly(503)]])("are unknown, with their transaction, when the server stops: %s", async (_, stall) => {
    answer = stall;
    let transaction: string | undefined;
    const end = await outcome(payWithCertificate(order, edgenet("/x") as never, agent, {} as never, undefined, (_signed, sent) => { transaction = sent; }));
    expect(end).toBeInstanceOf(RunError);
    expect(end).toMatchObject({ outcome: "unknown" });
    expect(transaction).toMatch(/^[0-9a-f]{64}$/);
  });
  it.each<[string, RequestListener]>([["at all", silence], ["after the headers", headersOnly(200)], ["after the headers of an error", headersOnly(503)]])("on Mainnet keep the proof when the server stops: %s", async (_, stall) => {
    const signer = mainnetWalletFromSecretKey(seed(31)), key = bytesToBase64(receiptKey.publicKey);
    answer = (request, response) => {
      if (request.url === "/api/v1/status") return say(response, 200, { receiptPublicKey: key, modes: [NETWORK_MAINNET_BRIDGE], replayProtection: { ready: true } });
      if (request.method === "POST") return stall(request, response);
      const { path, price } = MAINNET_TOOLS.read_solana;
      return say(response, 402, { x402Version: 2, resource: { url: `${base}${path}` }, accepts: [{ scheme: "exact", network: NETWORK_MAINNET_BRIDGE, amount: String(price.USDC), asset: "USDC", payTo: shop, maxTimeoutSeconds: 60, extra: { submit: "server", receiptPublicKey: key, recentBlockhash: base58Encode(seed(9)), lastValidBlockHeight: 1_150 } }] });
    };
    const wallet = { name: "Test wallet", address: signer.address, signTransaction: async (bytes: Uint8Array) => signer.signTransaction(bytes) };
    expect(await outcome(payOnMainnet({ tool: "read_solana", asset: "USDC", limit: 1_000_000, authorizationKey: generateMlDsa65Keypair(), wallet }))).toMatchObject({ kind: "unknown", reason: expect.stringMatching(/may have gone through/), proof: { transaction: expect.any(String) } });
  });
  it("on Mainnet end before the wallet is asked", async () => {
    answer = headersOnly(402);
    expect(await outcome(payOnMainnet({ tool: "read_solana", asset: "USDC", limit: 1_000_000, authorizationKey: generateMlDsa65Keypair(), wallet: { name: "W", address: shop, signTransaction: async (bytes) => bytes } }))).toMatchObject({ kind: "failed", reason: expect.stringMatching(/nothing was paid/) });
  });

  /** Everything works until the payment is sent. */
  const untilPaid = (path: string, amount: string, stall: RequestListener): RequestListener => (request, response) => {
    if (request.url === "/api/v1/demo/faucet") return say(response, 200, { signature: "s" });
    return requests.at(-1)!.body.includes("paymentPayload") ? stall(request, response) : say(response, 402, edgenet(path, amount));
  };
  it.each<[string, RequestListener]>([["at all", silence], ["after the headers", headersOnly(200)], ["after the headers of an error", headersOnly(504)]])("in the directory and in the demo name the transaction: %s", async (_, stall) => {
    const [endpoint] = paidEndpoints;
    answer = untilPaid(endpoint!.path, endpoint!.lamports, stall);
    expect(await outcome(payAndRun(endpoint!, {}, false, () => undefined))).toMatchObject({ name: "Error", transaction: expect.stringMatching(/^[0-9a-f]{64}$/), message: expect.stringMatching(/may have settled/) });
    answer = untilPaid("/api/v1/demo/protected", "5", stall);
    expect(await outcome(runLivePayment())).toMatchObject({ message: expect.stringMatching(/may still settle\. Its ID is [0-9a-f]{64}\.$/) });
  });
});

describe("a session whose server stops answering", () => {
  it("ends every request of the sandbox, also the one that asks for the refund", async () => {
    for (const stall of [silence, headersOnly()]) {
      answer = stall;
      expect(await outcome(recorder(() => undefined).send("close", "/api/v1/sessions/close", "Close the session", {}))).toBeInstanceOf(TypeError);
    }
  });
  it("doesn't wait forever for a refusal, so the deposit can be refunded", async () => {
    answer = silence;
    const real = createSessionClient({ wallet: agentFromKeypair(deriveMlDsa44Keypair(seed(3))), api: `${base}/api/v1` });
    const state = { sessionId: "ab".repeat(32), facilitator: payer, cap: 1_000n, spent: 0n, nonce: 0, calls: 0, closed: false, prices: {} };
    const client = { sessionKey: real.sessionKey, state, call: async () => ({ lamports: "1", voucher: { fields: { amount: "1" } }, roundTripMs: 1, serverMs: 1, result: { bytes: 1, maxBytes: 1 } }) };
    expect(await outcome(spendSession({ client: client as never, payer }, 2, () => undefined))).toBeInstanceOf(TypeError);
  });
});
