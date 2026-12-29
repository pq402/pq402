import { describe, expect, it } from "vitest";
import {
  agentFromKeypair,
  applySessionVoucher,
  base58Encode,
  bytesToBase64,
  createSessionClient,
  decodeKemPublicKey,
  deriveMlDsa44Keypair,
  deriveMlDsa65Keypair,
  encodeHeaderJson,
  encryptPaidResponse,
  generateKemKeypair,
  newSessionLedger,
  PaymentLimitError,
  SessionError,
  sessionIdOf,
  sessionRequestHash,
  sessionVoucherHash,
  signBridgeAuthorization,
  signDeliveryReceipt,
  signSessionClose,
  signSessionOpen,
  signSessionStatement,
  signSessionVoucher,
  verifySessionClose,
  verifySessionOpen,
  verifySessionStatement,
  verifySessionVoucher,
  type SessionLedger,
  type SessionStatementFields,
  type SessionVoucherFields,
  type SignedSessionOpen,
  type SignedSessionVoucher,
} from "../src/index.js";

const seed = (n: number) => new Uint8Array(32).fill(n);
const key = deriveMlDsa65Keypair(seed(1));
const other = deriveMlDsa65Keypair(seed(2));
const receiptKey = deriveMlDsa65Keypair(seed(3));
const holder = agentFromKeypair(deriveMlDsa44Keypair(seed(4)));
const wallet = agentFromKeypair(deriveMlDsa44Keypair(seed(5)));
const facilitator = base58Encode(holder.address);
const network = "solana-edgenet-pq" as const;
const LATER = "2099-01-01T00:00:00.000Z";

const open = signSessionOpen({ network, facilitator, depositTransaction: "ab".repeat(32), cap: "1000000", expiresAt: LATER }, key);
const sessionId = sessionIdOf(open.fields);
const input = { signers: 2 };
const voucherFields = (change: Partial<SessionVoucherFields> = {}): SessionVoucherFields => ({
  network, sessionId, facilitator, nonce: 1, amount: "10000", endpoint: "txv2/size", requestHash: sessionRequestHash("txv2/size", input), ...change,
});
const expected = { publicKey: open.fields.sessionPublicKey, network, sessionId, facilitator, endpoint: "txv2/size", input };
const statementFields: SessionStatementFields = {
  network, sessionId, facilitator, payer: base58Encode(wallet.address), cap: "1000000", calls: 1, spent: "10000", refunded: "990000",
  depositTransaction: "ab".repeat(32), refundTransaction: "cd".repeat(32), finalVoucherHash: "ef".repeat(32), closedAt: LATER,
};

