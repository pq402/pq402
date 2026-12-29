/**
 * Property tests. A failure prints the seed and the smallest failing input.
 *
 *   FUZZ_SEED=123 pnpm --filter @pq402/tests test    other inputs (the default seed is 402)
 *   FUZZ_SCALE=20 pnpm --filter @pq402/tests test    20 times as many runs
 */
import * as fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import {
  attachSignature,
  base58Encode,
  base64ToBytes,
  buildDualSignedPaymentMessage,
  bytesToBase64,
  bytesToHex,
  canonicalJson,
  computeTransactionId,
  concatBytes,
  createPaywall,
  createPq402Client,
  DEFAULT_MAX_LAMPORTS,
  deriveMlDsa65Keypair,
  equalBytes,
  findSystemTransfer,
  hexToBytes,
  MAX_TX_V2_BYTES,
  NETWORK_EDGENET_PQ,
  parseTransactionV2,
  PaymentLimitError,
  SCHEME_ML_DSA_44,
  serializeMessageV2,
  serializeTransactionV2,
  signDeliveryReceipt,
  unsignedTypedSignatures,
  verifyDeliveryReceipt,
  verifyTypedSignature,
  type DeliveryReceiptFields,
  type FacilitatorRequest,
  type PaymentPayload,
  type PaymentRequired,
} from "@pq402xyz/sdk";
import { checkTransaction, fill, readVectors, sdkAccepts, vectorFacilitator, wallet } from "./support.js";

const seed = Number(process.env.FUZZ_SEED ?? 402);
const scale = Number(process.env.FUZZ_SCALE ?? 1);
const runs = (count: number) => ({ seed, numRuns: Math.ceil(count * scale) });
vi.setConfig({ testTimeout: 30_000 * Math.max(1, scale) });

const U64_MAX = 2n ** 64n - 1n;
const bytes = (length: number) => fc.uint8Array({ minLength: length, maxLength: length });
const byte = fc.integer({ min: 0, max: 255 });
/** Clusters around the edges of u64, where an amount could wrap, go negative or be cut short. */
const lamports = fc.oneof(
  fc.bigInt({ min: -3n, max: 3n }),
  fc.bigInt({ min: U64_MAX - 3n, max: U64_MAX + 3n }),
  fc.bigInt({ min: 1n, max: U64_MAX }),
  fc.bigInt({ min: 2n ** 64n, max: 2n ** 130n }),
);

const facilitatorSigner = wallet(1);
const payer = wallet(2);
const seller = fill(9);

function payment(amount: bigint) {
  const { message } = buildDualSignedPaymentMessage({
    feePayer: facilitatorSigner.address,
    payer: payer.address,
    payTo: seller,
    lamports: amount,
    recentBlockhash: fill(5),
  });
  return attachSignature(serializeTransactionV2(message, unsignedTypedSignatures([facilitatorSigner, payer])), 1, payer);
}

