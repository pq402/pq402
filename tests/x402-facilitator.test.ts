import { address, createKeyPairSignerFromBytes, getTransactionDecoder, partiallySignTransaction } from "@solana/kit";
import { base58Decode, base58Encode, MemoryPaymentStore } from "@pq402xyz/sdk";
import { NETWORK_SOLANA_DEVNET } from "@pq402xyz/sdk/x402";
import { createHash } from "node:crypto";
import { ed25519 } from "@noble/curves/ed25519.js";
import { FailedTransactionMetadata } from "litesvm";
import { describe, expect, it } from "vitest";
import { ChainRpcError, TOKEN_2022_PROGRAM_ADDRESS } from "./support/svm-chain.js";
import {
  NETWORK, USDC, TOKEN, COMPUTE, MEMO, LIGHTHOUSE, SYSTEM, PRICE, READONLY, WRITABLE, READONLY_SIGNER, WRITABLE_SIGNER, type Ix, chain, sponsor, buyer, seller,
  thief, le, ata, limit, price, memo, guard, transfer, hex, read, ZERO8, SOLFLARE, PHANTOM, passesLayout, usual, build, terms, request, facilitator,
  useChain, refused, expectReason,
} from "./support/exact.js";

/** Attacks on the facilitator that pays the network fees: what a payment may be. What it may cost and how often it settles are in the files beside this one. */
useChain();

describe("what settles", () => {
  it("pays the seller exactly, and only the fee leaves the fee payer", async () => {
    const asked = request(await build(await usual()));
    expect(await facilitator().verify(asked)).toEqual({ isValid: true, payer: buyer.address });
    const lamports = chain.balance(sponsor.address);
    const settled = await facilitator().settle(asked);
    expect(settled).toMatchObject({ success: true, payer: buyer.address, network: NETWORK, amount: "10000" });
    expect(settled.receipt).toBeUndefined();
    expect(await chain.tokenBalance(seller.address, USDC)).toBe(PRICE);
    expect(lamports - chain.balance(sponsor.address)).toBeLessThanOrEqual(10_001n);
    const order = chain.calls.map(({ method }) => method);
    expect(order.indexOf("simulateTransaction")).toBeLessThan(order.indexOf("sendTransaction"));
  });

  it("allows the guards of wallets anywhere, and more memos", async () => {
    // Lighthouse isn't on this chain, so only what the facilitator says before the simulation counts.
    const [mine, theirs] = [await ata(buyer.address), await ata(seller.address)];
    await passesLayout([
      read(theirs, PHANTOM.seller), limit(), read(mine, PHANTOM.account), price(), read(sponsor.address, PHANTOM.feePayer), await transfer(), memo("a"), memo("b"), read(mine, PHANTOM.after),
    ]);
    await passesLayout([...(await usual()), read(buyer.address, SOLFLARE.wallet), read(mine, SOLFLARE.account)]);
    expect(await facilitator().settle(request(await build([...(await usual()), memo("second")])))).toMatchObject({ success: true });
  });

  it("holds a memo that the seller asked for to its exact bytes", async () => {
    expect(await facilitator().settle(request(await build(await usual("order 7")), terms({}, { memo: "order 7" })))).toMatchObject({ success: true });
    await expectReason(await build(await usual("order 8")), terms({}, { memo: "order 7" }), "invalid_exact_svm_payload_memo_mismatch");
    await expectReason(await build([...(await usual("order 7")), memo("x")]), terms({}, { memo: "order 7" }), "invalid_exact_svm_payload_memo_count");
    await expectReason(await build((await usual()).slice(0, 3)), terms({}, { memo: "order 7" }), "invalid_exact_svm_payload_memo_count");
  });
});