describe("session messages", () => {
  it("verify as signed, also after JSON", () => {
    const again = <T>(value: T) => JSON.parse(JSON.stringify(value)) as T;
    expect(verifySessionOpen(again(open), { network, facilitator })).toEqual({ valid: true });
    expect(verifySessionVoucher(again(signSessionVoucher(voucherFields(), key)), expected)).toEqual({ valid: true });
    expect(verifySessionClose(again(signSessionClose({ network, sessionId, facilitator }, key)), expected)).toEqual({ valid: true });
    expect(verifySessionStatement(again(signSessionStatement(statementFields, receiptKey)), receiptKey.publicKey)).toEqual({ valid: true });
  });

  it("refuse a voucher for anything but this session, key and call", () => {
    const check = (fields: Partial<SessionVoucherFields>, signer = key, now = {}) => verifySessionVoucher(signSessionVoucher(voucherFields(fields), signer), { ...expected, ...now }).reason;
    expect(check({}, other)).toBe("invalid_signature");
    expect(check({ sessionId: "00".repeat(32) })).toBe("session_mismatch");
    expect(check({ facilitator: base58Encode(wallet.address) })).toBe("facilitator_mismatch");
    expect(check({ network: "local-sim" })).toBe("network_mismatch");
    expect(check({ endpoint: "edgenet/slot" })).toBe("endpoint_mismatch");
    expect(check({}, key, { input: { signers: 3 } })).toBe("request_mismatch");
    expect(check({}, key, { publicKey: other.publicKey })).toBe("invalid_signature");
  });

  it("tie a voucher to the key that the answer is encrypted to, and change nothing without one", () => {
    const [mine, theirs] = [generateKemKeypair(), generateKemKeypair()].map(({ publicKey }) => bytesToBase64(publicKey)) as [string, string];
    const voucher = signSessionVoucher(voucherFields({ requestHash: sessionRequestHash("txv2/size", input, mine) }), key);
    expect(verifySessionVoucher(voucher, { ...expected, kemPublicKey: mine }).valid).toBe(true);
    expect(verifySessionVoucher(voucher, { ...expected, kemPublicKey: theirs }).reason).toBe("request_mismatch");
    expect(verifySessionVoucher(voucher, expected).reason).toBe("request_mismatch");
    expect(verifySessionVoucher(signSessionVoucher(voucherFields(), key), { ...expected, kemPublicKey: mine }).reason).toBe("request_mismatch");
    // Fixed, because 0.7.0 signs the same.
    expect(sessionRequestHash("txv2/size", input)).toBe("21823318a74034d12a06253a1d146bbcf64d28893646e69b1e0a7b6d2c8e29b2");
  });

  it("never sign or accept an input that JSON would change to null", () => {
    // What a server reads from the text {"limit":1e999}.
    const endless = JSON.parse('{"limit":1e999}') as object;
    for (const value of [endless, { list: [NaN] }]) expect(() => sessionRequestHash("txv2/size", value)).toThrow("Not a finite number");
    const voucher = signSessionVoucher(voucherFields({ requestHash: sessionRequestHash("txv2/size", { limit: null }) }), key);
    expect(verifySessionVoucher(voucher, { ...expected, input: { limit: null } }).valid).toBe(true);
    expect(verifySessionVoucher(voucher, { ...expected, input: endless }).reason).toBe("request_mismatch");
    // Fixed, because older clients and servers hash the same: big numbers as JavaScript rounds them, and whole numbers as names first.
    expect(sessionRequestHash("txv2/size", { id: 2 ** 60, 10: 1, 9: 2, "!": 3 })).toBe("3f8b01bc4a2befbb7b97e0bdc85593567a44bdf8db0ee99f921be0f5452b70d3");
  });

  it("refuse changed fields and signatures", () => {
    const voucher = signSessionVoucher(voucherFields(), key);
    expect(verifySessionVoucher({ ...voucher, fields: { ...voucher.fields, amount: "10001" } }, expected).reason).toBe("invalid_signature");
    const bytes = Uint8Array.from(atob(voucher.signature), (c) => c.charCodeAt(0));
    bytes[100]! ^= 1;
    expect(verifySessionVoucher({ ...voucher, signature: bytesToBase64(bytes) }, expected).reason).toBe("invalid_signature");
    const statement = signSessionStatement(statementFields, receiptKey);
    expect(verifySessionStatement({ ...statement, fields: { ...statement.fields, refunded: "0" } }).reason).toBe("invalid_signature");
    expect(verifySessionStatement(statement, other.publicKey).reason).toBe("facilitator_key_mismatch");
    expect(verifySessionOpen({ ...open, fields: { ...open.fields, depositTransaction: "00".repeat(32) } }).reason).toBe("invalid_signature");
    expect(verifySessionOpen({ ...open, fields: { ...open.fields, sessionPublicKey: bytesToBase64(other.publicKey) } }).reason).toBe("invalid_signature");
  });

  it("refuse malformed input without throwing", () => {
    const voucher = signSessionVoucher(voucherFields(), key);
    const change = (fields: object) => ({ ...voucher, fields: { ...voucher.fields, ...fields } });
    const bad: unknown[] = [
      null, 1, "x", [], {}, { ...voucher, extra: 1 }, { fields: voucher.fields }, { ...voucher, signature: `${voucher.signature} ` }, { ...voucher, signature: "AAAA" },
      change({ nonce: -1 }), change({ nonce: 1.5 }), change({ nonce: "1" }), change({ nonce: 2 ** 53 }), change({ amount: 10000 }), change({ amount: "010000" }), change({ amount: "-1" }), change({ amount: "1e4" }),
      change({ amount: "9".repeat(20) }), change({ sessionId: sessionId.toUpperCase() }), change({ facilitator: "x" }), change({ endpoint: "../x" }), change({ note: 1 }), change({ network: "solana-mainnet-bridge" }),
    ];
    for (const value of bad) expect(verifySessionVoucher(value, expected), JSON.stringify(value)?.slice(0, 80)).toEqual({ valid: false, reason: "invalid_voucher" });
    expect(verifySessionOpen({ ...open, fields: { ...open.fields, expiresAt: "2099-01-01" } }).reason).toBe("invalid_open");
    expect(verifySessionClose({}, expected).reason).toBe("invalid_close");
    expect(verifySessionStatement({ ...signSessionStatement(statementFields, receiptKey), publicKey: "AAAA" }).reason).toBe("invalid_statement");
    expect(() => signSessionVoucher(voucherFields({ amount: "x" }), key)).toThrow();
  });

  it("a signature for one kind of message is never valid for another", () => {
    const close = signSessionClose({ network, sessionId, facilitator }, key);
    expect(verifySessionVoucher({ fields: voucherFields(), signature: close.signature }, expected).reason).toBe("invalid_signature");
    const bridge = signBridgeAuthorization({ payTo: facilitator, amount: "1", asset: "SOL", resource: "https://example.com", nonce: "n", expiresAt: LATER }, key);
    expect(verifySessionClose({ fields: close.fields, signature: bridge.signature }, expected).reason).toBe("invalid_signature");
  });

  it("the ID and hashes depend on every field", () => {
    expect(sessionIdOf({ ...open.fields, cap: "1000001" })).not.toBe(sessionId);
    expect(sessionVoucherHash(voucherFields())).not.toBe(sessionVoucherHash(voucherFields({ nonce: 2 })));
    expect(sessionRequestHash("a", { x: 1, y: 2 })).toBe(sessionRequestHash("a", { y: 2, x: 1 }));
    expect(sessionRequestHash("a")).toBe(sessionRequestHash("a", {}));
    expect(sessionRequestHash("a", { x: 1 })).not.toBe(sessionRequestHash("a", { x: "1" }));
  });
});

