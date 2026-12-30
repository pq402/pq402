import {
  AccountRole, address, appendTransactionMessageInstructions, blockhash, compileTransaction, createKeyPairSignerFromBytes, createTransactionMessage,
  getBase64EncodedWireTransaction, partiallySignTransaction, pipe, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import { createPaywall, HEADER_PAYMENT_RESPONSE, HEADER_PAYMENT_SIGNATURE, MemoryPaymentStore, encodeHeaderJson, type FacilitatorRequest, type PaymentRequirements, type PaymentStore } from "@pq402xyz/sdk";
import { createExactFacilitator, EXACT_USDC, NETWORK_SOLANA_DEVNET, NETWORK_SOLANA_MAINNET, standardExact, type ExactFacilitatorOptions } from "@pq402xyz/sdk/x402";
import { findAssociatedTokenPda } from "@solana-program/token";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ChainRpcError, DroppedAnswer, startSvmChain, TOKEN_2022_PROGRAM_ADDRESS, type SvmChain, type SvmWallet } from "./support/svm-chain.js";

/** Attacks on the facilitator that pays the network fees. @solana/kit builds the transactions, so this shares no code with it. */
const NETWORK = NETWORK_SOLANA_MAINNET;
const USDC = EXACT_USDC[NETWORK];
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const COMPUTE = "ComputeBudget111111111111111111111111111111";
const MEMO = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
const LIGHTHOUSE = "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95";
const SYSTEM = "11111111111111111111111111111111";
const PRICE = 10_000n;
const { READONLY, WRITABLE, READONLY_SIGNER, WRITABLE_SIGNER } = AccountRole;

interface Ix { program: string; accounts?: Array<[string, AccountRole]>; data: Uint8Array }

let chain: SvmChain;
let sponsor: SvmWallet;
let buyer: SvmWallet;
let seller: SvmWallet;
let thief: SvmWallet;
let store: MemoryPaymentStore;

const le = (value: bigint, length: number) => Uint8Array.from({ length }, (_, i) => Number((value >> BigInt(8 * i)) & 255n));
const text = (value: string) => new TextEncoder().encode(value);
const ata = async (owner: string, mint = USDC, program = TOKEN) => (await findAssociatedTokenPda({ owner: address(owner), mint: address(mint), tokenProgram: address(program) }))[0] as string;
const limit = (units = 60_000n): Ix => ({ program: COMPUTE, data: Uint8Array.of(2, ...le(units, 4)) });
const price = (value = 1n): Ix => ({ program: COMPUTE, data: Uint8Array.of(3, ...le(value, 8)) });
const memo = (value: string): Ix => ({ program: MEMO, data: text(value) });
const guard = (first: number, accounts: Ix["accounts"] = []): Ix => ({ program: LIGHTHOUSE, accounts, data: Uint8Array.of(first, 0) });
async function transfer(change: { from?: string; to?: string; owner?: string; amount?: bigint; mint?: string; program?: string; more?: Ix["accounts"] } = {}): Promise<Ix> {
  const { owner = buyer.address, mint = USDC, program = TOKEN } = change;
  return {
    program,
    accounts: [
      [change.from ?? (await ata(owner, mint, program)), WRITABLE], [mint, READONLY], [change.to ?? (await ata(seller.address, mint, program)), WRITABLE],
      [owner, READONLY_SIGNER], ...(change.more ?? []),
    ],
    data: Uint8Array.of(12, ...le(change.amount ?? PRICE, 8), 6),
  };
}
const usual = async (note = "nonce"): Promise<Ix[]> => [limit(), price(), await transfer(), memo(note)];

async function build(instructions: Ix[], change: { feePayer?: string; signers?: SvmWallet[]; version?: 0 | "legacy" } = {}): Promise<string> {
  const message = pipe(
    createTransactionMessage({ version: (change.version ?? 0) as 0 }),
    (tx) => setTransactionMessageFeePayer(address(change.feePayer ?? sponsor.address), tx),
    (tx) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: blockhash(chain.svm.latestBlockhash()), lastValidBlockHeight: 1_000n }, tx),
    (tx) => appendTransactionMessageInstructions(
      instructions.map(({ program, accounts = [], data }) => ({ programAddress: address(program), accounts: accounts.map(([key, role]) => ({ address: address(key), role })), data })), tx),
  );
  const keys = await Promise.all((change.signers ?? [buyer]).map(async (wallet) => (await createKeyPairSignerFromBytes(wallet.secretKey)).keyPair));
  return getBase64EncodedWireTransaction(await partiallySignTransaction(keys, compileTransaction(message)));
}