describe("wire format", () => {
  const typedSignature = fc.oneof(
    fc.record({ bump: byte, publicKey: bytes(1312), signature: bytes(2420) }).map((s) => ({
      parsed: { scheme: 1, ...s },
      encoded: concatBytes(Uint8Array.of(1, s.bump), s.publicKey, s.signature),
    })),
    bytes(64).map((signature) => ({ parsed: { scheme: 0, signature }, encoded: concatBytes(Uint8Array.of(0), signature) })),
  );
  /** Messages within the limits of SIMD-0385. */
  const transaction = fc
    .tuple(fc.array(typedSignature, { minLength: 1, maxLength: 12 }), byte)
    .chain(([slots, extra]) =>
      fc.record({
        slots: fc.constant(slots),
        numReadonlySignedAccounts: fc.nat(slots.length - 1),
        numReadonlyUnsignedAccounts: fc.constant(extra % 4),
        addresses: fc.uniqueArray(bytes(32), { minLength: slots.length + (extra % 4), maxLength: 64, selector: bytesToHex }),
      }),
    )
    .chain((parts) => {
      const index = fc.nat(parts.addresses.length - 1);
      // Address 0 is the fee payer, which can't be a program. So a message with one address has no instructions.
      const last = parts.addresses.length - 1;
      const program = fc.integer({ min: 1, max: Math.max(1, last) });
      const instruction = fc.record({ programIndex: program, accountIndexes: fc.array(index, { maxLength: 20 }), data: fc.uint8Array({ maxLength: 300 }) });
      const u32 = fc.integer({ min: 0, max: 0xffff_ffff });
      return fc.record({
        slots: fc.constant(parts.slots),
        input: fc.record({
          numRequiredSignatures: fc.constant(parts.slots.length),
          numReadonlySignedAccounts: fc.constant(parts.numReadonlySignedAccounts),
          numReadonlyUnsignedAccounts: fc.constant(parts.numReadonlyUnsignedAccounts),
          lifetimeSpecifier: bytes(32),
          addresses: fc.constant(parts.addresses),
          instructions: fc.array(instruction, { maxLength: last > 0 ? 64 : 0 }),
          computeUnitLimit: u32,
          loadedAccountsDataSizeLimit: u32,
        }),
      });
    });

  it("parse gives back what serialize was given, or serialize refuses the size", async () => {
    await fc.assert(
      fc.property(transaction, ({ slots, input }) => {
        const encoded = serializeMessageV2(input);
        const encodedSlots = slots.map((slot) => slot.encoded);
        if (concatBytes(encoded, ...encodedSlots).length > MAX_TX_V2_BYTES) {
          expect(() => serializeTransactionV2(encoded, encodedSlots)).toThrow(/cap/);
          return;
        }
        const parsed = parseTransactionV2(serializeTransactionV2(encoded, encodedSlots));
        const config = new DataView(parsed.configValues.slice().buffer);
        const { numRequiredSignatures, numReadonlySignedAccounts, numReadonlyUnsignedAccounts } = input;
        expect(parsed).toMatchObject({ version: 0x82, numRequiredSignatures, numReadonlySignedAccounts, numReadonlyUnsignedAccounts });
        expect([config.getUint32(0, true), config.getUint32(4, true)]).toEqual([input.computeUnitLimit, input.loadedAccountsDataSizeLimit]);
        expect(parsed.lifetimeSpecifier).toEqual(input.lifetimeSpecifier);
        expect(parsed.addresses).toEqual(input.addresses);
        expect(parsed.instructions).toEqual(input.instructions);
        expect(parsed.message).toEqual(encoded);
        expect(parsed.signatures).toEqual(slots.map((slot) => slot.parsed));
      }),
      runs(2500),
    );
  });

  /**
   * Everything `parseTransactionV2` says when it refuses. Anything else would be a crash.
   * The scheme reads "undefined" when the instruction headers are cut short.
   */
  const PARSER_ERROR = new RegExp(
    `^(${[
      "Transaction is not TransactionV2 \\(version byte 0x82\\)",
      "Message ended early",
      "Transaction is \\d+ bytes; the TxV2 cap is 8192",
      "Too many (signers|instructions|addresses)",
      "Fee payer cannot be readonly",
      "The fee payer cannot be a program",
      "Too few addresses for the header",
      "An address appears twice",
      "Unknown config bit",
      "Half a priority fee",
      "Bad heap size",
      "An account index is out of range",
      "Unsupported signature scheme (\\d+|undefined)",
      "Typed signatures ended early",
      "Typed signature truncated",
      "Trailing bytes after typed signatures",
    ].join("|")})$`,
  );
  const refuses = (wire: Uint8Array) => {
    try {
      parseTransactionV2(wire);
    } catch (error) {
      expect((error as Error).constructor).toBe(Error);
      expect((error as Error).message).toMatch(PARSER_ERROR);
    }
    expect(checkTransaction(wire)).not.toBeNull();
    expect(sdkAccepts(wire)).toBe(false);
  };

  it("arbitrary bytes never crash the parser and never verify", async () => {
    const headed = fc.tuple(fc.constantFrom(0, 1, 2, 3), byte, byte, fc.uint8Array({ maxLength: 9000 })).map(([signers, ix, addresses, rest]) => {
      const wire = concatBytes(Uint8Array.of(0x82, signers, 0, 1), new Uint8Array(38), rest);
      wire[40] = ix % 4;
      wire[41] = addresses % 8;
      return wire;
    });
    await fc.assert(fc.property(fc.oneof(fc.uint8Array({ maxLength: 9000 }), headed), refuses), runs(15000));
  });

  const valid = readVectors<{ valid: Array<{ wireHex: string }> }>("transaction-v2.json").valid.map((v) => hexToBytes(v.wireHex));
  const position = fc.oneof(fc.nat(200), fc.nat(8191));
  const mutation = fc.oneof(
    fc.record({ kind: fc.constant("flip" as const), at: position, value: fc.integer({ min: 1, max: 255 }) }),
    fc.record({ kind: fc.constant("cut" as const), at: position, length: fc.integer({ min: 1, max: 4000 }) }),
    fc.record({ kind: fc.constant("insert" as const), at: position, data: fc.uint8Array({ minLength: 1, maxLength: 600 }) }),
  );
  const mutate = (wire: Uint8Array, m: typeof mutation extends fc.Arbitrary<infer T> ? T : never) => {
    const at = m.at % wire.length;
    if (m.kind === "cut") return concatBytes(wire.subarray(0, at), wire.subarray(at + m.length));
    if (m.kind === "insert") return concatBytes(wire.subarray(0, at), m.data, wire.subarray(at));
    const out = wire.slice();
    out[at]! ^= m.value;
    return out;
  };

  it("a changed transaction never crashes the parser and never verifies", async () => {
    expect(valid.map(checkTransaction)).toEqual([null, null, null]);
    await fc.assert(
      fc.property(fc.constantFrom(...valid), fc.array(mutation, { minLength: 1, maxLength: 3 }), (original, mutations) => {
        const wire = mutations.reduce(mutate, original);
        fc.pre(wire.length > 0 && !equalBytes(wire, original));
        refuses(wire);
      }),
      runs(15000),
    );
  });

  it("the facilitator never accepts a payment whose message or payer signature changed", async () => {
    const { facilitator } = vectorFacilitator();
    const { request } = readVectors<{ valid: Array<{ request: FacilitatorRequest }> }>("facilitator.json").valid[0]!;
    const payload = request.paymentPayload.payload as { transaction: string };
    const original = base64ToBytes(payload.transaction);
    // Slot 0's signature is the facilitator's own to fill in, so it is the one part that may differ.
    const signedPart = (wire: Uint8Array) => {
      const tx = parseTransactionV2(wire);
      const [first, second] = tx.signatures;
      return bytesToHex(concatBytes(tx.message, first!.publicKey!, second!.publicKey!, second!.signature));
    };
    await fc.assert(
      fc.asyncProperty(fc.array(mutation, { minLength: 1, maxLength: 2 }), async (mutations) => {
        const wire = mutations.reduce(mutate, original);
        fc.pre(wire.length > 0);
        const paymentPayload = { ...request.paymentPayload, payload: { ...payload, transaction: bytesToBase64(wire) } } as PaymentPayload;
        const result = await facilitator.verify({ ...request, paymentPayload });
        if (result.isValid) expect(signedPart(wire)).toBe(signedPart(original));
        else expect(result.invalidReason).toMatch(/^[a-z0-9]+(_[a-z0-9]+)+$/);
      }),
      runs(5000),
    );
  });
});