describe("applySessionVoucher", () => {
  const NOW = Date.parse("2026-12-26T00:00:00.000Z");
  const ledger = newSessionLedger("30000", "2026-12-26T00:10:00.000Z");
  const apply = (from: SessionLedger, nonce: number, amount: string, now = NOW) => applySessionVoucher(from, voucherFields({ nonce, amount }), 10_000, now);
  const accept = (from: SessionLedger, nonce: number, amount: string) => {
    const decision = apply(from, nonce, amount);
    if (decision.outcome !== "accept") throw new Error(JSON.stringify(decision));
    return decision.ledger;
  };
  const code = (from: SessionLedger, nonce: number, amount: string, now = NOW) => {
    const decision = apply(from, nonce, amount, now);
    return decision.outcome === "refuse" ? decision.code : decision.outcome;
  };
  const one = accept(ledger, 1, "10000");
  const two = accept(one, 2, "20000");

  it("counts up to the cap and no further", () => {
    const three = accept(two, 3, "30000");
    expect(three).toMatchObject({ nonce: 3, spent: "30000", calls: 3 });
    expect(code(three, 4, "40000")).toBe("cap_exceeded");
    expect(ledger).toEqual(newSessionLedger("30000", "2026-12-26T00:10:00.000Z"));
  });
  it("needs a higher nonce and exactly the next amount", () => {
    expect(code(two, 2, "30000")).toBe("nonce_not_increasing");
    expect(code(two, 1, "30000")).toBe("nonce_not_increasing");
    expect(code(two, 0, "30000")).toBe("nonce_not_increasing");
    expect(code(two, 3, "20000")).toBe("amount_not_increasing");
    expect(code(two, 3, "10000")).toBe("amount_not_increasing");
    expect(code(two, 3, "29999")).toBe("amount_mismatch");
    expect(code(one, 3, "30000")).toBe("amount_mismatch");
    expect(code(two, 9, "30000")).toBe("accept");
  });
  it("tells a repeat of the last voucher from a replay of an older one", () => {
    expect(code(two, 2, "20000")).toBe("repeat");
    expect(code(two, 1, "10000")).toBe("voucher_replayed");
  });
  it("stops at the expiry and when closed", () => {
    const end = Date.parse(ledger.expiresAt);
    expect(code(two, 3, "30000", end - 1)).toBe("accept");
    expect(code(two, 3, "30000", end)).toBe("session_expired");
    expect(code(two, 2, "20000", end)).toBe("repeat");
    for (const status of ["closing", "closed"] as const) expect(code({ ...two, status }, 3, "30000")).toBe("session_closed");
  });
  it("keeps its record small, and still refuses the oldest replay", () => {
    let long = newSessionLedger("10000000", LATER);
    for (let i = 1; i <= 100; i += 1) long = accept(long, i, String(i * 10_000));
    expect(long.recent).toHaveLength(32);
    expect(code(long, 1, "10000")).toBe("nonce_not_increasing");
  });
  it("refuses a price that isn't positive", () => {
    expect(() => applySessionVoucher(ledger, voucherFields(), 0)).toThrow();
  });
});