const terms = (change: Partial<PaymentRequirements> = {}, extra: Record<string, unknown> = {}): PaymentRequirements => ({
  scheme: "exact", network: NETWORK, amount: String(PRICE), asset: USDC, payTo: seller.address, maxTimeoutSeconds: 60, ...change, extra: { feePayer: sponsor.address, ...extra },
});
const request = (transaction: unknown, required = terms(), url = "https://shop.example/a"): FacilitatorRequest => ({
  x402Version: 2,
  paymentPayload: { x402Version: 2, resource: { url }, accepted: required, payload: { transaction } as never },
  paymentRequirements: required,
});
const facilitator = (options: Partial<ExactFacilitatorOptions> = {}) =>
  createExactFacilitator({ network: NETWORK, feePayer: sponsor.secretKey, rpcUrl: chain.url, store, confirmTimeoutMs: 300, ...options });

beforeEach(async () => {
  chain = await startSvmChain({ genesisHash: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d" });
  [sponsor, buyer, seller, thief] = [1, 2, 3, 4].map((seed) => chain.createWallet(seed)) as [SvmWallet, SvmWallet, SvmWallet, SvmWallet];
  chain.airdrop(sponsor.address, 1_000_000_000n);
  chain.createMint({ address: USDC, decimals: 6 });
  for (const [wallet, amount] of [[sponsor, 5_000_000n], [buyer, 1_000_000n], [seller, 0n], [thief, 0n]] as const) await chain.createTokenAccount(wallet.address, USDC, amount);
  store = new MemoryPaymentStore();
});
afterEach(() => chain.close());

/** Refused by both calls, nothing is sent, and the fee payer loses nothing. */
async function refused(asked: FacilitatorRequest, reason: string, options: Partial<ExactFacilitatorOptions> = {}): Promise<void> {
  const before = [chain.balance(sponsor.address), await chain.tokenBalance(sponsor.address, USDC), await chain.tokenBalance(buyer.address, USDC)];
  const target = facilitator(options);
  expect(await target.verify(asked)).toMatchObject({ isValid: false, invalidReason: reason });
  expect(await target.settle(asked)).toMatchObject({ success: false, errorReason: reason, transaction: "" });
  expect(chain.calls.filter(({ method }) => method === "sendTransaction")).toEqual([]);
  expect([chain.balance(sponsor.address), await chain.tokenBalance(sponsor.address, USDC), await chain.tokenBalance(buyer.address, USDC)]).toEqual(before);
}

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

  it("allows guards anywhere and more memos, as the spec does", async () => {
    // Lighthouse isn't on this chain, so only what the facilitator says before the simulation counts.
    const answer = await facilitator().verify(request(await build([guard(2), limit(), guard(17), price(), await transfer(), memo("a"), memo("b"), guard(9)])));
    expect(answer.invalidReason).toBe("invalid_exact_svm_transaction_simulation_failed");
    expect(await facilitator().settle(request(await build([...(await usual()), memo("second")])))).toMatchObject({ success: true });
  });

  it("holds a memo that the seller asked for to its exact bytes", async () => {
    expect(await facilitator().settle(request(await build(await usual("order 7")), terms({}, { memo: "order 7" })))).toMatchObject({ success: true });
    await expectReason(await build(await usual("order 8")), terms({}, { memo: "order 7" }), "invalid_exact_svm_payload_memo_mismatch");
    await expectReason(await build([...(await usual("order 7")), memo("x")]), terms({}, { memo: "order 7" }), "invalid_exact_svm_payload_memo_count");
    await expectReason(await build((await usual()).slice(0, 3)), terms({}, { memo: "order 7" }), "invalid_exact_svm_payload_memo_count");
  });
});