describe("amounts", () => {
  it("a payment is built for 1 to 2^64 - 1 lamports, holds exactly that amount, and for nothing else", async () => {
    await fc.assert(
      fc.property(lamports, (amount) => {
        const build = () =>
          buildDualSignedPaymentMessage({
            feePayer: facilitatorSigner.address,
            payer: payer.address,
            payTo: seller,
            lamports: amount,
            recentBlockhash: fill(5),
          }).message;
        if (amount < 1n || amount > U64_MAX) {
          expect(build).toThrow(/positive|u64/);
          return;
        }
        const tx = parseTransactionV2(serializeTransactionV2(build(), unsignedTypedSignatures([facilitatorSigner, payer])));
        expect(findSystemTransfer(tx)).toEqual({ fromIndex: 1, toIndex: 2, lamports: amount });
      }),
      runs(10000),
    );
  });

  it("a paywall starts only with a price in the same range", async () => {
    const { facilitator } = vectorFacilitator();
    await fc.assert(
      fc.property(lamports, (priceLamports) => {
        const start = () => createPaywall({ priceLamports, facilitator });
        if (priceLamports < 1n || priceLamports > U64_MAX) expect(start).toThrow(/priceLamports/);
        else expect(start).not.toThrow();
      }),
      runs(10000),
    );
  });

  it("the facilitator accepts a payment if and only if it covers the price", async () => {
    const { facilitator } = vectorFacilitator();
    const paid = fc.oneof(fc.bigInt({ min: 1n, max: 3n }), fc.bigInt({ min: U64_MAX - 3n, max: U64_MAX }), fc.bigInt({ min: 1n, max: U64_MAX }));
    const difference = fc.oneof(fc.bigInt({ min: -3n, max: 3n }), fc.constantFrom(2n ** 32n, 2n ** 64n, 2n ** 64n - 1n));
    await fc.assert(
      fc.asyncProperty(paid, difference, async (amount, more) => {
        const price = amount + more;
        fc.pre(price >= 0n);
        const wire = payment(amount);
        const accepted = { scheme: "exact", network: NETWORK_EDGENET_PQ, amount: price.toString(), asset: "SOL", payTo: base58Encode(seller), maxTimeoutSeconds: 60 };
        const result = await facilitator.verify({
          x402Version: 2,
          paymentRequirements: accepted,
          paymentPayload: {
            x402Version: 2,
            accepted,
            payload: {
              mode: NETWORK_EDGENET_PQ,
              transaction: bytesToBase64(wire),
              payer: base58Encode(payer.address),
              feePayer: base58Encode(facilitatorSigner.address),
            },
          },
        });
        expect(result.isValid).toBe(amount >= price);
        if (!result.isValid) expect(result.invalidReason).toBe("insufficient_amount");
      }),
      runs(1500),
    );
  });
});

