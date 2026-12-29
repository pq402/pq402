import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, request as httpRequest, type IncomingHttpHeaders, type RequestOptions } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startSimulator } from "../src/cli/dev/server.js";
import { run } from "../src/cli/run.js";
import {
  agentFromKeypair,
  attachSignature,
  base58Encode,
  base64ToBytes,
  buildDualSignedPaymentMessage,
  bytesToBase64,
  concatBytes,
  createFacilitator,
  createPaywall,
  createPq402Client,
  decodeHeaderJson,
  deriveMlDsa44Keypair,
  deriveMlDsa65Keypair,
  EdgenetRpc,
  encodeHeaderJson,
  Facilitator,
  HEADER_PAYMENT_REQUIRED,
  HEADER_PQ402_RECEIPT,
  MAX_TX_V2_BYTES,
  NETWORK_EDGENET_PQ,
  NETWORK_LOCAL_SIM,
  parseTransactionV2,
  preparePayment,
  recoverReceipt,
  sendPayment,
  verifyDeliveryReceipt,
  withPq402Paywall,
  type FacilitatorRequest,
  type FacilitatorStatus,
  type PaymentRequired,
  type PreparedPayment,
  type SettleResult,
  type SignedDeliveryReceipt,
  type VerifyResult,
} from "../src/index.js";
import { FakeRpc } from "./fake-rpc.js";

const fill = (n: number) => new Uint8Array(32).fill(n);
const shop = base58Encode(fill(7));
const realFetch = globalThis.fetch;

let dir: string;
/** Requests that would have left this computer. The SDK handles many failures, so throwing isn't enough. */
let outside: string[];
let cleanups: Array<() => Promise<unknown>>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pq402-dev-"));
  outside = [];
  cleanups = [];
  vi.stubGlobal("fetch", (async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
      outside.push(url.href);
      throw new TypeError(`Not offline: ${url.href}`);
    }
    return realFetch(input, init);
  }) satisfies typeof fetch);
});
afterEach(async () => {
  await Promise.all(cleanups.map((cleanup) => cleanup()));
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
  expect(outside).toEqual([]);
});

async function cli(...args: string[]) {
  let stdout = "";
  let stderr = "";
  const code = await run(args, {
    fetch: globalThis.fetch,
    stdout: (data) => (stdout += typeof data === "string" ? data : new TextDecoder().decode(data)),
    stderr: (text) => (stderr += text),
    stdin: async () => "",
    untilStopped: async () => undefined,
  });
  return { code, stdout, stderr };
}

/** Runs `pq402 dev` until it is stopped, as Ctrl+C would. */
async function dev(port = "0") {
  let stdout = "";
  let stop!: () => void;
  let ready!: () => void;
  const stopped = new Promise<void>((resolve) => (stop = resolve));
  const started = new Promise<void>((resolve) => (ready = resolve));
  const exit = run(["dev", "--port", port], {
    fetch: () => Promise.reject(new Error("pq402 dev makes no requests")),
    stdout: (data) => {
      stdout += String(data);
      if (stdout.includes("Ctrl+C")) ready();
    },
    stderr: (text) => (stdout += text),
    stdin: async () => "",
    untilStopped: () => stopped,
  });
  await Promise.race([started, exit]);
  const end = () => {
    stop();
    return exit;
  };
  cleanups.push(end);
  const origin = /http:\/\/localhost:\d+/.exec(stdout)?.[0] ?? "";
  return { origin, api: `${origin}/api/v1`, rpc: new EdgenetRpc({ url: `${origin}/rpc` }), output: () => stdout, stop: end };
}

const post = (url: string, body: unknown) =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function prepare(origin: string, signer = agentFromKeypair(deriveMlDsa44Keypair(fill(3)))): Promise<PreparedPayment> {
  await post(`${origin}/api/v1/demo/faucet`, { address: base58Encode(signer.address) });
  return preparePayment(`${origin}/protected`, await fetch(`${origin}/protected`), { signer });
}

const envelope = ({ payload, terms }: PreparedPayment): FacilitatorRequest => ({
  x402Version: 2,
  paymentPayload: payload,
  paymentRequirements: terms,
});

/** A copy of the payment with other transaction bytes. */
function withTransaction(payment: PreparedPayment, wire: Uint8Array): PreparedPayment {
  const copy = structuredClone(payment);
  (copy.payload.payload as { transaction: string }).transaction = bytesToBase64(wire);
  return copy;
}
const wireOf = (payment: PreparedPayment) => base64ToBytes((payment.payload.payload as { transaction: string }).transaction);