describe("draining the fee payer", () => {
  const FUNDS = "invalid_exact_svm_payload_transaction_fee_payer_transferring_funds";
  const UNKNOWN = "invalid_exact_svm_payload_unknown_instruction";

  it("refuses its own tokens as the payment", async () => {
    await refused(request(await build([limit(), price(), await transfer({ owner: sponsor.address })], { signers: [] })), "invalid_exact_svm_payload_excessive_signers");
    // With the buyer as the second signer, through a memo account.
    const signedMemo: Ix = { ...memo("x"), accounts: [[buyer.address, READONLY_SIGNER]] };
    await refused(request(await build([limit(), price(), await transfer({ owner: sponsor.address }), signedMemo])), FUNDS);
  });

  it("refuses SOL transfers and any other program", async () => {
    const sol: Ix = { program: SYSTEM, accounts: [[sponsor.address, WRITABLE_SIGNER], [thief.address, WRITABLE]], data: Uint8Array.of(2, 0, 0, 0, ...le(900_000_000n, 8)) };
    await refused(request(await build([...(await usual()), sol])), FUNDS);
    await refused(request(await build([sol, ...(await usual())])), FUNDS);
    // Not the fee payer's money, but still a program that this facilitator doesn't know.
    await refused(request(await build([...(await usual()), { program: SYSTEM, accounts: [[buyer.address, WRITABLE_SIGNER], [thief.address, WRITABLE]], data: sol.data }])), UNKNOWN);
  });

  it("refuses approvals, account closing and account creation", async () => {
    const own = await ata(sponsor.address);
    for (const [data, accounts] of [
      [Uint8Array.of(4, ...le(1_000n, 8)), [[own, WRITABLE], [thief.address, READONLY], [sponsor.address, READONLY_SIGNER]]],
      [Uint8Array.of(9), [[own, WRITABLE], [thief.address, WRITABLE], [sponsor.address, READONLY_SIGNER]]],
    ] as Array<[Uint8Array, Ix["accounts"]]>) {
      await refused(request(await build([...(await usual()), { program: TOKEN, accounts, data }])), FUNDS);
    }
    const create: Ix = {
      program: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL", data: Uint8Array.of(1),
      accounts: [[sponsor.address, WRITABLE_SIGNER], [await ata(thief.address), WRITABLE], [thief.address, READONLY], [USDC, READONLY], [SYSTEM, READONLY], [TOKEN, READONLY]],
    };
    await refused(request(await build([create, ...(await usual())])), FUNDS);
  });

  it("refuses it in a guard, a memo or as an extra transfer account, and guards that write", async () => {
    await refused(request(await build([...(await usual()), guard(5, [[sponsor.address, READONLY]])])), FUNDS);
    await refused(request(await build([limit(), price(), await transfer(), { ...memo("x"), accounts: [[sponsor.address, READONLY_SIGNER]] }])), FUNDS);
    await refused(request(await build([limit(), price(), await transfer({ more: [[sponsor.address, READONLY]] })])), FUNDS);
    for (const first of [0, 1, 18, 255]) await refused(request(await build([...(await usual()), guard(first)])), "invalid_exact_svm_payload_invalid_lighthouse_instruction");
    await refused(request(await build([...(await usual()), { program: LIGHTHOUSE, data: new Uint8Array() }])), "invalid_exact_svm_payload_invalid_lighthouse_instruction");
  });

  describe("guards that a wallet added", () => {
    const NOT_ALLOWED = "invalid_exact_svm_payload_guard_not_allowed";
    const CLOCK = "SysvarC1ock11111111111111111111111111111111";
    const withGuard = async (item: Ix) => request(await build([...(await usual()), item]));
    /** Refused from the bytes alone, so one call is enough. */
    const no = async (item: Ix, reason = NOT_ALLOWED) => expect((await facilitator().verify(await withGuard(item))).invalidReason).toBe(reason);

    it("have the lengths that x402's issue 3318 reports of Phantom, and pass as captured", async () => {
      expect([PHANTOM.seller, PHANTOM.account, PHANTOM.feePayer, PHANTOM.after].map((data) => hex(data).length)).toEqual([17, 52, 16, 27]);
      for (const [account, data] of [[buyer.address, PHANTOM.wallet], [await ata(buyer.address), PHANTOM.owner], [await ata(seller.address), PHANTOM.owner]] as const) await passesLayout([...(await usual()), read(account, data)]);
    });

    it("can't read the clock, whatever instruction they use", async () => {
      // 15 needs no account. The others are given the clock as the one to check, or as a second one to compare with.
      const bodies: Record<number, string> = { 5: `01 ${ZERO8} 00`, 6: `01 01 ${ZERO8} 00`, 9: `02 ${ZERO8} 04`, 10: `01 02 ${ZERO8} 04` };
      const mine = await ata(buyer.address);
      for (let kind = 2; kind <= 17; kind += 1) {
        const data = hex(`${kind.toString(16).padStart(2, "0")} 04 ${bodies[kind] ?? `00 00 ${ZERO8} 05`}`);
        // Nor may an instruction that isn't known here check anything else.
        for (const accounts of [[], [CLOCK], [mine, CLOCK], ...(kind in bodies ? [] : [[mine]])]) await no({ program: LIGHTHOUSE, accounts: accounts.map((key) => [key, READONLY]), data });
      }
      await refused(await withGuard({ program: LIGHTHOUSE, data: hex(`0f04 00 ${ZERO8} 05`) }), NOT_ALLOWED);
    });

    it("can only check what other payments don't change", async () => {
      const [mine, theirs] = [await ata(buyer.address), await ata(seller.address)];
      const all: Record<string, string> = {
        lamports: `05 04 00 ${ZERO8} 04`, length: `05 04 01 ${ZERO8} 00`, owner: `05 04 02 ${"00".repeat(32)} 00`, known: "05 04 03 00 00", hash: `05 04 08 ${"ab".repeat(32)} 00 a501`,
        rent: `05 04 04 ${ZERO8} 00`, signer: "05 04 05 01 00", writable: "05 04 06 01 00", executable: "05 04 07 00 00",
        mint: `09 04 00 ${"ab".repeat(32)} 00`, holder: `09 04 01 ${"ab".repeat(32)} 00`, amount: `09 04 02 ${ZERO8} 04`, delegate: `09 04 03 01 ${"ab".repeat(32)} 01`,
        state: "09 04 04 01 00", native: `09 04 05 01 ${ZERO8} 00`, delegated: `09 04 06 ${ZERO8} 00`, close: "09 04 07 00 00", derived: "09 04 08",
      };
      const token = ["mint", "holder", "delegate", "state", "native", "delegated", "close", "derived"];
      const allowed = new Map<string, string[]>([
        [buyer.address, ["lamports", "length", "owner", "known"]],
        [mine, ["length", "owner", "known", "hash", "amount", ...token]],
        [theirs, ["length", "owner", "known", ...token]],
        [sponsor.address, ["length", "owner", "known"]],
        [seller.address, []], [thief.address, []], [USDC, []],
      ]);
      for (const [account, names] of allowed) {
        for (const [name, data] of Object.entries(all)) {
          const { invalidReason } = await facilitator().verify(await withGuard(read(account, data)));
          const refusal = account === sponsor.address ? FUNDS : NOT_ALLOWED;
          expect([account, name, invalidReason]).toEqual([account, name, names.includes(name) ? "invalid_exact_svm_transaction_simulation_failed" : refusal]);
        }
      }
    });

    it("can only say of the fee payer that it is a plain wallet, and nothing else may name it", async () => {
      for (const data of [
        `0604 02 03 01 00 01 ${ZERO8} 00`, `0604 02 03 00 01 01 ${ZERO8} 00`, "0604 02 03 00 00 01 0100000000000000 00", `0604 02 03 00 00 01 ${ZERO8} 04`,
        `0604 01 02 ${"00".repeat(31)}01 00`, `0604 01 02 ${"00".repeat(32)} 01`, PHANTOM.wallet, "0a04 01 08",
      ]) await no(read(sponsor.address, data), FUNDS);
      const good = read(sponsor.address, PHANTOM.feePayer);
      await no({ ...good, accounts: [[sponsor.address, READONLY], [buyer.address, READONLY]] }, FUNDS);
      await no({ ...good, program: MEMO }, FUNDS);
    });

    it("are read to the last byte", async () => {
      const mine = await ata(buyer.address);
      const good = hex(PHANTOM.account);
      for (let length = 1; length < good.length; length += 1) await no({ ...read(mine, ""), data: good.slice(0, length) });
      for (const data of [
        `${PHANTOM.account} 00`, `${PHANTOM.seller} 08`, "0604 00", `0604 80 01 ${ZERO8} 00`, `0607 01 01 ${ZERO8} 00`, `0504 01 ${ZERO8} 08`, "0504 03 09 00", "0504 03 00 02", "0504 09",
        "0904 03 02 00", "0904 09", "0904 04 01 08", `0504 08 ${"ab".repeat(32)} 00 8000`, `0504 08 ${"ab".repeat(32)} 00 80808001`,
      ]) await no(read(mine, data));
    });

    it("can be six at most", async () => {
      const one = read(await ata(buyer.address), "09 04 08");
      await passesLayout([...(await usual()), ...Array<Ix>(6).fill(one)]);
      await refused(request(await build([...(await usual()), ...Array<Ix>(7).fill(one)])), "invalid_exact_svm_payload_guard_count_exceeded");
    });
  });

  it("caps the compute limit and price", async () => {
    await refused(request(await build([limit(200_001n), price(), await transfer()])), "invalid_exact_svm_payload_transaction_instructions_compute_limit_instruction_too_high");
    await refused(request(await build([limit(), price(50_001n), await transfer()])), "invalid_exact_svm_payload_transaction_instructions_compute_price_instruction_too_high");
    await refused(request(await build([limit(), price(2n ** 64n - 1n), await transfer()])), "invalid_exact_svm_payload_transaction_instructions_compute_price_instruction_too_high");
    const lamports = chain.balance(sponsor.address);
    expect(await facilitator().settle(request(await build([limit(200_000n), price(50_000n), await transfer()])))).toMatchObject({ success: true });
    expect(lamports - chain.balance(sponsor.address)).toBe(20_000n);
  });

  it("refuses other compute budget instructions, a second one, and a changed order", async () => {
    const LAYOUT = "invalid_exact_svm_payload_transaction_instructions_";
    const pay = await transfer();
    await refused(request(await build([{ program: COMPUTE, data: Uint8Array.of(1, ...le(256_000n, 4)) }, limit(), price(), pay])), `${LAYOUT}compute_limit_instruction`);
    await refused(request(await build([price(), limit(), pay])), `${LAYOUT}compute_limit_instruction`);
    await refused(request(await build([limit(), pay])), `${LAYOUT}compute_price_instruction`);
    await refused(request(await build([pay])), `${LAYOUT}compute_limit_instruction`);
    await refused(request(await build([limit(), price(), memo("x"), pay])), `${LAYOUT}order`);
    await refused(request(await build([limit(), price(), pay, price(9n)])), `${LAYOUT}order`);
    await refused(request(await build([limit(), price(), pay, await transfer({ amount: 1n })])), `${LAYOUT}order`);
  });

  it("only pays fees for the sellers it is told to, and never for itself", async () => {
    await refused(request(await build(await usual())), "pay_to_not_allowed", { payTo: [thief.address] });
    const own = terms({ payTo: sponsor.address });
    await refused(request(await build([limit(), price(), await transfer({ to: await ata(sponsor.address) })]), own), "invalid_payment_requirements");
    expect(() => facilitator({ payTo: [sponsor.address] })).toThrow("can't be a seller");
    expect(() => facilitator({ payTo: [] })).toThrow("payTo");
    // Nobody has a key for it, so money sent there is lost.
    expect(() => facilitator({ payTo: [seller.address, SYSTEM] })).toThrow("payTo");
    const lost = terms({ payTo: SYSTEM });
    await chain.createTokenAccount(SYSTEM, USDC, 0n);
    await refused(request(await build([limit(), price(), await transfer({ to: await ata(SYSTEM) }), memo("lost")]), lost), "invalid_payment_requirements");
  });

  it("refuses to start with caps above the spec's, or on Mainnet without a store", () => {
    expect(() => facilitator({ maxComputeUnits: 400_001 })).toThrow("maxComputeUnits");
    expect(() => facilitator({ maxComputeUnitPrice: 5_000_001 })).toThrow("maxComputeUnitPrice");
    expect(() => facilitator({ store: undefined })).toThrow("payment store");
    expect(() => facilitator({ store: new MemoryPaymentStore() })).toThrow("outlives a restart");
    expect(() => facilitator({ store: { claim: async () => true, release: async () => undefined } as never })).toThrow("settlement records");
    expect(() => facilitator({ assets: undefined })).toThrow("assets");
    expect(() => facilitator({ assets: { [USDC]: 0n } })).toThrow("assets");
    expect(() => facilitator({ feeBudget: undefined })).toThrow("feeBudget");
    expect(() => facilitator({ feeBudget: { lamports: 0n } })).toThrow("feeBudget");
  });
});