describe("receipts", () => {
  const key = deriveMlDsa65Keypair(fill(3));
  const text = fc.oneof(fc.string({ unit: "grapheme" }), fc.string({ unit: "binary" }), fc.webUrl());
  const fields = fc.record({
    mode: text,
    network: text,
    transaction: text,
    payer: text,
    payTo: text,
    amount: fc.bigInt({ min: 0n, max: U64_MAX }).map(String),
    asset: text,
    resource: text,
    settledAt: text,
  }) satisfies fc.Arbitrary<DeliveryReceiptFields>;

  it("key order never changes the canonical form, which is sorted keys and no spaces", async () => {
    const shuffled = fields.chain((value) => {
      const entries = Object.entries(value);
      return fc.tuple(fc.constant(value), fc.shuffledSubarray(entries, { minLength: entries.length }));
    });
    await fc.assert(
      fc.property(shuffled, ([value, entries]) => {
        const sorted = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1));
        const expected = `{${sorted.map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v)}`).join(",")}}`;
        expect(canonicalJson(value)).toBe(expected);
        expect(canonicalJson(Object.fromEntries(entries))).toBe(expected);
        expect(canonicalJson(JSON.parse(JSON.stringify(Object.fromEntries(entries))))).toBe(expected);
      }),
      runs(10000),
    );
  });

  it("changing, removing or adding any field breaks the signature", async () => {
    const change = fc.oneof(
      fc.record({ kind: fc.constant("set" as const), index: fc.nat(8), value: text }),
      fc.record({ kind: fc.constant("remove" as const), index: fc.nat(8) }),
      fc.record({ kind: fc.constant("add" as const), name: fc.string({ minLength: 1 }).filter((name) => name !== "__proto__"), value: text }),
    );
    await fc.assert(
      fc.property(fields, change, (original, edit) => {
        const receipt = signDeliveryReceipt(original, key);
        expect(verifyDeliveryReceipt(receipt, key.publicKey)).toEqual({ valid: true });
        const changed: Record<string, string> = { ...original };
        const name = edit.kind === "add" ? edit.name : Object.keys(original)[edit.index]!;
        if (edit.kind === "remove") delete changed[name];
        else {
          fc.pre(changed[name] !== edit.value);
          changed[name] = edit.value;
        }
        const forged = { ...receipt, fields: changed as unknown as DeliveryReceiptFields };
        expect(verifyDeliveryReceipt(forged, key.publicKey)).toEqual({ valid: false, reason: "invalid_receipt_signature" });
      }),
      runs(2500),
    );
  });

  it("adding a field named __proto__ breaks the signature", () => {
    const original = { mode: "m", network: "n", transaction: "t", payer: "p", payTo: "q", amount: "1", asset: "SOL", resource: "r", settledAt: "s" };
    const receipt = signDeliveryReceipt(original, key);
    const added = JSON.parse(JSON.stringify(original).replace("{", '{"__proto__":"added",')) as DeliveryReceiptFields;
    expect(verifyDeliveryReceipt({ ...receipt, fields: added }, key.publicKey).valid).toBe(false);
  });
});

describe("spending limit", () => {
  /** A shop that asks for `amount` and a payer whose secret key counts how often it is read. */
  function shop(amount: string) {
    const payments: PaymentPayload[] = [];
    let requests = 0;
    let keyReads = 0;
    const required: PaymentRequired = {
      x402Version: 2,
      resource: { url: "https://shop.example/report" },
      accepts: [
        {
          scheme: "exact",
          network: NETWORK_EDGENET_PQ,
          amount,
          asset: "SOL",
          payTo: base58Encode(seller),
          maxTimeoutSeconds: 60,
          extra: {
            feePayer: base58Encode(facilitatorSigner.address),
            feePayerPublicKey: bytesToBase64(facilitatorSigner.publicKey),
            feePayerBump: facilitatorSigner.bump,
            recentBlockhash: base58Encode(fill(5)),
          },
        },
      ],
    };
    const agent = {
      ...payer,
      get secretKey() {
        keyReads += 1;
        return payer.secretKey;
      },
    };
    const fetchImpl: typeof fetch = async (_input, init) => {
      requests += 1;
      if (!init?.body) return Response.json(required, { status: 402 });
      payments.push((JSON.parse(String(init.body)) as { paymentPayload: PaymentPayload }).paymentPayload);
      return Response.json({ ok: true });
    };
    return { agent, fetch: fetchImpl, payments, requests: () => requests, keyReads: () => keyReads };
  }

  const limit = fc.oneof(fc.constant(undefined), fc.bigInt({ min: 0n, max: 5n }), fc.bigInt({ min: 0n, max: U64_MAX }), fc.constant(2n ** 70n));
  const priceNear = (max: bigint) =>
    fc.oneof(fc.bigInt({ min: -3n, max: 3n }).map((d) => max + d), fc.bigInt({ min: 1n, max: U64_MAX })).filter((price) => price > 0n && price <= U64_MAX);
  const offer = limit.chain((max) => fc.tuple(fc.constant(max), max === 2n ** 70n ? fc.bigInt({ min: 1n, max: U64_MAX }) : priceNear(max ?? DEFAULT_MAX_LAMPORTS)));

  it("signs if and only if the price is within the limit, and otherwise sends nothing", async () => {
    await fc.assert(
      fc.asyncProperty(offer, async ([maxLamports, price]) => {
        const server = shop(price.toString());
        const client = createPq402Client({ keys: { agent: server.agent }, fetch: server.fetch, maxLamports });
        const outcome = await client.fetch("https://shop.example/report").catch((error: unknown) => error);
        if (price > (maxLamports ?? DEFAULT_MAX_LAMPORTS)) {
          expect(outcome).toBeInstanceOf(PaymentLimitError);
          expect({ requests: server.requests(), keyReads: server.keyReads() }).toEqual({ requests: 1, keyReads: 0 });
          return;
        }
        expect((outcome as Response).status).toBe(200);
        expect(server.payments).toHaveLength(1);
        const tx = parseTransactionV2(base64ToBytes((server.payments[0]!.payload as { transaction: string }).transaction));
        expect(tx.signatures[1]!.scheme).toBe(SCHEME_ML_DSA_44);
        expect(verifyTypedSignature(tx, 1)).toBe(true);
        expect(findSystemTransfer(tx)!.lamports).toBe(price);
        expect(computeTransactionId(tx.wire)).toMatch(/^[0-9a-f]{64}$/);
      }),
      runs(2000),
    );
  });

  it("never signs a price it can't read as 1 to 2^64 - 1 lamports, whatever the limit", async () => {
    const unreadable = fc.oneof(
      fc.string().filter((text) => !/^[0-9]{1,20}$/.test(text)),
      fc.bigInt({ min: 2n ** 64n, max: 2n ** 130n }).map(String),
      fc.constantFrom("0", "-1", "1.5", "1e3", "0x10", " 1", "1\n"),
    );
    await fc.assert(
      fc.asyncProperty(unreadable, async (amount) => {
        const server = shop(amount);
        const client = createPq402Client({ keys: { agent: server.agent }, fetch: server.fetch, maxLamports: 2n ** 140n });
        await expect(client.fetch("https://shop.example/report")).rejects.toThrow();
        expect({ requests: server.requests(), keyReads: server.keyReads() }).toEqual({ requests: 1, keyReads: 0 });
      }),
      runs(2500),
    );
  });
});