/** Sends a request that fetch would not, such as one with another Host header. */
function raw(origin: string, options: RequestOptions, write?: (chunk: (size: number) => void) => void) {
  return new Promise<{ status?: number; headers: IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const req = httpRequest(origin, options, (res) => {
      let body = "";
      res.on("data", (data) => (body += data));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on("error", reject);
    write?.((size) => void req.write(Buffer.alloc(size, 32)));
    req.end();
  });
}

describe("pq402 dev", () => {
  it("is paid by pq402 pay, offline, and never calls it real", async () => {
    const { origin, api, output } = await dev();
    expect(output()).toContain("no real network, SOL or value");
    const receiptFile = join(dir, "receipt.json");
    const paid = await cli("pay", `${origin}/protected`, "--receipt", receiptFile);
    expect(paid.code).toBe(0);
    expect(JSON.parse(paid.stdout)).toMatchObject({ ok: true, simulated: true, network: NETWORK_LOCAL_SIM });
    expect(paid.stderr).toContain("1000 lamports of simulated SOL");
    expect(paid.stderr).toContain("signed by the local simulator");
    expect(paid.stderr).not.toMatch(/edgenet|test SOL/i);

    const receipt = JSON.parse(readFileSync(receiptFile, "utf8")) as SignedDeliveryReceipt;
    expect(receipt.fields).toMatchObject({ mode: NETWORK_LOCAL_SIM, network: NETWORK_LOCAL_SIM, resource: `${origin}/protected` });
    expect(output()).toContain(`settled 1000 lamports of simulated SOL, transaction ${receipt.fields.transaction}\n`);

    const { receiptPublicKey } = (await (await fetch(`${api}/status`)).json()) as FacilitatorStatus;
    const unknown = await cli("verify", receiptFile);
    const known = await cli("verify", receiptFile, "--key", receiptPublicKey);
    expect([unknown.code, known.code]).toEqual([3, 0]);
    for (const { stdout } of [unknown, known]) expect(stdout).toContain("proves no real payment");
  });

  it("is paid from a wallet file, and as JSON", async () => {
    const { origin, api } = await dev();
    const key = join(dir, "key.json");
    const { address } = JSON.parse((await cli("keygen", "--out", key, "--json")).stdout) as { address: string };
    const poor = await cli("pay", `${origin}/protected`, "--key", key);
    expect(poor.code).toBe(5);
    expect(poor.stderr).toContain("The output of pq402 dev says why. The payment was simulated, so no real money moved.");
    expect(poor.stderr).not.toContain("890,880");
    await post(`${api}/demo/faucet`, { address, lamports: 5_000 });
    const paid = await cli("pay", `${origin}/protected`, "--key", key, "--json");
    expect(JSON.parse(paid.stdout)).toMatchObject({ status: 200, receiptValid: true, payment: { payer: address, network: NETWORK_LOCAL_SIM } });
  });

  it("is paid again at once from the same wallet", async () => {
    const { origin, api } = await dev();
    const key = join(dir, "key.json");
    const { address } = JSON.parse((await cli("keygen", "--out", key, "--json")).stdout) as { address: string };
    await post(`${api}/demo/faucet`, { address });
    const ids = new Set<string>();
    for (let i = 0; i < 2; i += 1) {
      const paid = await cli("pay", `${origin}/protected`, "--key", key, "--json");
      expect(paid.code).toBe(0);
      ids.add((JSON.parse(paid.stdout) as { payment: { transaction: string } }).payment.transaction);
    }
    expect(ids.size).toBe(2);
  });

  it("is paid by createPq402Client", async () => {
    const { origin, api, rpc } = await dev();
    const agent = agentFromKeypair(deriveMlDsa44Keypair(fill(3)));
    await rpc.requestAirdrop(base58Encode(agent.address), 5_000);
    const response = await createPq402Client({ keys: { agent } }).fetch(`${origin}/api/v1/demo/protected`);
    expect(response.status).toBe(200);
    const { receipt } = (await response.json()) as { receipt: SignedDeliveryReceipt };
    expect(receipt).toEqual(decodeHeaderJson(response.headers.get(HEADER_PQ402_RECEIPT)!));
    const { receiptPublicKey } = (await (await fetch(`${api}/status`)).json()) as FacilitatorStatus;
    expect(verifyDeliveryReceipt(receipt, base64ToBytes(receiptPublicKey)).valid).toBe(true);
  });

  it("reports itself, and nothing of the hosted facilitator", async () => {
    const seed = bytesToBase64(fill(1));
    const hosted = { PQ402_MLDSA44_SEED: seed, PQ402_MLDSA65_SEED: seed, PQ402_PAY_TO: shop, PQ402_AUTO_AIRDROP: "false" };
    for (const [name, value] of Object.entries(hosted)) vi.stubEnv(name, value);
    const warn = vi.spyOn(console, "warn");
    const { origin, api } = await dev();
    const text = await (await fetch(`${api}/status`)).text();
    const status = JSON.parse(text) as FacilitatorStatus;
    expect(status).toMatchObject({
      ok: true,
      origin,
      apiBase: api,
      rpcUrl: `${origin}/rpc`,
      cluster: NETWORK_LOCAL_SIM,
      modes: [NETWORK_LOCAL_SIM],
      facilitator: { ephemeralKeys: true },
    });
    expect(text).not.toMatch(/pq402\.com|edgenet/i);
    expect(status.facilitator.address).not.toBe(base58Encode(agentFromKeypair(deriveMlDsa44Keypair(fill(1))).address));
    expect([shop, status.facilitator.address]).not.toContain(status.payTo);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();

    const supported = (await (await fetch(`${api}/supported`)).json()) as object;
    expect(supported).toMatchObject({ origin, apiBase: api, kinds: [{ network: NETWORK_LOCAL_SIM }] });
    const shown = await cli("status", "--api", api);
    expect(shown.code).toBe(0);
    expect(shown.stdout).toMatch(/network +local-sim, simulated on this computer, slot \d+/);
    expect(shown.stdout).toContain("simulated SOL");
    expect(shown.stdout).not.toMatch(/Solana|test SOL/);
  });

  it("names local-sim in every answer", async () => {
    const { origin, api } = await dev();
    const answers = await Promise.all([
      ...["/", "/protected", "/nothing", "/rpc", "/api/v1/status", "/api/v1/supported", "/api/v1/demo/protected"].map((path) => fetch(origin + path)),
      ...["verify", "settle", "demo/faucet"].flatMap((path) => [post(`${api}/${path}`, {}), fetch(`${api}/${path}`, { method: "POST", body: "{" })]),
      post(`${origin}/rpc`, { jsonrpc: "2.0", id: 7, method: "getHealth" }),
      post(`${origin}/rpc`, { id: 7, method: "getSupply", params: [] }),
      post(`${origin}/rpc`, []),
      fetch(`${origin}/rpc`, { method: "POST", body: "{" }),
    ]);
    for (const response of answers) {
      expect(response.headers.get("x-pq402-network"), response.url).toBe(NETWORK_LOCAL_SIM);
      expect(response.headers.get("access-control-allow-origin")).toBeNull();
      expect(await response.text(), response.url).toContain(NETWORK_LOCAL_SIM);
    }
    expect(answers.map(({ status }) => status)).toEqual([200, 402, 404, 405, 200, 200, 402, 400, 400, 400, 400, 400, 400, 200, 200, 200, 200]);
  });

  it("moves the exact amount and charges the fee to the facilitator", async () => {
    const { origin, api, rpc } = await dev();
    const status = async () => (await (await fetch(`${api}/status`)).json()) as FacilitatorStatus;
    const { facilitator, payTo } = await status();
    const payment = await prepare(origin);
    const balances = () => Promise.all([payment.payer, payTo, facilitator.address].map((address) => rpc.getBalance(address)));
    const before = await balances();
    expect((await sendPayment(payment, { method: "get" })).receiptProblem).toBeNull();
    const after = await balances();
    expect(after.map((balance, index) => balance - before[index]!)).toEqual([-1000n, 1000n, -10_000n]);
    expect((await rpc.getSignatureStatus(payment.transaction))?.err).toBeNull();
  });

  it("takes a signed payment once, one after another or all at once", async () => {
    const { origin, api, rpc, output } = await dev();
    const { payTo } = (await (await fetch(`${api}/status`)).json()) as FacilitatorStatus;
    const first = await prepare(origin);
    expect((await sendPayment(first)).response.status).toBe(200);
    expect((await sendPayment(first)).response.status).toBe(402);
    const again = await post(`${api}/settle`, envelope(first));
    expect([again.status, await again.json()]).toEqual([400, expect.objectContaining({ errorReason: "transaction_replayed", network: NETWORK_LOCAL_SIM })]);
    expect(output()).toContain("refused transaction_replayed");

    const second = await prepare(origin, agentFromKeypair(deriveMlDsa44Keypair(fill(4))));
    const results = await Promise.all(Array.from({ length: 8 }, async () => (await sendPayment(second)).response.status));
    expect(results.sort()).toEqual([200, 402, 402, 402, 402, 402, 402, 402]);
    expect(await rpc.getBalance(payTo)).toBe(2000n);
  });

  it("returns a lost receipt, and still takes the payment only once", async () => {
    const { origin, api, output } = await dev();
    const payment = await prepare(origin);
    expect(await recoverReceipt(payment)).toEqual({ receipt: null, reissued: false, reason: "receipt_not_found" });
    const { receipt } = await sendPayment(payment);
    expect(await recoverReceipt(payment)).toEqual({ receipt, reissued: false, reason: null });
    expect((await post(`${api}/settle`, envelope(payment))).status).toBe(400);
    expect((await sendPayment(payment)).response.status).toBe(402);
    expect((await post(`${api}/settle/recover`, { transaction: payment.transaction })).status).toBe(400);
    expect(((await (await fetch(`${api}/status`)).json()) as FacilitatorStatus).receiptRecovery).toBe(true);
    expect(output()).not.toContain("undefined");
  });

  it("asks the facilitator that the payer chose for a lost receipt, not the seller", async () => {
    const { api } = await dev();
    const status = (await (await fetch(`${api}/status`)).json()) as FacilitatorStatus;
    const terms = (await (await fetch(`${api}/demo/protected`)).json()) as PaymentRequired;
    // The seller's own terms name another place.
    const asked = { api: "https://evil.example/api/v1", facilitatorUrl: "https://evil.example/api/v1" };
    const required = { ...terms, ...asked, resource: { url: "http://localhost:3000/report", ...asked }, accepts: terms.accepts.map((item) => ({ ...item, ...asked, extra: { ...item.extra, ...asked } })) };
    const answer = Response.json(required, { status: 402, headers: { [HEADER_PAYMENT_REQUIRED]: encodeHeaderJson(required) } });
    const payment = await preparePayment("http://localhost:3000/report", answer, { api: `${api}/` });
    expect(payment.api).toBe(api);
    const { transaction } = (await (await post(`${api}/settle`, envelope(payment))).json()) as { transaction: string };
    const calls: string[] = [];
    const spy = ((input: string, init: RequestInit) => (calls.push(input), fetch(input, init))) as typeof fetch;
    expect(await recoverReceipt(payment, { fetch: spy })).toMatchObject({ reason: null, receipt: { fields: { transaction, payTo: status.payTo } } });
    expect(calls).toEqual([`${api}/settle/recover`]);
    // Its own option still wins, and an unsafe address is refused.
    await expect(recoverReceipt(payment, { api: "http://shop.example/api/v1", fetch: spy })).rejects.toThrow("https");
    expect(calls).toHaveLength(1);
  });

  it("answers recovery with the same statuses as the hosted route", async () => {
    const { api } = await dev();
    const recover = vi.spyOn(Facilitator.prototype, "recoverReceipt");
    const statuses: Array<[string, number]> = [["receipt_not_found", 404], ["receipt_unreadable", 410], ["settlement_unknown", 503], ["payment_store_unavailable", 503], ["transaction_failed", 400], ["invalid_payload", 400]];
    for (const [errorReason, status] of statuses) {
      recover.mockResolvedValueOnce({ recovered: false, errorReason, transaction: "", network: NETWORK_LOCAL_SIM });
      const answer = await post(`${api}/settle/recover`, {});
      expect([errorReason, answer.status, answer.headers.get("Retry-After")]).toEqual([errorReason, status, status === 503 ? "5" : null]);
      expect(await answer.json()).toMatchObject({ recovered: false, errorReason });
    }
    recover.mockRestore();
  });

  it("refuses transactions that aren't the agreed payment", async () => {
    const { origin, api, rpc } = await dev();
    const { payTo } = (await (await fetch(`${api}/status`)).json()) as FacilitatorStatus;
    const signer = agentFromKeypair(deriveMlDsa44Keypair(fill(3)));
    const good = await prepare(origin, signer);
    const wire = wireOf(good);
    const messageLength = parseTransactionV2(wire).message.length;
    const signedAgain = (message: Uint8Array) => attachSignature(concatBytes(message, wire.slice(messageLength)), 1, signer);
    const less = buildDualSignedPaymentMessage({
      feePayer: parseTransactionV2(wire).addresses[0]!,
      payer: signer.address,
      payTo: parseTransactionV2(wire).addresses[2]!,
      lamports: 999n,
      recentBlockhash: parseTransactionV2(wire).lifetimeSpecifier,
    }).message;
    const cases: Array<[string, Uint8Array]> = [
      ["invalid_agent_signature", Object.assign(wire.slice(), { [messageLength - 1]: 1 })],
      ["ed25519_signer_not_allowed", concatBytes(wire.slice(0, messageLength + 3734), new Uint8Array(65))],
      ["transaction_too_large", concatBytes(wire, new Uint8Array(MAX_TX_V2_BYTES))],
      ["insufficient_amount", signedAgain(less)],
    ];
    for (const [reason, transaction] of cases) {
      const body = envelope(withTransaction(good, transaction));
      const verified = await post(`${api}/verify`, body);
      expect([verified.status, ((await verified.json()) as VerifyResult).invalidReason]).toEqual([400, reason]);
      const settled = await post(`${api}/settle`, body);
      expect([settled.status, ((await settled.json()) as SettleResult).errorReason]).toEqual([400, reason]);
    }
    expect(await rpc.getBalance(payTo)).toBe(0n);
    expect((await post(`${api}/verify`, envelope(good))).status).toBe(200);
    expect((await post(`${api}/settle`, envelope(good))).status).toBe(200);
  });

  it("refuses a payment without funds, then takes it once there are some", async () => {
    const { origin, api, rpc } = await dev();
    const signer = agentFromKeypair(deriveMlDsa44Keypair(fill(5)));
    const payment = await preparePayment(`${origin}/protected`, await fetch(`${origin}/protected`), { signer });
    const settle = async () => (await (await post(`${api}/settle`, envelope(payment))).json()) as SettleResult;
    expect(await settle()).toMatchObject({ errorReason: "settlement_failed", errorMessage: expect.stringContaining("Insufficient funds") });
    await rpc.requestAirdrop(payment.payer, 1000);
    expect((await settle()).success).toBe(true);
    expect(await rpc.getBalance(payment.payer)).toBe(0n);
  });

  it("refuses a payment whose blockhash has expired", async () => {
    let now = 0;
    const simulator = await startSimulator({ port: 0, now: () => now });
    cleanups.push(() => simulator.close());
    const payment = await prepare(simulator.origin);
    now += 151 * 400;
    const settled = await post(`${simulator.origin}/api/v1/settle`, envelope(payment));
    expect(await settled.json()).toMatchObject({ success: false, errorMessage: expect.stringContaining("Blockhash not found") });
  });
});

describe("the simulator's server", () => {
  it("answers on both loopback addresses and on no other", async () => {
    const { origin } = await dev();
    const { port } = new URL(origin);
    expect((await fetch(`http://127.0.0.1:${port}/`)).status).toBe(200);
    const all = Object.values(networkInterfaces()).flatMap((list) => list ?? []);
    if (all.some(({ address }) => address === "::1")) expect((await fetch(`http://[::1]:${port}/`)).status).toBe(200);
    for (const { address } of all.filter(({ internal, family }) => !internal && family === "IPv4")) {
      await expect(raw(`http://${address}:${port}/`, { headers: { host: `localhost:${port}` } })).rejects.toThrow();
    }
  });

  it("refuses other Host headers, so a website can't reach it through DNS", async () => {
    const { origin } = await dev();
    const { port, host } = new URL(origin);
    for (const name of ["evil.example", `evil.example:${port}`, "localhost", "localhost:1", `localhost.evil.example:${port}`]) {
      const { status, headers, body } = await raw(origin, { path: "/api/v1/status", headers: { host: name } });
      expect([name, status, JSON.parse(body)]).toEqual([name, 403, { error: "invalid_host", network: NETWORK_LOCAL_SIM }]);
      expect(headers["x-pq402-network"]).toBe(NETWORK_LOCAL_SIM);
    }
    expect((await raw(origin, { headers: { host: host.toUpperCase() } })).status).toBe(200);
  });

  it("answers web pages on this computer, also with refusals", async () => {
    const { origin } = await dev();
    for (const page of ["http://localhost", "http://localhost:3000", "http://127.0.0.1:8080", "http://[::1]:5173", "https://localhost:3000", "https://127.0.0.1", "https://[::1]:8443", origin]) {
      const headers = { origin: page };
      const cors = { "access-control-allow-origin": page, vary: "Origin" };
      const preflight = await raw(origin, { method: "OPTIONS", path: "/api/v1/settle", headers });
      expect([preflight.status, preflight.body]).toEqual([204, ""]);
      expect(preflight.headers).toMatchObject({ ...cors, "access-control-allow-methods": "GET,POST,OPTIONS", "access-control-allow-headers": expect.stringContaining("Content-Type") });
      expect(await raw(origin, { path: "/api/v1/status", headers })).toMatchObject({ status: 200, headers: cors });
      const unpaid = await raw(origin, { path: "/protected", headers });
      expect(unpaid).toMatchObject({ status: 402, headers: { ...cors, "access-control-expose-headers": expect.stringContaining("PAYMENT-REQUIRED") } });
      expect(await raw(origin, { path: "/nothing", headers })).toMatchObject({ status: 404, headers: cors });
      expect(await raw(origin, { method: "OPTIONS", path: "/nothing", headers })).toMatchObject({ status: 404, headers: cors });
    }
  });

  it("refuses web pages from anywhere else before it does anything", async () => {
    const { origin, rpc } = await dev();
    const foreign = ["https://evil.example", "http://evil.localhost:3000", "http://localhost.evil.example", "http://localhost:3000@evil.example", "https://localhost.evil.example", "ftp://localhost", "http://127.0.0.2", "http://localhost:3000, http://evil.example", "null", ""];
    for (const page of foreign) {
      for (const [method, path] of [["GET", "/api/v1/status"], ["OPTIONS", "/api/v1/settle"], ["POST", "/rpc"]]) {
        const { status, headers, body } = await raw(origin, { method, path, headers: { origin: page } });
        expect([page, status, JSON.parse(body)]).toEqual([page, 403, { error: "invalid_origin", network: NETWORK_LOCAL_SIM }]);
        expect(Object.keys(headers).filter((name) => name.startsWith("access-control"))).toEqual([]);
      }
    }
    const airdrop = JSON.stringify({ address: shop });
    const refused = await fetch(`${origin}/api/v1/demo/faucet`, { method: "POST", headers: { origin: "https://evil.example", "content-type": "text/plain" }, body: airdrop });
    expect(refused.status).toBe(403);
    expect(await rpc.getBalance(shop)).toBe(0n);
  });

  it("treats requests without an Origin as before", async () => {
    const { origin } = await dev();
    const { status, headers } = await raw(origin, { path: "/api/v1/status" });
    expect(status).toBe(200);
    expect(Object.keys(headers).filter((name) => name.startsWith("access-control") || name === "vary")).toEqual([]);
    expect((await raw(origin, { method: "OPTIONS", path: "/api/v1/settle" })).status).toBe(405);
  });

  it("refuses a large body, whether or not its length is announced", async () => {
    const { origin } = await dev();
    const path = "/api/v1/settle";
    const announced = await raw(origin, { method: "POST", path, headers: { "content-length": 4_500_001 } });
    expect([announced.status, JSON.parse(announced.body)]).toEqual([413, { error: "body_too_large", network: NETWORK_LOCAL_SIM }]);
    // The server may hang up before it has read everything. Either way it must not accept the body.
    const chunked = await raw(origin, { method: "POST", path }, (chunk) => {
      for (let sent = 0; sent <= 4_500_000; sent += 500_000) chunk(500_000);
    }).then(({ status }) => status, () => 413);
    expect(chunked).toBe(413);
    expect((await fetch(origin)).status).toBe(200);
  });

  it("survives malformed requests", async () => {
    const { origin, api } = await dev();
    for (const path of ["//evil.example/", "http://evil.example/", "/%", "/__proto__", "/constructor"]) {
      expect([404, 400]).toContain((await raw(origin, { path })).status);
    }
    expect((await raw(origin, { method: "TRACE", path: "/protected" })).status).toBe(405);
    for (const body of [null, 1, "x", [], { address: 5 }, { address: "x" }, { address: shop, lamports: 0 }]) {
      expect((await post(`${api}/demo/faucet`, body)).status).toBe(400);
      expect((await post(`${api}/settle`, body)).status).toBe(400);
      expect((await post(`${api}/verify`, body)).status).toBe(400);
      expect((await post(`${origin}/protected`, { paymentPayload: body })).status).toBe(402);
    }
  });

  it("explains a port that is taken, on either address, and a port that isn't one", async () => {
    const { origin } = await dev();
    const taken = await cli("dev", "--port", new URL(origin).port);
    expect(taken).toMatchObject({ code: 2, stdout: "", stderr: expect.stringContaining("already in use. Choose another with --port.") });

    const other = createServer();
    const free = await new Promise<boolean>((resolve) => {
      other.once("error", () => resolve(false));
      other.listen(0, "::1", () => resolve(true));
    });
    if (free) {
      cleanups.push(async () => other.close());
      expect((await cli("dev", "--port", String((other.address() as AddressInfo).port))).code).toBe(2);
    }
    for (const port of ["65536", "x", "", "1.5", "-1"]) expect((await cli("dev", `--port=${port}`)).code).toBe(2);
  });

  it("stops cleanly, with connections open, and frees its port", async () => {
    const first = await dev();
    const { port } = new URL(first.origin);
    await fetch(first.origin);
    // A request whose body never arrives.
    const socket = connect(Number(port), "127.0.0.1");
    const hungUp = new Promise((resolve) => socket.on("error", () => undefined).on("close", resolve));
    socket.write(`POST /rpc HTTP/1.1\r\nHost: localhost:${port}\r\nContent-Length: 9\r\nExpect: 100-continue\r\n\r\n`);
    await new Promise((resolve) => socket.once("data", resolve));
    expect(await first.stop()).toBe(0);
    await hungUp;
    await expect(fetch(first.origin)).rejects.toThrow();
    const second = await dev(port);
    expect(second.origin).toBe(first.origin);
    expect((await fetch(second.origin)).status).toBe(200);
  });
});

describe("a seller's own server", () => {
  const seller = "http://localhost:9/report";
  /** Answers one URL with a paywall and sends the rest to the simulator. */
  const serve = (handler: (request: Request) => Promise<Response>) => {
    const network = globalThis.fetch;
    vi.stubGlobal("fetch", ((input, init) =>
      String(input).startsWith(seller) ? handler(new Request(input, init)) : network(input, init)) satisfies typeof fetch);
  };
  const options = (facilitatorUrl: string) => ({ priceLamports: 2500, payTo: shop, facilitatorUrl, networks: [NETWORK_LOCAL_SIM as typeof NETWORK_LOCAL_SIM] });

  it("takes simulated payments offline, with a blockhash from the simulator", async () => {
    const { api, rpc } = await dev();
    serve(withPq402Paywall(() => new Response("the report"), options(api)));
    const paid = await cli("pay", seller, "--api", api);
    expect([paid.code, paid.stdout]).toEqual([0, "the report"]);
    expect(await rpc.getBalance(shop)).toBe(2500n);
  });

  it("says to name the simulator when the seller's own server isn't one", async () => {
    const { api } = await dev();
    const site = "http://localhost:9";
    const paywall = withPq402Paywall(() => new Response(), options(api));
    let terms = async () => paywall(new Request(seller));
    let status = () => new Response("<h1>Not found</h1>", { status: 404 });
    const inner = globalThis.fetch;
    vi.stubGlobal("fetch", (async (input, init) => {
      const url = String(input);
      if (url === seller) return terms();
      return url.startsWith(site) || url.startsWith("https://pq402.com/") ? status() : inner(input, init);
    }) satisfies typeof fetch);
    const hint = ". No simulator is there. Add --api with the one that pq402 dev prints, such as http://localhost:4020/api/v1";

    const page = await cli("pay", seller);
    expect(page.code).toBe(4);
    expect(page.stderr).toContain(`Not paid. ${site}/api/v1/status did not answer with JSON (HTTP 404)${hint}\n`);
    // An address that was given is only reported, even if it is the same one.
    expect((await cli("pay", seller, "--api", `${site}/api/v1`)).stderr).toMatch(/did not answer with JSON \(HTTP 404\)\n$/);
    // The seller's server can also answer with JSON.
    status = () => Response.json({ error: "not_found" }, { status: 404 });
    expect((await cli("pay", seller)).stderr).toContain(`${site}/api/v1/status has no receipt key${hint}\n`);

    // Terms for the test network never get the hint, on localhost either.
    const required = (await (await terms()).json()) as PaymentRequired;
    terms = async () => Response.json({ ...required, accepts: required.accepts.map((item) => ({ ...item, network: NETWORK_EDGENET_PQ })) }, { status: 402 });
    expect((await cli("pay", seller)).stderr).toMatch(/Not paid\. https:\/\/pq402\.com\/api\/v1\/status has no receipt key\n$/);
  });

  it("asks for nothing it can't take when the simulator is down or isn't one", async () => {
    const { api, stop } = await dev();
    await stop();
    const down = (await (await withPq402Paywall(() => new Response(), options(api))(new Request(seller))).json()) as PaymentRequired;
    expect(down.accepts[0]!.extra!.recentBlockhash).toBeUndefined();

    // An Edgenet facilitator on this computer names Edgenet's RPC server, which must not be asked.
    const asked: string[] = [];
    const edgenet = async (input: RequestInfo | URL) => {
      asked.push(String(input));
      return Response.json({ rpcUrl: "https://edgenet.solana.com", facilitator: { address: shop } });
    };
    const handler = withPq402Paywall(() => new Response(), { ...options("http://localhost:9/api"), fetch: edgenet });
    const terms = (await (await handler(new Request(seller))).json()) as PaymentRequired;
    expect(terms.accepts[0]!.extra).toMatchObject({ feePayer: shop });
    expect(terms.accepts[0]!.extra!.recentBlockhash).toBeUndefined();
    expect(asked).toEqual(["http://localhost:9/api/status"]);
  });

  it("can't be set up to take simulated money by accident", () => {
    const base = { priceLamports: 1000, payTo: shop };
    const keypair = deriveMlDsa44Keypair(fill(1));
    const make = (network: typeof NETWORK_LOCAL_SIM | typeof NETWORK_EDGENET_PQ) =>
      createFacilitator({
        network,
        keys: { mldsa44: { ...agentFromKeypair(keypair), keypair }, mldsa65: deriveMlDsa65Keypair(fill(2)), ephemeral: false },
        rpc: new FakeRpc(),
      });
    const edgenet = make(NETWORK_EDGENET_PQ);
    const simulated = make(NETWORK_LOCAL_SIM);
    const local = "http://localhost:4020/api/v1";
    const networks = [NETWORK_LOCAL_SIM as typeof NETWORK_LOCAL_SIM];

    for (const facilitatorUrl of ["https://pq402.com/api/v1", "http://localhost.evil.example/api/v1", "http://192.168.1.2:4020/api/v1"]) {
      expect(() => createPaywall({ ...base, networks, facilitatorUrl })).toThrow(/simulator on localhost/);
      expect(() => createPaywall({ ...base, networks, facilitatorUrl, facilitator: simulated })).toThrow(/simulator on localhost/);
    }
    expect(() => createPaywall({ ...base, networks })).toThrow(/simulator on localhost/);
    expect(() => createPaywall({ ...base, networks, facilitator: edgenet })).toThrow(/settles only solana-edgenet-pq/);
    expect(() => createPaywall({ ...base, networks: [NETWORK_EDGENET_PQ], facilitator: simulated })).toThrow(/settles only local-sim/);
    expect(() => createPaywall({ ...base, networks: [NETWORK_EDGENET_PQ, ...networks], facilitatorUrl: local })).toThrow(/combined/);
    expect(() => createPaywall({ ...base, networks, facilitatorUrl: local })).not.toThrow();
    expect(() => createPaywall({ ...base, networks, facilitator: simulated })).not.toThrow();
  });

  it("a paywall for Edgenet refuses simulated payments, even with the simulator as its facilitator", async () => {
    const { origin, api } = await dev();
    const { payload } = await prepare(origin);
    const handler = withPq402Paywall(() => new Response("the report"), {
      ...options(api),
      priceLamports: 1000,
      networks: undefined,
      rpc: new FakeRpc(),
    });
    const send = (paymentPayload: unknown) =>
      handler(new Request(seller, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ paymentPayload }) }));
    const refused = await send(payload);
    expect([refused.status, ((await refused.json()) as PaymentRequired).error]).toEqual([402, "unsupported_network"]);
    const relabeled = await send({ ...payload, accepted: { ...payload.accepted, network: NETWORK_EDGENET_PQ, payTo: shop } });
    expect([relabeled.status, ((await relabeled.json()) as PaymentRequired).error]).toEqual([402, "unsupported_network"]);
  });
});

it("clients refuse a request for simulated money from any other computer", async () => {
  const { origin } = await dev();
  const terms = await (await fetch(`${origin}/protected`)).text();
  let sent = 0;
  const elsewhere: typeof fetch = async (_input, init) => {
    if (init?.method === "POST") sent += 1;
    return new Response(terms, { status: 402 });
  };
  const signer = agentFromKeypair(deriveMlDsa44Keypair(fill(3)));
  const url = "https://shop.example/report";
  await expect(createPq402Client({ keys: { agent: signer }, fetch: elsewhere }).fetch(url)).rejects.toThrow(/only for localhost/);
  await expect(preparePayment(url, await elsewhere(url), { signer, fetch: elsewhere })).rejects.toThrow(/doesn't accept solana-edgenet-pq/);
  expect(sent).toBe(0);
});