async function expectReason(transaction: unknown, required: PaymentRequirements, reason: string): Promise<void> {
  expect(await facilitator().verify(request(transaction, required))).toMatchObject({ isValid: false, invalidReason: reason });
}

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
  });

  it("refuses to start with caps above the spec's, or on Mainnet without a store", () => {
    expect(() => facilitator({ maxComputeUnits: 400_001 })).toThrow("maxComputeUnits");
    expect(() => facilitator({ maxComputeUnitPrice: 5_000_001 })).toThrow("maxComputeUnitPrice");
    expect(() => facilitator({ store: undefined })).toThrow("payment store");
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
    await refused(request(await build([limit(), price(), pay]), terms({ asset: mint })), "invalid_payment_requirements", { assets: [mint] });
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

describe("settling twice", () => {
  const count = () => chain.calls.filter(({ method }) => method === "sendTransaction").length;

  it("lets one of many requests at once through, over instances that share a store", async () => {
    const asked = request(await build(await usual()));
    const results = await Promise.all(Array.from({ length: 12 }, () => facilitator().settle(asked)));
    expect(results.filter(({ success }) => success)).toHaveLength(1);
    expect(results.filter(({ errorReason }) => errorReason === "duplicate_settlement")).toHaveLength(11);
    expect(count()).toBe(1);
    expect(await facilitator().settle(asked)).toMatchObject({ errorReason: "duplicate_settlement" });
    expect(await facilitator().verify(asked)).toMatchObject({ invalidReason: "duplicate_settlement" });
    expect(await chain.tokenBalance(seller.address, USDC)).toBe(PRICE);
  });

  it("knows the same transfer with another fee payer signature or URL", async () => {
    const wire = Buffer.from(await build(await usual()), "base64");
    expect(await facilitator().settle(request(wire.toString("base64")))).toMatchObject({ success: true });
    wire[5] = 7;
    expect(await facilitator().settle(request(wire.toString("base64")))).toMatchObject({ errorReason: "duplicate_settlement" });
    expect(await facilitator().settle(request(wire.toString("base64"), terms(), "https://shop.example/b"))).toMatchObject({ errorReason: "duplicate_settlement" });
  });

  it("sends nothing if the store can't answer", async () => {
    const down = async () => { throw new Error("down"); };
    for (const broken of [{ claim: down, release: down }, { claim: down, release: down, claimHolder: down, readRecord: down, replaceRecord: down }] as PaymentStore[]) {
      expect(await facilitator({ store: broken }).settle(request(await build(await usual())))).toMatchObject({ success: false, errorReason: "payment_store_unavailable" });
    }
    expect(count()).toBe(0);
  });

  it("finds a payment whose answer got lost", async () => {
    chain.onCall("sendTransaction", async ({ run }) => { await run(); throw new DroppedAnswer(); });
    expect(await facilitator().settle(request(await build(await usual())))).toMatchObject({ success: true });
    expect(await chain.tokenBalance(seller.address, USDC)).toBe(PRICE);
  });

  it("says pending while it can't know, then gives the result once, for the same resource only", async () => {
    chain.onCall("getSignatureStatuses", () => ({ context: { slot: 1 }, value: [null] }));
    const asked = request(await build(await usual()));
    const first = await facilitator().settle(asked);
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", network: NETWORK });
    expect(first.transaction).not.toBe("");
    expect(await facilitator().settle(asked)).toMatchObject({ errorReason: "settlement_pending", transaction: first.transaction });
    chain.onCall("getSignatureStatuses", null);
    expect(await facilitator().settle(request((asked.paymentPayload.payload as { transaction: string }).transaction, terms(), "https://shop.example/b"))).toMatchObject({ errorReason: "duplicate_settlement" });
    expect(await facilitator().verify(asked)).toMatchObject({ isValid: true });
    const results = await Promise.all([1, 2, 3, 4].map(() => facilitator().settle(asked)));
    expect(results.filter(({ success }) => success)).toHaveLength(1);
    expect(results.find(({ success }) => success)!.transaction).toBe(first.transaction);
    expect(count()).toBe(1);
  });

  it("frees a payment only if the server says that it wasn't sent", async () => {
    const asked = request(await build(await usual()));
    chain.onCall("sendTransaction", () => { throw new ChainRpcError(-32002, "simulation failed"); });
    expect(await facilitator().settle(asked)).toMatchObject({ errorReason: "invalid_exact_svm_transaction_simulation_failed" });
    chain.onCall("sendTransaction", () => { throw new ChainRpcError(-32005, "busy"); });
    expect(await facilitator().settle(asked)).toMatchObject({ errorReason: "settlement_pending" });
    chain.onCall("sendTransaction", null);
    expect(await facilitator().settle(asked)).toMatchObject({ errorReason: "settlement_pending" });
    expect(count()).toBe(2);
  });
});

describe("the paywall", () => {
  const paid = (transaction: unknown, required = terms({}, { paymentFlow: "upfront" })) =>
    new Request("https://shop.example/a", { headers: { [HEADER_PAYMENT_SIGNATURE]: encodeHeaderJson({ x402Version: 2, accepted: required, payload: { transaction } }) } });
  const offer = (options: Partial<Parameters<typeof standardExact>[0]> = {}) => standardExact({ network: NETWORK, amount: PRICE, payTo: seller.address, facilitator: facilitator(), ...options });

  it("serves only what is paid at its own price, and says why not in PAYMENT-RESPONSE", async () => {
    let served = 0;
    const shop = createPaywall({ networks: [], exact: offer() });
    const handler = () => { served += 1; return new Response("ok"); };
    const cheap = terms({ amount: "1" }, { paymentFlow: "upfront" });
    const answer = await shop(paid(await build([limit(), price(), await transfer({ amount: 1n })]), cheap), handler);
    expect(answer.status).toBe(402);
    expect(JSON.parse(atob(answer.headers.get(HEADER_PAYMENT_RESPONSE)!))).toMatchObject({ success: false, errorReason: "invalid_payment_requirements" });
    expect(served).toBe(0);
    const good = paid(await build(await usual()));
    expect((await shop(good.clone(), handler)).status).toBe(200);
    expect((await shop(good, handler)).status).toBe(402);
    expect(served).toBe(1);
  });

  it("refuses a transfer that Bridge Mode could count again, whatever the facilitator says", async () => {
    const wire = await build(await usual(`pq402:${"ab".repeat(32)}`));
    await refused(request(wire), "invalid_exact_svm_payload_memo_mismatch");
    let asked = 0;
    const careless = { network: NETWORK, feePayer: sponsor.address, supported: () => ({ x402Version: 2, scheme: "exact", network: NETWORK, extra: { feePayer: sponsor.address } }), isReady: async () => true, verify: async () => ({ isValid: true }),
      settle: async () => { asked += 1; return { success: true, transaction: "x", network: NETWORK }; } };
    const answer = await createPaywall({ networks: [], exact: offer({ facilitator: careless }) })(paid(wire), () => new Response("ok"));
    expect(answer.status).toBe(402);
    expect(asked).toBe(0);
  });

  it("answers 502, not 402, while a payment may still land, and serves the same payment later", async () => {
    chain.onCall("getSignatureStatuses", () => ({ context: { slot: 1 }, value: [null] }));
    const shop = createPaywall({ networks: [], exact: offer() });
    const payment = paid(await build(await usual()));
    const pending = await shop(payment.clone(), () => new Response("ok"));
    expect(pending.status).toBe(502);
    expect(await pending.json()).toMatchObject({ error: "settlement_pending" });
    chain.onCall("getSignatureStatuses", null);
    expect((await shop(payment, () => new Response("ok"))).status).toBe(200);
  });

  it("makes no standard offer unless it is asked to, and none that can't settle", async () => {
    chain.onCall("getGenesisHash", () => "wrong");
    expect((await createPaywall({ networks: [], exact: offer() })(new Request("https://shop.example/a"), () => new Response("ok"))).status).toBe(503);
    expect(() => createPaywall({ networks: [] })).toThrow("needs exact");
    expect(() => createPaywall({ priceLamports: 1, exact: offer() })).toThrow("exact on Mainnet");
    // Off the curve, as a token account or an ML-DSA-44 address is.
    const offCurve = await ata(seller.address);
    expect(() => offer({ payTo: offCurve })).toThrow("ordinary Solana wallet");
  });
});