describe("a payment that isn't the one asked for", () => {
  it("refuses another amount, seller, token or buyer", async () => {
    for (const amount of [PRICE - 1n, PRICE + 1n, 0n]) await refused(request(await build([limit(), price(), await transfer({ amount })])), "invalid_exact_svm_payload_amount_mismatch");
    await refused(request(await build([limit(), price(), await transfer({ to: await ata(thief.address) })])), "invalid_exact_svm_payload_recipient_mismatch");
    // The wallet itself instead of its token account.
    await refused(request(await build([limit(), price(), await transfer({ to: seller.address })])), "invalid_exact_svm_payload_recipient_mismatch");
    const fake = chain.createWallet(9).address;
    chain.createMint({ address: fake, decimals: 6 });
    await refused(request(await build([limit(), price(), await transfer({ mint: fake })])), "invalid_exact_svm_payload_mint_mismatch");
    await refused(request(await build([limit(), price(), await transfer({ mint: fake })]), terms({ asset: fake })), "invalid_payment_requirements");
    await refused(request(await build([limit(), price(), await transfer({ program: TOKEN_2022_PROGRAM_ADDRESS })])), "invalid_exact_svm_payload_mint_mismatch");
  });

  it("refuses no transfer, a plain Transfer, and a multisig", async () => {
    await refused(request(await build([limit(), price(), { ...memo("x"), accounts: [[buyer.address, READONLY_SIGNER]] }])), "invalid_exact_svm_payload_no_transfer_instruction");
    const pay = await transfer();
    await refused(request(await build([limit(), price(), { ...pay, data: Uint8Array.of(3, ...le(PRICE, 8)) }])), "invalid_exact_svm_payload_unknown_instruction");
    await refused(request(await build([limit(), price(), await transfer({ more: [[thief.address, READONLY]] })])), "invalid_exact_svm_payload_no_transfer_instruction");
  });

  it("accepts only the signatures that Solana accepts", async () => {
    const { Point } = ed25519;
    const { ORDER } = Point.Fn;
    const number = (bytes: Uint8Array) => bytes.reduceRight((sum, byte) => (sum << 8n) | BigInt(byte), 0n);
    const digest = (...parts: Uint8Array[]) => createHash("sha512").update(Buffer.concat(parts)).digest();
    const secret = digest(buyer.secretKey.subarray(0, 32)).subarray(0, 32);
    secret[0]! &= 248;
    secret[31] = (secret[31]! & 127) | 64;
    const key = base58Decode(buyer.address);
    const sign = (R: typeof Point.BASE, r: bigint, message: Uint8Array) => {
      const k = number(digest(R.toBytes(), key, message)) % ORDER;
      return Buffer.concat([R.toBytes(), le((r + k * (number(secret) % ORDER)) % ORDER, 32)]);
    };
    const order8 = Array.from({ length: 50 }, (_, y) => { try { return Point.fromBytes(le(BigInt(y + 2), 32)); } catch { return Point.ZERO; } })
      .map((point) => point.multiplyUnsafe(ORDER - 1n).add(point)).find((point) => !point.double().double().is0())!;
    const own = await build(await usual());
    // Whoever made this key knows no secret for it. Its part of the equation is always zero.
    const small = base58Encode(Point.ZERO.toBytes());
    const forged = await build([limit(), price(), await transfer({ owner: small }), memo("nonce")], { signers: [] });
    const cases: Array<[string, string, (message: Uint8Array) => Uint8Array, boolean]> = [
      ["normal", own, (message) => sign(Point.BASE.multiply(12_345n), 12_345n, message), true],
      ["R with a part of order 8", own, (message) => sign(Point.BASE.multiply(12_345n).add(order8), 12_345n, message), false],
      ["R of small order", own, (message) => sign(Point.ZERO, 0n, message), false],
      ["s that isn't reduced", own, (message) => {
        const signature = sign(Point.BASE.multiply(12_345n), 12_345n, message);
        return Buffer.concat([signature.subarray(0, 32), le(number(signature.subarray(32)) + ORDER, 32)]);
      }, false],
      ["key of small order", forged, () => Buffer.concat([Point.BASE.toBytes(), le(1n, 32)]), false],
    ];
    const seen = [];
    for (const [name, transaction, make] of cases) {
      const wire = Buffer.from(transaction, "base64");
      wire.set(make(wire.subarray(129)), 65);
      const { invalidReason } = await facilitator().verify(request(wire.toString("base64")));
      // The runtime's own answer, with the fee payer's signature.
      const paid = await partiallySignTransaction([(await createKeyPairSignerFromBytes(sponsor.secretKey)).keyPair], getTransactionDecoder().decode(wire));
      const result = chain.svm.sendTransaction(paid);
      seen.push([name, invalidReason, result instanceof FailedTransactionMetadata ? result.toString() : "landed"]);
    }
    expect(seen).toEqual(cases.map(([name, , , isGood]) => [name, isGood ? undefined : "invalid_exact_svm_payload_signature_invalid", isGood ? "landed" : expect.stringContaining("SignatureFailure")]));
    expect(await chain.tokenBalance(seller.address, USDC)).toBe(PRICE);
  });

  it("refuses a bad or missing signature, more signers and another fee payer", async () => {
    const good = Buffer.from(await build(await usual()), "base64");
    const flipped = Buffer.from(good);
    flipped[70]! ^= 1;
    await refused(request(flipped.toString("base64")), "invalid_exact_svm_payload_signature_invalid");
    await refused(request(await build(await usual(), { signers: [] })), "invalid_exact_svm_payload_signature_invalid");
    // One bit of what was signed.
    const changed = Buffer.from(good);
    changed[changed.length - 2]! ^= 1;
    await refused(request(changed.toString("base64")), "invalid_exact_svm_payload_signature_invalid");
    const cosigned: Ix = { ...memo("x"), accounts: [[thief.address, READONLY_SIGNER]] };
    await refused(request(await build([limit(), price(), await transfer(), cosigned], { signers: [buyer, thief] })), "invalid_exact_svm_payload_excessive_signers");
    await refused(request(await build(await usual(), { feePayer: thief.address })), "invalid_exact_svm_fee_payer_mismatch");
    await refused(request(await build(await usual()), terms({}, { feePayer: thief.address })), "invalid_exact_svm_fee_payer_not_managed_by_facilitator");
    await refused(request(await build(await usual()), terms({}, { feePayer: undefined })), "invalid_exact_svm_payload_missing_fee_payer");
  });

  it("refuses other versions, lookup tables, leftover bytes and junk", async () => {
    const good = Buffer.from(await build(await usual()), "base64");
    const DECODE = "invalid_exact_svm_payload_transaction_could_not_be_decoded";
    await refused(request(await build(await usual(), { version: "legacy" })), "unsupported_transaction_version");
    await refused(request(Buffer.concat([Buffer.of(0x81), good]).toString("base64")), "unsupported_transaction_version");
    // The last byte counts the lookup tables.
    await refused(request(Buffer.concat([good.subarray(0, -1), Buffer.of(1), Buffer.alloc(34)]).toString("base64")), "invalid_exact_svm_smart_wallet_alt_resolution_not_available");
    await refused(request(Buffer.concat([good, Buffer.of(0)]).toString("base64")), DECODE);
    for (let cut = 0; cut < good.length; cut += 7) {
      expect((await facilitator().verify(request(good.subarray(0, cut).toString("base64")))).isValid).toBe(false);
    }
    await refused(request("A".repeat(4_000)), "invalid_exact_svm_payload_transaction_size_exceeded");
    for (const junk of [undefined, null, 7, {}, ["x"]]) await refused(request(junk), DECODE);
    for (const body of [null, {}, { x402Version: 2 }, { x402Version: 2, paymentPayload: {}, paymentRequirements: {} }]) {
      expect((await facilitator().settle(body as never)).success).toBe(false);
    }
  });

  it("refuses terms it doesn't support instead of ignoring them", async () => {
    const wire = await build(await usual());
    await refused(request(wire, terms({}, { splits: [{ payTo: thief.address, amount: "1" }] })), "split_count_exceeded");
    await refused(request(wire, terms({}, { ataCreationRequired: true })), "split_ata_creation_not_authorized");
    await refused(request(wire, terms({}, { paymentFlow: "escrow" })), "invalid_payment_requirements");
    await refused(request(wire, terms({ scheme: "upto" })), "invalid_exact_svm_unsupported_scheme");
    await refused(request(wire, terms({ network: NETWORK_SOLANA_DEVNET })), "invalid_exact_svm_network_mismatch");
    for (const name of ["amount", "payTo", "asset"] as const) {
      const asked = request(wire);
      await refused({ ...asked, paymentPayload: { ...asked.paymentPayload, accepted: terms({ [name]: "1" }) } }, "invalid_payment_requirements");
    }
  });

  it("refuses what the chain says would fail", async () => {
    await refused(request(await build([limit(), price(), await transfer({ amount: 2_000_000n })]), terms({ amount: "2000000" })), "invalid_exact_svm_transaction_simulation_failed");
    const old = await build(await usual());
    chain.expireBlockhash();
    await refused(request(old), "invalid_exact_svm_transaction_simulation_failed");
    const nobody = chain.createWallet(8).address;
    await refused(request(await build([limit(), price(), await transfer({ to: await ata(nobody) })]), terms({ payTo: nobody })), "invalid_exact_svm_recipient_ata_missing");
  });

  it("refuses a Token-2022 mint with transfer fees", async () => {
    const mint = chain.createWallet(7).address;
    chain.createMint({ address: mint, decimals: 6, tokenProgram: TOKEN_2022_PROGRAM_ADDRESS });
    const plain = chain.svm.getAccount(address(mint));
    if (!plain.exists) throw new Error("no mint");
    const data = new Uint8Array(166 + 4 + 108);
    data.set(plain.data.slice(0, 82));
    data[165] = 1;
    data.set([1, 0, 108, 0], 166);
    chain.svm.setAccount({ ...plain, data, space: BigInt(data.length) } as never);
    const pay = await transfer({ mint, program: TOKEN_2022_PROGRAM_ADDRESS });
    await refused(request(await build([limit(), price(), pay]), terms({ asset: mint })), "invalid_payment_requirements", { assets: { [mint]: 1n } });
  });

  it("refuses an RPC server on another network, and never quotes its address", async () => {
    chain.onCall("getGenesisHash", () => "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG");
    await refused(request(await build(await usual())), "solana_unavailable");
    expect(await facilitator().isReady()).toBe(false);
    chain.onCall("getGenesisHash", () => { throw new ChainRpcError(-32000, `failed at ${chain.url}/secret-key`); });
    expect(JSON.stringify(await facilitator().verify(request(await build(await usual()))))).not.toMatch(/127\.0\.0\.1|secret/);
  });

  it.each([[{ value: null }], [{ value: {} }], [null], [{ value: { err: undefined } }]])("doesn't take the simulation %j for a success", async (answer) => {
    chain.onCall("simulateTransaction", () => answer);
    await refused(request(await build(await usual())), "invalid_exact_svm_transaction_simulation_failed");
  });
});