/** A small honest server. `lose` drops that many answers after the work is done. */
function server(change: { terms?: object; extra?: object; accepts?: (offer: object) => unknown[]; statement?: Partial<SessionStatementFields>; receipt?: object; seal?: (voucherHash: string, kemPublicKey: string) => { receiptId: string; publicKey: Uint8Array } } = {}) {
  const seen: { path: string; body: Record<string, unknown> }[] = [];
  let ledger: SessionLedger | null = null, id = "", deposit = "";
  const self = {
    seen, lose: 0, refuse: null as null | { status: number; body: object },
    fetch: (async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname.split("/").pop()!;
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      seen.push({ path, body });
      if (self.refuse) return Response.json(self.refuse.body, { status: self.refuse.status });
      const answer = await handle(path, body);
      if (self.lose > 0 && answer.status !== 402) { self.lose -= 1; throw new TypeError("fetch failed"); }
      return answer;
    }) as unknown as typeof fetch,
  };
  async function handle(path: string, body: Record<string, unknown>): Promise<Response> {
    if (path === "open" && !body.open) {
      const required = {
        x402Version: 2, resource: { url: "http://localhost/x" }, accepts: [{
          scheme: "exact", network, amount: body.cap, asset: "SOL", payTo: facilitator, maxTimeoutSeconds: 60, ...change.terms,
          extra: {
            feePayer: facilitator, feePayerPublicKey: bytesToBase64(holder.publicKey), feePayerBump: holder.bump, recentBlockhash: base58Encode(seed(9)), receiptPublicKey: bytesToBase64(receiptKey.publicKey),
            session: { minCap: "1", maxCap: "99999999", maxLifetimeSeconds: 3600, refundWindowSeconds: 60, minRefund: "5000", serverTime: new Date().toISOString(), endpoints: { "txv2/size": "10000" } },
            ...change.extra,
          },
        }],
      };
      const terms = { ...required, accepts: change.accepts?.(required.accepts[0]!) ?? required.accepts };
      return Response.json(terms, { status: 402, headers: { "PAYMENT-REQUIRED": encodeHeaderJson(terms) } });
    }
    if (path === "open") {
      const { fields } = body.open as SignedSessionOpen;
      id = sessionIdOf(fields); deposit = fields.depositTransaction;
      ledger ??= newSessionLedger(fields.cap, fields.expiresAt);
      const receipt = signDeliveryReceipt({ mode: network, network, transaction: deposit, payer: base58Encode(wallet.address), payTo: facilitator, amount: fields.cap, asset: "SOL", resource: "x", settledAt: LATER, ...change.receipt }, receiptKey);
      return Response.json({ ok: true, session: { id, payer: base58Encode(wallet.address), cap: fields.cap }, receipt });
    }
    if (path === "call") {
      const { fields } = body.voucher as SignedSessionVoucher;
      const decision = applySessionVoucher(ledger!, fields, 10_000);
      if (decision.outcome === "refuse") return Response.json({ ok: false, error: decision.code, charged: false }, { status: 409 });
      if (decision.outcome === "accept") ledger = decision.ledger;
      if (typeof body.kemPublicKey === "string") {
        const { receiptId, publicKey } = (change.seal ?? ((hash, own) => ({ receiptId: hash, publicKey: decodeKemPublicKey(own) })))(sessionVoucherHash(fields), body.kemPublicKey);
        return Response.json({ ok: true, encrypted: await encryptPaidResponse({ publicKey, receiptId, body: JSON.stringify({ nonce: fields.nonce }) }), serverMs: 1, repeated: decision.outcome === "repeat" });
      }
      return Response.json({ ok: true, result: { nonce: fields.nonce }, serverMs: 1, repeated: decision.outcome === "repeat" });
    }
    const left = BigInt(ledger!.cap) - BigInt(ledger!.spent);
    return Response.json({
      ok: true, statement: signSessionStatement({ ...statementFields, sessionId: id, cap: ledger!.cap, calls: ledger!.calls, spent: ledger!.spent, refunded: String(left), depositTransaction: deposit, finalVoucherHash: ledger!.lastVoucherHash, ...change.statement }, receiptKey),
    });
  }
  return self;
}
const client = (to: ReturnType<typeof server>, options = {}) => createSessionClient({ wallet, sessionKey: key, api: "http://localhost/api/v1", fetch: to.fetch, retryDelayMs: 0, ...options });

describe("createSessionClient", () => {
  it("opens, calls and closes", async () => {
    const to = server(), session = client(to);
    const opened = await session.open({ cap: 1_000_000 });
    expect(opened.depositBytes).toBe(7632);
    const answers = await Promise.all([1, 2, 3].map(() => session.call("txv2/size", input)));
    expect(answers.map(({ result }) => result.nonce)).toEqual([1, 2, 3]);
    expect(session.state).toMatchObject({ spent: 30_000n, nonce: 3, calls: 3, closed: false });
    expect(await session.close()).toMatchObject({ refunded: "970000" });
    await expect(session.call("txv2/size", input)).rejects.toMatchObject({ code: "not_open" });
    expect(await session.close()).toMatchObject({ refunded: "970000" });
  });

  it("signs no deposit for a payment flow or transfer method that it doesn't know", async () => {
    for (const extra of [{ paymentFlow: "escrow" }, { assetTransferMethod: "permit2" }]) {
      const to = server({ extra }), session = client(to);
      const error = await session.open({ cap: 1_000_000 }).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(SessionError);
      expect(error).toMatchObject({ code: "invalid_answer" });
      // Null means that no deposit was paid.
      expect(session.state).toBeNull();
      expect(to.seen).toHaveLength(1);
    }
  });

  it("finds the offer next to an empty one", async () => {
    for (const accepts of [(offer: object) => [offer, null], (offer: object) => [null, offer]]) {
      expect((await client(server({ accepts })).open({ cap: 1_000_000 })).depositBytes).toBe(7632);
    }
  });

  it("asks for an encrypted answer and opens it, with a new key for each call", async () => {
    const to = server(), session = client(to);
    await session.open({ cap: 1_000_000 });
    const first = await session.call("txv2/size", input, { encrypt: true });
    expect(first).toMatchObject({ result: { nonce: 1 }, encrypted: { v: "pq402-kem1", receiptId: sessionVoucherHash(first.voucher.fields) } });
    expect(first.decryptMs).toBeGreaterThan(0);
    // After a lost answer the same key goes out again, because the voucher covers it.
    to.lose = 4;
    await expect(session.call("txv2/size", input, { encrypt: true })).rejects.toMatchObject({ code: "outcome_unknown" });
    expect(await session.call("txv2/size", input, { encrypt: true })).toMatchObject({ repeated: true, result: { nonce: 2 } });
    expect(await session.call("txv2/size", input)).toMatchObject({ result: { nonce: 3 } });
    const keys = to.seen.filter(({ path }) => path === "call").map(({ body }) => body.kemPublicKey);
    expect([keys.length, new Set(keys.slice(1, 6)).size, new Set(keys).size, "kemPublicKey" in to.seen.at(-1)!.body]).toEqual([7, 1, 3, false]);
    expect(session.state).toMatchObject({ spent: 30_000n, calls: 3 });
  });

  it("doesn't take an answer in the clear, to another key or for another voucher when it asked for encryption", async () => {
    const stranger = generateKemKeypair().publicKey;
    for (const seal of [(hash: string) => ({ receiptId: hash, publicKey: stranger }), (_: string, own: string) => ({ receiptId: "00".repeat(32), publicKey: decodeKemPublicKey(own) })]) {
      const session = client(server({ seal }));
      await session.open({ cap: 1_000_000 });
      await expect(session.call("txv2/size", input, { encrypt: true })).rejects.toMatchObject({ code: "invalid_answer" });
      // It was charged, and the refund counts it.
      expect((await session.close()).statement.fields.spent).toBe("10000");
    }
    const to = server(), plain = client(to, { fetch: (async (url: string, init: RequestInit) => to.fetch(url, { ...init, body: String(init.body).replace(/,"kemPublicKey":"[^"]+"/, "") })) as unknown as typeof fetch });
    await plain.open({ cap: 1_000_000 });
    await expect(plain.call("txv2/size", input, { encrypt: true })).rejects.toMatchObject({ code: "invalid_answer" });
  });

  it("never signs above the cap, or for an unknown endpoint", async () => {
    const to = server(), session = client(to);
    await session.open({ cap: 25_000 });
    await session.call("txv2/size", input);
    await session.call("txv2/size", input);
    const before = to.seen.length;
    await expect(session.call("txv2/size", input)).rejects.toMatchObject({ code: "cap_exceeded" });
    await expect(session.call("toString")).rejects.toMatchObject({ code: "unknown_endpoint" });
    expect(to.seen).toHaveLength(before);
  });

  it("repeats the identical voucher when an answer is lost, and pays once", async () => {
    const to = server(), session = client(to);
    await session.open({ cap: 1_000_000 });
    to.lose = 1;
    expect(await session.call("txv2/size", input)).toMatchObject({ repeated: true, result: { nonce: 1 } });
    const [first, second] = to.seen.slice(-2);
    expect(second).toEqual(first);
    expect(session.state).toMatchObject({ spent: 10_000n, calls: 1 });
  });

  it("settles an unknown call before it signs the next", async () => {
    const to = server(), session = client(to);
    await session.open({ cap: 1_000_000 });
    to.lose = 4;
    await expect(session.call("txv2/size", input)).rejects.toMatchObject({ code: "outcome_unknown" });
    expect(await session.call("txv2/size", { signers: 1 })).toMatchObject({ result: { nonce: 2 } });
    expect(session.state).toMatchObject({ spent: 20_000n, calls: 2 });
    to.lose = 4;
    await expect(session.call("txv2/size", input)).rejects.toMatchObject({ code: "outcome_unknown" });
    // The server counted it, and this client did sign it.
    expect((await session.close()).statement.fields.spent).toBe("30000");
  });

  it("reuses the voucher's place after a refusal, but not after a rate limit that follows a lost answer", async () => {
    const to = server(), session = client(to);
    await session.open({ cap: 1_000_000 });
    to.refuse = { status: 503, body: { ok: false, error: "resource_unavailable", charged: false } };
    await expect(session.call("txv2/size", input)).rejects.toMatchObject({ code: "resource_unavailable" });
    to.refuse = null;
    expect(await session.call("txv2/size", input)).toMatchObject({ result: { nonce: 1 } });
    const real = to.fetch;
    let n = 0;
    const flaky = client(to, { fetch: (async (url: string, init: RequestInit) => {
      n += 1;
      if (n === 3) { await real(url, init); throw new TypeError("lost"); }
      return n > 3 ? Response.json({ ok: false, error: "rate_limited", charged: false }, { status: 429 }) : real(url, init);
    }) as unknown as typeof fetch });
    await flaky.open({ cap: 1_000_000 });
    await expect(flaky.call("txv2/size", input)).rejects.toMatchObject({ code: "outcome_unknown" });
  });

  it("sends the input as it was when the call was made", async () => {
    const to = server(), session = client(to);
    await session.open({ cap: 1_000_000 });
    const sent = () => to.seen.filter(({ path }) => path === "call").map(({ body }) => [body.input, (body.voucher as SignedSessionVoucher).fields.requestHash]);
    const as = (signers: number) => [{ list: [{ signers }] }, sessionRequestHash("txv2/size", { list: [{ signers }] })];
    const mine = { list: [{ signers: 1 }] };
    const first = session.call("txv2/size", mine);
    mine.list[0]!.signers = 2;
    await Promise.all([first, session.call("txv2/size", mine)]);
    expect(sent()).toEqual([as(1), as(2)]);
    // Also while its outcome is unknown.
    to.lose = 4;
    await expect(session.call("txv2/size", mine)).rejects.toMatchObject({ code: "outcome_unknown" });
    mine.list[0]!.signers = 3;
    expect(await session.call("txv2/size", mine)).toMatchObject({ result: { nonce: 4 } });
    expect(sent().slice(2)).toEqual([as(2), as(2), as(2), as(2), as(2), as(3)]);
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    await expect(session.call("txv2/size", loop)).rejects.toThrow("circular");
  });

  it("remembers a call with an unknown outcome through a rate limit", async () => {
    const limit = { status: 429, body: { ok: false, error: "rate_limited", charged: false } };
    const unclear = async () => {
      const to = server(), session = client(to);
      await session.open({ cap: 1_000_000 });
      to.lose = 4;
      await expect(session.call("txv2/size", input)).rejects.toMatchObject({ code: "outcome_unknown" });
      to.refuse = limit;
      for (const next of [input, { signers: 1 }]) await expect(session.call("txv2/size", next)).rejects.toMatchObject({ code: "rate_limited" });
      to.refuse = null;
      return session;
    };
    const session = await unclear();
    expect(await session.call("txv2/size", { signers: 1 }, { encrypt: true })).toMatchObject({ result: { nonce: 2 } });
    expect(session.state).toMatchObject({ spent: 20_000n, calls: 2 });
    expect((await (await unclear()).close()).statement.fields.spent).toBe("10000");
  });

  it("remembers a call with an unknown outcome when the session turns out to be closed", async () => {
    const to = server(), session = client(to);
    await session.open({ cap: 1_000_000 });
    to.lose = 4;
    await expect(session.call("txv2/size", input)).rejects.toMatchObject({ code: "outcome_unknown" });
    // The server closes the session, and that answer is lost too.
    to.lose = 4;
    await expect(session.close()).rejects.toMatchObject({ code: "outcome_unknown" });
    to.refuse = { status: 410, body: { ok: false, error: "session_closed", charged: false } };
    for (const next of [input, { signers: 1 }]) await expect(session.call("txv2/size", next)).rejects.toMatchObject({ code: "session_closed" });
    to.refuse = null;
    expect((await session.close()).statement.fields.spent).toBe("10000");
  });

  it("drops a call that was only ever rate limited", async () => {
    const to = server(), session = client(to);
    await session.open({ cap: 1_000_000 });
    to.refuse = { status: 429, body: { ok: false, error: "rate_limited", charged: false } };
    for (let i = 0; i < 2; i += 1) await expect(session.call("txv2/size", input)).rejects.toMatchObject({ code: "rate_limited" });
    to.refuse = null;
    expect(await session.call("txv2/size", { signers: 1 })).toMatchObject({ result: { nonce: 1 }, repeated: false });
    expect(to.seen.at(-1)!.body.input).toEqual({ signers: 1 });
    expect(session.state).toMatchObject({ spent: 10_000n, calls: 1 });
  });

  it("sends the same deposit again after an unknown outcome, never a second one", async () => {
    const to = server(), session = client(to);
    to.lose = 4;
    await expect(session.open({ cap: 1_000_000 })).rejects.toMatchObject({ code: "outcome_unknown" });
    await expect(session.open({ cap: 2_000_000 })).rejects.toMatchObject({ code: "outcome_unknown" });
    await session.open({ cap: 1_000_000 });
    const paid = to.seen.filter(({ body }) => body.open);
    expect(paid).toHaveLength(5);
    expect(new Set(paid.map(({ body }) => JSON.stringify(body))).size).toBe(1);
    await expect(session.open({ cap: 1_000_000 })).rejects.toMatchObject({ code: "already_open" });
  });

  it("signs a second deposit only if the server says that the first wasn't paid", async () => {
    const to = server(), session = client(to);
    const deposits = () => to.seen.filter(({ body }) => body.open).map(({ body }) => (body.open as SignedSessionOpen).fields.depositTransaction);
    const refuseDeposit = (status: number, body: object) => {
      const { fetch } = to;
      return client(to, { fetch: (async (url: string, init: RequestInit) => {
        const answer = await fetch(url, init);
        return JSON.parse(String(init.body)).open ? Response.json({ ok: false, ...body }, { status }) : answer;
      }) as unknown as typeof globalThis.fetch });
    };
    for (const body of [{ error: "deposit_already_used", message: "This deposit has already been used.", charged: "unknown" }, { error: "deposit_already_used" }]) {
      to.seen.length = 0;
      const unclear = refuseDeposit(409, body);
      for (let i = 0; i < 2; i += 1) {
        const error = (await unclear.open({ cap: 1_000_000 }).catch((reason: unknown) => reason)) as SessionError;
        expect(error).toMatchObject({ code: "deposit_already_used", status: 409 });
        expect(error.message).toContain(deposits()[0]);
        expect(error.message).toContain("make a new client");
      }
      await expect(unclear.open({ cap: 2_000_000 })).rejects.toMatchObject({ code: "outcome_unknown" });
      expect([deposits().length, new Set(deposits()).size]).toEqual([2, 1]);
    }
    // A new client gives it up.
    to.seen.length = 0;
    await session.open({ cap: 1_000_000 });
    expect(deposits()).toHaveLength(1);

    to.seen.length = 0;
    const clear = refuseDeposit(409, { error: "deposit_expired", message: "Too old.", charged: false });
    for (let i = 0; i < 2; i += 1) await expect(clear.open({ cap: 1_000_000 })).rejects.toMatchObject({ code: "deposit_expired", message: "Too old." });
    expect(to.seen.filter(({ body }) => !body.open)).toHaveLength(2);
  });

  it("refuses bad terms before it signs", async () => {
    for (const terms of [{ amount: "2000000" }, { payTo: base58Encode(wallet.address) }, { asset: "USDC" }, { network: "solana-mainnet-bridge" }]) {
      const to = server({ terms });
      await expect(client(to).open({ cap: 1_000_000 }), JSON.stringify(terms)).rejects.toThrow();
      expect(to.seen).toHaveLength(1);
    }
    await expect(client(server()).open({ cap: 10_000_001 })).rejects.toBeInstanceOf(PaymentLimitError);
    await expect(client(server()).open({ cap: "1.5" })).rejects.toThrow("whole number");
    expect(() => createSessionClient({ wallet, api: "http://example.com/api/v1" })).toThrow("https");
    // PQ402's own server has to use PQ402's own key.
    await expect(client(server(), { api: undefined }).open({ cap: 1_000_000 })).rejects.toMatchObject({ code: "invalid_answer" });
  });

  it("doesn't accept a wrong receipt or closing statement", async () => {
    await expect(client(server({ receipt: { amount: "1" } })).open({ cap: 1_000_000 })).rejects.toMatchObject({ code: "invalid_answer" });
    await expect(client(server(), { receiptKey: bytesToBase64(other.publicKey) }).open({ cap: 1_000_000 })).rejects.toMatchObject({ code: "invalid_answer" });
    for (const statement of [{ spent: "20000", refunded: "980000" }, { refunded: "1" }, { refundTransaction: null, refunded: "0" }, { sessionId: "00".repeat(32) }]) {
      const session = client(server({ statement }));
      await session.open({ cap: 1_000_000 });
      await session.call("txv2/size", input);
      await expect(session.close(), JSON.stringify(statement)).rejects.toMatchObject({ code: "invalid_answer" });
    }
  });
});
