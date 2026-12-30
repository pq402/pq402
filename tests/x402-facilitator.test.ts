import {
  AccountRole, address, appendTransactionMessageInstructions, blockhash, compileTransaction, createKeyPairSignerFromBytes, createTransactionMessage,
  getBase64EncodedWireTransaction, getTransactionDecoder, partiallySignTransaction, pipe, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import { base58Decode, base58Encode, base64ToBytes, createFacilitator, createPaywall, HEADER_PAYMENT_RESPONSE, HEADER_PAYMENT_SIGNATURE, MainnetRpc, MemoryPaymentStore, encodeHeaderJson, decodeHeaderJson, type FacilitatorRequest, type PaymentRequirements } from "@pq402xyz/sdk";
import { withPaywall } from "@pq402xyz/sdk/next";
import { createExactFacilitator, ExactFacilitator, EXACT_USDC, NETWORK_SOLANA_DEVNET, NETWORK_SOLANA_MAINNET, standardExact, type ExactFacilitatorOptions } from "@pq402xyz/sdk/x402";
import { createHash } from "node:crypto";
import { ed25519 } from "@noble/curves/ed25519.js";
import { findAssociatedTokenPda } from "@solana-program/token";
import { FailedTransactionMetadata } from "litesvm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SharedStore } from "./support/shared-store.js";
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
let store: SharedStore;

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
const hex = (value: string) => Uint8Array.from(Buffer.from(value.replaceAll(" ", ""), "hex"));
/** A Lighthouse guard of one account. */
const read = (account: string, data: string): Ix => ({ program: LIGHTHOUSE, accounts: [[account, READONLY]], data: hex(data) });
const ZERO8 = "0000000000000000";
/** Captured from Solflare on Mainnet, on 6 December 2026: what it checks of the wallet and of a token account. */
const SOLFLARE = {
  wallet: `0605 03 00 3ddf0f0000000000 04 03 00 00 01 ${ZERO8} 00`,
  account: `0a05 06 08 02 ${ZERO8} 04 03 00 00 06 ${ZERO8} 00 01 089c9af684b154b97efe787b6264b52cca77bf14b3034f68e2d5ae8524653e4e 00 07 00 00`,
};
/**
 * `wallet` and `owner` are captured from Phantom on Mainnet, on 7 December 2026. The others are made from what x402's issues 4437 and
 * 3318 say of its guards on a sponsored payment, and have the lengths given there: 17, 52, 16 and 27 bytes. Those bytes aren't public.
 */
const PHANTOM = {
  wallet: `0604 03 00 2cc9f00300000000 04 03 00 00 01 ${ZERO8} 00`,
  owner: "0604 01 02 ce70d6fb568e43ebfc964a90156c3be9563b0817067cab694ebc83efddb37e86 00",
  seller: `0a04 03 06 ${ZERO8} 00 03 00 00 08`,
  account: `0604 03 03 01 00 01 a500000000000000 00 08 ${"ab".repeat(32)} 00 a501`,
  feePayer: `0604 02 03 00 00 01 ${ZERO8} 00`,
  after: `0a04 04 02 ${ZERO8} 04 06 ${ZERO8} 00 03 00 00 08`,
};
const passesLayout = async (instructions: Ix[]) => expect((await facilitator().verify(request(await build(instructions)))).invalidReason).toBe("invalid_exact_svm_transaction_simulation_failed");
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
  createExactFacilitator({ network: NETWORK, feePayer: sponsor.secretKey, rpcUrl: chain.url, store, assets: { [USDC]: 1n }, feeBudget: { lamports: 1_000_000_000n }, confirmTimeoutMs: 300, ...options });

beforeEach(async () => {
  chain = await startSvmChain({ genesisHash: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d" });
  [sponsor, buyer, seller, thief] = [1, 2, 3, 4].map((seed) => chain.createWallet(seed)) as [SvmWallet, SvmWallet, SvmWallet, SvmWallet];
  chain.airdrop(sponsor.address, 1_000_000_000n);
  chain.createMint({ address: USDC, decimals: 6 });
  for (const [wallet, amount] of [[sponsor, 5_000_000n], [buyer, 1_000_000n], [seller, 0n], [thief, 0n]] as const) await chain.createTokenAccount(wallet.address, USDC, amount);
  store = new SharedStore();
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

describe("what the fees can cost in all", () => {
  it("refuses payments below the minimum, which an allowed seller doesn't prevent", async () => {
    const dust = terms({ amount: "1" });
    await refused(request(await build([limit(200_000n), price(50_000n), await transfer({ amount: 1n })]), dust), "amount_below_minimum", { payTo: [seller.address], assets: { [USDC]: 1_000n } });
  });

  it("stops at the budget, also for requests at once over several servers, and starts again in the next window", async () => {
    const options = { feeBudget: { lamports: 45_000n, perSeconds: 3_600 } };
    const asked = await Promise.all(Array.from({ length: 6 }, async (_, i) => request(await build([limit(200_000n), price(50_000n), await transfer(), memo(`n${i}`)]))));
    const before = chain.balance(sponsor.address);
    const results = await Promise.all(asked.map((one) => facilitator(options).settle(one)));
    // 20,000 lamports each.
    expect(results.filter(({ success }) => success)).toHaveLength(2);
    for (const { success, errorReason, transaction } of results) if (!success) expect([errorReason, transaction]).toEqual(["fee_budget_exhausted", ""]);
    expect(before - chain.balance(sponsor.address)).toBe(40_000n);
    const now = Date.now;
    Date.now = () => now() + 3_600_000;
    try {
      const refusedBefore = asked[results.findIndex(({ success }) => !success)]!;
      expect(await facilitator(options).settle(refusedBefore)).toMatchObject({ success: true });
    } finally {
      Date.now = now;
    }
  });

  it("holds a fee for a payment that failed on the chain, and names the transaction", async () => {
    chain.onCall("sendTransaction", async ({ params, run }) => {
      (params[1] as { skipPreflight: boolean }).skipPreflight = true;
      await chain.createTokenAccount(buyer.address, USDC, 0n);
      return run();
    });
    const asked = request(await build([limit(200_000n), price(50_000n), await transfer()]));
    const result = await facilitator({ feeBudget: { lamports: 20_000n } }).settle(asked);
    expect(result).toMatchObject({ success: false, errorReason: "invalid_exact_svm_transaction_failed", transaction: expect.stringMatching(/^.{80,}$/) });
    expect(await facilitator().settle(asked)).toEqual(result);
    expect(await spent()).toBe("20000");
  });

  it("releases the fee of a payment that never landed, once, in the window that held it", async () => {
    const budget = { feeBudget: { lamports: 1_000_000n, perSeconds: 3_600 } };
    chain.onCall("sendTransaction", () => "accepted");
    const lost = request(await build([limit(200_000n), price(50_000n), await transfer()]));
    const other = request(await build([limit(200_000n), price(50_000n), await transfer(), memo("other")]));
    await facilitator(budget).settle(lost);
    await facilitator(budget).settle(other);
    const [key] = await feeKeys();
    expect(await lamportsIn(key!)).toBe("40000");
    chain.expireBlockhash();
    chain.expireBlockhash();
    const now = Date.now;
    Date.now = () => now() + 3_600_000;
    try {
      const results = await Promise.all(Array.from({ length: 6 }, () => facilitator(budget).settle(lost)));
      expect(results.some(({ errorReason }) => errorReason === "invalid_exact_svm_transaction_failed")).toBe(true);
      await facilitator(budget).settle(lost);
    } finally {
      Date.now = now;
    }
    expect(await lamportsIn(key!)).toBe("20000");
    expect(await feeKeys()).toEqual([key]);
  });

  it("releases a reservation once if the payment never landed, on whatever server, and not if it failed on the chain", async () => {
    const reserved: unknown[] = [];
    const released: unknown[] = [];
    const server = () => facilitator({ reserve: async (payment) => reserved.push(payment) > 0, release: async (payment) => released.push(payment) });
    chain.onCall("sendTransaction", () => "accepted");
    const lost = request(await build(await usual("lost")));
    await server().settle(lost);
    chain.onCall("sendTransaction", async ({ params, run }) => {
      (params[1] as { skipPreflight: boolean }).skipPreflight = true;
      await chain.createTokenAccount(buyer.address, USDC, 0n);
      return run();
    });
    expect(await server().settle(request(await build(await usual("failed"))))).toMatchObject({ errorReason: "invalid_exact_svm_transaction_failed" });
    chain.onCall("sendTransaction", () => "accepted");
    chain.expireBlockhash();
    chain.expireBlockhash();
    expect(released).toEqual([]);
    await Promise.all(Array.from({ length: 6 }, () => server().settle(lost)));
    expect(await server().settle(lost)).toMatchObject({ errorReason: "invalid_exact_svm_transaction_failed" });
    expect(reserved).toHaveLength(2);
    expect(released).toEqual([reserved[0]]);
    expect(released[0]).toMatchObject({ payer: buyer.address, payTo: seller.address, fee: 10_001n, at: expect.any(Number) });
  });

  it("never gives out its signature before the payment is recorded, in any answer or log", async () => {
    const logs = (["log", "info", "warn", "error", "debug"] as const).map((name) => vi.spyOn(console, name).mockImplementation(() => undefined));
    const now = Date.now;
    /** Settles where no pending record can be written. The signature is what the RPC server would be asked about. */
    const check = async (name: string, options: Partial<ExactFacilitatorOptions>, prepare: () => unknown = () => undefined) => {
      store = new SharedStore();
      const asked = request(await build(await usual(name)));
      const { transaction: signature } = await facilitator({ store: new SharedStore(), fetch: async (input, init) => (String(init?.body).includes("sendTransaction") ? Response.json({ jsonrpc: "2.0", id: 1, result: "accepted" }) : fetch(input, init)) }).settle(asked);
      expect(signature).toMatch(/^.{80,}$/);
      await prepare();
      try {
        const target = facilitator(options);
        const answers = JSON.stringify([await target.verify(asked), await target.settle(asked)]);
        expect([name, answers.includes(signature), JSON.stringify(logs.map(({ mock }) => mock.calls)).includes(signature)]).toEqual([name, false, false]);
        expect(answers).toContain('"success":false');
        return answers;
      } finally {
        Date.now = now;
        for (const method of ["simulateTransaction", "getEpochInfo"]) chain.onCall(method, null);
      }
    };
    // Another request keeps the claim for as long as this one waits.
    expect(await check("claimed by another", {}, () => {
      let skipped = 0;
      Date.now = () => now() + skipped;
      const { readRecord } = store;
      store.readRecord = async (id) => {
        if (!id.startsWith("exact:")) return readRecord(id);
        skipped += 6_000;
        return JSON.stringify({ state: "claimed", at: Date.now(), by: "another" });
      };
    })).toContain("settlement_pending");
    const simulated = (err: string) => () => chain.onCall("simulateTransaction", () => ({ context: { slot: 1 }, value: { err } }));
    await check("simulation fails", {}, simulated("BlockhashNotFound"));
    await check("the server says it knows it", {}, simulated("AlreadyProcessed"));
    await check("no epoch", {}, () => chain.onCall("getEpochInfo", () => null));
    await check("not admitted", { admit: () => false });
    await check("not reserved", { reserve: async () => false });
    await check("reserve throws", { reserve: async () => { throw new Error("down"); } });
    await check("no budget", { feeBudget: { lamports: 1n } });
    await check("a setting", { maxComputeUnits: 1 });
    for (const fails of [true, false]) {
      await check(`not recorded, ${fails}`, {}, () => {
        const { replaceRecord } = store;
        store.replaceRecord = async (id, before, after, ttl) => {
          if (!after?.includes('"pending"')) return replaceRecord(id, before, after, ttl);
          if (fails) throw new Error("down");
          return false;
        };
      });
    }
    expect(chain.calls.filter(({ method }) => method === "sendTransaction")).toEqual([]);
  });

  it("gives release what reserve said it took", async () => {
    const released: unknown[] = [];
    const asked = request(await build(await usual()));
    chain.onCall("sendTransaction", () => "accepted");
    expect(await facilitator({ reserve: async () => "a b" }).settle(asked)).toMatchObject({ errorReason: "settlement_pending" });
    chain.expireBlockhash();
    chain.expireBlockhash();
    expect(await facilitator({ release: async ({ note }) => released.push(note) }).settle(asked)).toMatchObject({ errorReason: "invalid_exact_svm_transaction_failed" });
    expect(released).toEqual(["a b"]);
  });

  it("doesn't say that nothing was sent once another request has its claim", async () => {
    const asked = request(await build(await usual()));
    const now = Date.now;
    let results: unknown[] = [];
    // So slow that another request takes over, and lands it. This one's server doesn't know the blockhash.
    let isFirst = true;
    chain.onCall("simulateTransaction", async ({ run }) => {
      if (!isFirst) return run();
      isFirst = false;
      Date.now = () => now() + 21_000;
      results = [await facilitator().settle(asked)];
      return { context: { slot: 1 }, value: { err: "BlockhashNotFound" } };
    });
    const lagging: typeof fetch = async (input, init) =>
      String(init?.body).includes("getSignatureStatuses") ? Response.json({ jsonrpc: "2.0", id: 1, result: { context: { slot: 1 }, value: [null] } }) : fetch(input, init);
    try {
      expect(await facilitator({ fetch: lagging }).settle(asked)).toMatchObject({ errorReason: "payment_store_unavailable", errorMessage: expect.stringContaining("taken over"), transaction: "" });
    } finally {
      Date.now = now;
    }
    expect(results).toEqual([expect.objectContaining({ success: true })]);
  });

  it("takes everything back even if a release throws at once", async () => {
    const options: Partial<ExactFacilitatorOptions> = { reserve: async () => true, release: () => { throw new Error("unexpected"); } };
    const { replaceRecord } = store;
    // Another request takes the claim just before the pending record.
    store.replaceRecord = async (id, before, after, ttl) => (after?.includes('"pending"') ? false : replaceRecord(id, before, after, ttl));
    expect(await facilitator(options).settle(request(await build(await usual())))).toMatchObject({ errorReason: "payment_store_unavailable" });
    expect(await spent()).toBe("0");
    const open = store.keys().find((id) => id.startsWith("exact-open:"))!;
    expect(await store.readRecord(open)).toBe("[]");
  });

  describe("a store whose answers get lost, or that gets a command twice", () => {
    type Replace = SharedStore["replaceRecord"];
    /** Both carry the change out. `lost` loses the answer, and `twice` answers for a second try, which finds the record changed. */
    const faults: Array<[string, (real: Replace) => Replace]> = [
      ["lost", (real) => async (...change) => { await real(...change); throw new Error("timeout"); }],
      ["twice", (real) => async (...change) => { await real(...change); return real(...change); }],
    ];

    it.each(faults)("still settles, once, and counts the fee once: %s", async (_name, wrap) => {
      const released: unknown[] = [];
      store.replaceRecord = wrap(store.replaceRecord);
      const options: Partial<ExactFacilitatorOptions> = { reserve: async () => true, release: async (payment) => released.push(payment) };
      for (const note of ["one", "two"]) {
        const asked = request(await build(await usual(note)));
        const { success, transaction } = await facilitator(options).settle(asked);
        expect(success).toBe(true);
        expect(await facilitator(options).settle(asked)).toMatchObject({ errorReason: "duplicate_settlement", transaction });
      }
      // 10,001 lamports each.
      expect([await spent(), released]).toEqual(["20002", []]);
      // Nothing was sent, so all of it comes back, once.
      expect(await facilitator({ ...options, feeBudget: { lamports: 30_000n } }).settle(request(await build(await usual("three"))))).toMatchObject({ errorReason: "fee_budget_exhausted" });
      expect([await spent(), released.length]).toEqual(["20002", 1]);
    });

    it.each(faults)("tells one of many requests at once that it settled: %s", async (_name, wrap) => {
      store.replaceRecord = wrap(store.replaceRecord);
      const asked = request(await build(await usual()));
      const results = await Promise.all(Array.from({ length: 10 }, () => facilitator().settle(asked)));
      expect(results.filter(({ success }) => success)).toHaveLength(1);
      expect(await spent()).toBe("10001");
    });

    it("counts every fee when many servers come to the same sum", async () => {
      const real = store.replaceRecord;
      // All of them have read the same record before one of them writes.
      store.replaceRecord = async (...change) => { await new Promise((resolve) => setTimeout(resolve, 20)); return real(...change); };
      const asked = await Promise.all(Array.from({ length: 8 }, async (_, i) => request(await build(await usual(String(i))))));
      const results = await Promise.all(asked.map((one) => facilitator({ feeBudget: { lamports: 50_005n } }).settle(one)));
      expect(results.filter(({ success }) => success)).toHaveLength(5);
      expect(await spent()).toBe("50005");
    });
  });

  it("isn't ready while the store takes no records", async () => {
    expect(await facilitator().isReady()).toBe(true);
    const { replaceRecord } = store;
    store.replaceRecord = async () => { throw new Error("OOM command not allowed"); };
    expect(await facilitator().isReady()).toBe(false);
    store.replaceRecord = async (...change) => (await replaceRecord(...change), false);
    expect(await facilitator().isReady()).toBe(false);
  });

  it("calls no payment valid while the store takes no records", async () => {
    const asked = request(await build(await usual()));
    const { replaceRecord } = store;
    store.replaceRecord = async () => { throw new Error("OOM command not allowed"); };
    expect(await facilitator().verify(asked)).toMatchObject({ isValid: false, invalidReason: "payment_store_unavailable" });
    store.replaceRecord = replaceRecord;
    expect(await facilitator().verify(asked)).toMatchObject({ isValid: true });
  });

  it("asks little about many payments from an empty account", async () => {
    await chain.createTokenAccount(buyer.address, USDC, 0n);
    const asked = await Promise.all(Array.from({ length: 50 }, async (_, i) => request(await build(await usual(String(i))))));
    const target = facilitator();
    const before = chain.calls.length;
    const results = await Promise.all(asked.map((one) => target.settle(one)));
    expect(new Set(results.map(({ errorReason }) => errorReason))).toEqual(new Set(["invalid_exact_svm_transaction_simulation_failed"]));
    expect(chain.calls.length - before).toBeLessThan(50 * 5);
  });

  it("gives a fee back to the window that held it if another request won", async () => {
    const asked = request(await build([limit(200_000n), price(50_000n), await transfer()]));
    const { replaceRecord } = store;
    const now = Date.now;
    // The claim is lost just before the payment is recorded, in the next window.
    store.replaceRecord = async (id, from, to, ttl) => {
      if (!to?.includes('"pending"')) return replaceRecord(id, from, to, ttl);
      store.replaceRecord = replaceRecord;
      Date.now = () => now() + 86_400_000;
      return false;
    };
    try {
      expect(await facilitator().settle(asked)).toMatchObject({ errorReason: "payment_store_unavailable" });
    } finally {
      Date.now = now;
    }
    const keys = await feeKeys();
    expect(keys).toHaveLength(1);
    expect(await lamportsIn(keys[0]!)).toBe("0");
  });

  it("never sends a payment that it refused, on any server, and asks the chain once", async () => {
    await chain.createTokenAccount(buyer.address, USDC, 0n);
    const [settled, verified] = [request(await build(await usual())), request(await build(await usual("other")))];
    let admitted = 0;
    const servers = [facilitator({ admit: () => (admitted += 1) > 0 }), facilitator()];
    const reason = "invalid_exact_svm_transaction_simulation_failed";
    expect(await servers[0]!.settle(settled)).toMatchObject({ errorReason: reason });
    // A seller that hears this may ask for a new payment too.
    expect(await servers[0]!.verify(verified)).toMatchObject({ isValid: false, invalidReason: reason });
    await chain.createTokenAccount(buyer.address, USDC, 10n * PRICE);
    const calls = chain.calls.length;
    for (const asked of [settled, verified]) for (const one of servers) {
      expect(await one.settle(asked)).toMatchObject({ errorReason: reason, transaction: "" });
      expect(await one.verify(asked)).toMatchObject({ isValid: false, invalidReason: reason });
    }
    expect([admitted, chain.calls.length, await feeKeys()]).toEqual([2, calls, []]);
    expect(await servers[0]!.settle(request(await build(await usual("new"))))).toMatchObject({ success: true });
  });

  it("doesn't hold a payment to a refusal that is about the request", async () => {
    const other = thief.address;
    const changes: Array<[string, Partial<PaymentRequirements>]> = [
      ["amount", { amount: String(5n * PRICE) }], ["seller", { payTo: other }], ["asset", { asset: other }], ["memo", { extra: { feePayer: sponsor.address, memo: "another" } }],
      ["splits", { extra: { feePayer: sponsor.address, splits: [{}] } }], ["flow", { extra: { feePayer: sponsor.address, paymentFlow: "other" } }], ["fee payer", { extra: { feePayer: other } }],
    ];
    for (const [name, change] of changes) {
      const good = request(await build(await usual(name)));
      const altered = { ...good, paymentRequirements: { ...good.paymentRequirements, ...change } };
      expect([name, (await facilitator().verify(altered)).isValid]).toEqual([name, false]);
      // A paywall that has changed its price asks for a new payment after this, so `settle` keeps it. See below.
      if (!["amount", "seller", "asset"].includes(name)) expect([name, (await facilitator().settle(altered)).success]).toEqual([name, false]);
      // Nor if both sides are made up.
      const cheap = terms({ amount: "1" });
      for (const call of ["verify", "settle"] as const) await facilitator({ assets: { [USDC]: 2n } })[call]({ ...good, paymentPayload: { ...good.paymentPayload, accepted: cheap }, paymentRequirements: cheap });
      expect([name, (await facilitator().settle(good)).errorReason ?? "success"]).toEqual([name, "success"]);
    }
  });

  it("keeps a payment that it can't settle for a passing reason, and settles the same one later", async () => {
    const asked = request(await build(await usual()));
    let isBusy = true;
    const one = facilitator({ reserve: async () => !isBusy });
    expect(await one.settle(asked)).toMatchObject({ errorReason: "rate_limited" });
    chain.onCall("simulateTransaction", () => { throw new DroppedAnswer(); });
    expect(await one.settle(asked)).toMatchObject({ errorReason: "solana_unavailable" });
    expect((await one.verify(asked)).invalidReason).toBe("solana_unavailable");
    chain.onCall("simulateTransaction", null);
    isBusy = false;
    expect(await one.settle(asked)).toMatchObject({ success: true });
  });

  describe("verify while another request checks the payment", () => {
    /** What `run` gives if it starts while a settlement is in its simulation, which takes `ms`. */
    const during = async (asked: FacilitatorRequest, ms: number, run: () => Promise<unknown>) => {
      let begin!: () => void;
      const begun = new Promise<void>((resolve) => (begin = resolve));
      chain.onCall("simulateTransaction", async ({ run: simulate }) => { begin(); await new Promise((resolve) => setTimeout(resolve, ms)); return simulate(); });
      const settled = facilitator().settle(asked);
      await begun;
      const answer = run();
      await settled;
      return answer;
    };

    it("waits, and says what became of it", async () => {
      blindly();
      const good = request(await build(await usual()));
      expect(await during(good, 1_000, () => facilitator().verify(good))).toMatchObject({ isValid: true, extra: { settlement: "pending" } });
    });

    it("never calls a payment from an empty account valid, or one that doesn't pay the terms", async () => {
      await chain.createTokenAccount(buyer.address, USDC, 0n);
      const asked = request(await build(await usual()));
      const dear = { ...asked, paymentRequirements: terms({ amount: String(5n * PRICE) }) };
      const [same, other] = (await during(asked, 1_000, () => Promise.all([facilitator().verify(asked), facilitator().verify(dear)]))) as [unknown, unknown];
      expect(same).toMatchObject({ isValid: false, invalidReason: "invalid_exact_svm_transaction_simulation_failed" });
      expect(other).toMatchObject({ isValid: false, invalidReason: "duplicate_settlement" });
    });

    it("waits 10 seconds at most, and then doesn't call it valid either", async () => {
      const asked = request(await build(await usual()));
      const at = Date.now();
      let took = 0;
      expect(await during(asked, 13_000, async () => {
        const answer = await facilitator().verify(asked);
        took = Date.now() - at;
        return answer;
      })).toMatchObject({ isValid: false, invalidReason: "settlement_pending" });
      expect(took).toBeLessThan(12_500);
    }, 30_000);
  });

  it("isn't held up by a claim from a server whose clock is ahead", async () => {
    const asked = request(await build(await usual()));
    const now = Date.now;
    const dead: typeof fetch = (input, init) => (String(init?.body).includes("simulateTransaction") ? new Promise<Response>(() => undefined) : fetch(input, init));
    Date.now = () => now() + 600_000;
    try {
      void facilitator({ fetch: dead }).settle(asked);
      await vi.waitFor(async () => expect(store.keys().some((key) => key.startsWith("exact-open:"))).toBe(true));
    } finally {
      Date.now = now;
    }
    // The dead server's payment is also still open, but it is this one.
    expect(await facilitator().settle(asked)).toMatchObject({ success: true });
  });

  it("keeps a payment open if a request that lost its claim gives up", async () => {
    const asked = request(await build(await usual()));
    const { replaceRecord } = store;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let isWaiting = false;
    store.replaceRecord = async (id, from, to, ttl) => {
      if (!isWaiting && to?.includes('"pending"')) { isWaiting = true; await gate; }
      return replaceRecord(id, from, to, ttl);
    };
    chain.onCall("sendTransaction", () => "accepted");
    const slow = facilitator().settle(asked);
    await vi.waitFor(() => expect(isWaiting).toBe(true));
    const now = Date.now;
    Date.now = () => now() + 21_000;
    try {
      expect(await facilitator().settle(asked)).toMatchObject({ errorReason: "settlement_pending" });
      const key = store.keys().find((name) => name.startsWith("exact-open:"))!;
      const before = await store.readRecord(key);
      expect(JSON.parse(before!)).toHaveLength(1);
      release();
      await slow;
      expect(await store.readRecord(key)).toBe(before);
    } finally {
      Date.now = now;
    }
  });

  describe("payments from one account", () => {
    const openKey = () => store.keys().find((name) => name.startsWith("exact-open:"))!;
    const open = async () => (JSON.parse((await store.readRecord(openKey())) ?? "[]") as unknown[]).length;
    /** Settles a payment on a server that stops at the first call of `method`, before or after the chain got it. */
    async function stopAt(method: string, asked: FacilitatorRequest, isAfter = false) {
      let hasStopped = false;
      const dying: typeof fetch = async (input, init) => {
        if (hasStopped || String(init?.body).includes(method)) {
          if (!hasStopped && isAfter) await fetch(input, init);
          hasStopped = true;
          return new Promise<Response>(() => undefined);
        }
        return fetch(input, init);
      };
      void facilitator({ fetch: dying }).settle(asked);
      await vi.waitFor(() => expect(hasStopped).toBe(true), 5_000);
    }

    it("all settle at once if the balance covers them, also with a slow store", async () => {
      await chain.createTokenAccount(buyer.address, USDC, 40n * PRICE);
      const { readRecord, replaceRecord } = store;
      const slowly = () => new Promise((resolve) => setTimeout(resolve, Math.random() * 20));
      store.readRecord = async (id) => { await slowly(); return readRecord(id); };
      store.replaceRecord = async (...change) => { await slowly(); return replaceRecord(...change); };
      // Lands 1.2 seconds after it was sent, about as on Mainnet.
      const sent = new Set<string>();
      chain.onCall("sendTransaction", async ({ params, run }) => {
        const signature = base58Encode(base64ToBytes(params[0] as string).slice(1, 65));
        if (!sent.has(signature)) setTimeout(() => void run(), 1_200);
        sent.add(signature);
        return signature;
      });
      const asked = await Promise.all(Array.from({ length: 40 }, async (_, i) => request(await build(await usual(String(i))))));
      const servers = [facilitator({ confirmTimeoutMs: 10_000 }), facilitator({ confirmTimeoutMs: 10_000 })];
      const results = await Promise.all(asked.map((one, i) => servers[i % 2]!.settle(one)));
      expect(results.map((result) => result.errorReason ?? "success")).toEqual(Array<string>(40).fill("success"));
      expect(await chain.tokenBalance(seller.address, USDC)).toBe(40n * PRICE);
    });

    it.each([
      ["its balance", `09 04 02 ${ZERO8} 04`], ["its balance, among others", `0a 04 02 04 01 00 02 ${ZERO8} 04`], ["what a delegate may spend", `09 04 06 ${ZERO8} 04`],
      ["its delegate", "09 04 03 00 00"], ["its bytes", `05 04 08 ${"ab".repeat(32)} 01 a501`],
    ])("go alone while a guard of the wallet checks %s", async (_, data) => {
      const mine = await ata(buyer.address);
      const guarded = await build([...(await usual("guarded")), read(mine, data)]);
      const [before, after] = [request(await build(await usual("before"))), request(await build(await usual("after")))];
      const waits = { errorReason: "other_payments_open", transaction: "" };
      chain.onCall("sendTransaction", () => "accepted");
      // The simulation passes here, because the test chain has no Lighthouse.
      chain.onCall("simulateTransaction", () => ({ context: { slot: 1 }, value: { err: null, logs: [] } }));
      expect(await facilitator().settle(before)).toMatchObject({ errorReason: "settlement_pending" });
      expect(await facilitator().settle(request(guarded))).toMatchObject(waits);
      chain.onCall("sendTransaction", null);
      expect(await facilitator().settle(before)).toMatchObject({ success: true });
      chain.onCall("sendTransaction", () => "accepted");
      expect(await facilitator().settle(request(guarded))).toMatchObject({ errorReason: "settlement_pending" });
      expect(await facilitator().settle(after)).toMatchObject(waits);
    }, 40_000);

    it("go together while a guard checks what they don't change", async () => {
      chain.onCall("sendTransaction", () => "accepted");
      chain.onCall("simulateTransaction", () => ({ context: { slot: 1 }, value: { err: null, logs: [] } }));
      const guard = read(await ata(buyer.address), `0a 04 02 04 01 00 07 00 00`);
      for (const note of ["one", "two"]) expect(await facilitator().settle(request(await build([...(await usual(note)), guard])))).toMatchObject({ errorReason: "settlement_pending" });
    });

    it("aren't held up by one that landed before its server stopped", async () => {
      await chain.createTokenAccount(buyer.address, USDC, 2n * PRICE);
      const first = request(await build(await usual("first")));
      await stopAt("sendTransaction", first, true);
      expect(await chain.tokenBalance(seller.address, USDC)).toBe(PRICE);
      expect(await facilitator().settle(request(await build(await usual("second"))))).toMatchObject({ success: true });
      expect(await open()).toBe(0);
      expect(await afterItsPlace(() => facilitator().settle(first))).toMatchObject({ success: true });
    });

    it("aren't held up by one that was refused, if the store failed while it was taken off the list", async () => {
      await chain.createTokenAccount(buyer.address, USDC, PRICE);
      const { replaceRecord } = store;
      store.replaceRecord = async (id, from, to, ttl) => { if (id.startsWith("exact-open:") && to === "[]") throw new Error("offline"); return replaceRecord(id, from, to, ttl); };
      chain.onCall("simulateTransaction", () => ({ context: { slot: 1 }, value: { err: "BlockhashNotFound", logs: [] } }));
      expect(await facilitator().settle(request(await build(await usual("first"))))).toMatchObject({ errorReason: "invalid_exact_svm_transaction_simulation_failed" });
      expect(await open()).toBe(1);
      store.replaceRecord = replaceRecord;
      chain.onCall("simulateTransaction", null);
      expect(await facilitator().settle(request(await build(await usual("second"))))).toMatchObject({ success: true });
    });

    it("aren't held up by one that can't be sent any more, and that one still can't be sent twice", async () => {
      await chain.createTokenAccount(buyer.address, USDC, 2n * PRICE);
      const first = request(await build(await usual("first")));
      await stopAt("simulateTransaction", first);
      await chain.createTokenAccount(buyer.address, USDC, PRICE);
      const second = request(await build(await usual("second")));
      // Its server may only be slow, so the money stays set aside for it at first.
      expect(await facilitator().settle(second)).toMatchObject({ errorReason: "other_payments_open", transaction: "" });
      const now = Date.now;
      Date.now = () => now() + 21_000;
      try {
        expect(await facilitator().settle(second)).toMatchObject({ success: true });
      } finally {
        Date.now = now;
      }
      expect(await facilitator().settle(first)).toMatchObject({ errorReason: "invalid_exact_svm_transaction_simulation_failed" });
    });

  });

  it("lets a balance pay for one payment only, however many arrive together", async () => {
    await chain.createTokenAccount(buyer.address, USDC, PRICE);
    const asked = await Promise.all(Array.from({ length: 8 }, async (_, i) => request(await build(await usual(`n${i}`)))));
    const results = await Promise.all(asked.map((one) => facilitator().settle(one)));
    expect(results.filter(({ success }) => success)).toHaveLength(1);
    expect(chain.calls.filter(({ method }) => method === "sendTransaction")).toHaveLength(1);
  });

  it("settles payments from one account together if the balance covers them", async () => {
    let open = 0;
    let most = 0;
    chain.onCall("sendTransaction", async ({ run }) => {
      most = Math.max(most, (open += 1));
      await new Promise((resolve) => setTimeout(resolve, 300));
      open -= 1;
      return run();
    });
    const asked = await Promise.all(Array.from({ length: 4 }, async (_, i) => request(await build(await usual(`n${i}`)))));
    expect((await Promise.all(asked.map((one) => facilitator().settle(one)))).filter(({ success }) => success)).toHaveLength(4);
    expect(most).toBeGreaterThan(1);
  });

  it("calls admit only for good payments, and takes a reservation back only if nothing was sent", async () => {
    const seen: string[] = [];
    const options: Partial<ExactFacilitatorOptions> = {
      admit: () => seen.push("admit") > 0,
      reserve: async ({ payer, payTo }) => seen.push(`reserve ${payer === buyer.address && payTo === seller.address}`) > 0,
      release: async () => seen.push("undo"),
    };
    await facilitator(options).settle(request(await build(await usual()), terms({ amount: "1" })));
    expect(seen).toEqual([]);
    await facilitator(options).settle(request(await build([limit(), price(), await transfer({ amount: 2_000_000n })]), terms({ amount: "2000000" })));
    expect(seen).toEqual(["admit"]);
    expect(await facilitator(options).settle(request(await build(await usual())))).toMatchObject({ success: true });
    expect(seen).toEqual(["admit", "admit", "reserve true"]);
    expect(await facilitator({ ...options, feeBudget: { lamports: 1n } }).settle(request(await build(await usual("more"))))).toMatchObject({ errorReason: "fee_budget_exhausted" });
    expect(seen.slice(3)).toEqual(["admit", "reserve true", "undo"]);
    expect(await facilitator({ admit: () => false }).settle(request(await build(await usual("no"))))).toMatchObject({ errorReason: "rate_limited", transaction: "" });
    expect(await facilitator({ reserve: async () => false }).settle(request(await build(await usual("no"))))).toMatchObject({ errorReason: "rate_limited", transaction: "" });
  });

  it("refuses a buyer who pays themselves, because nothing would move", async () => {
    const mine = await ata(buyer.address);
    const own = terms({ payTo: buyer.address });
    await refused(request(await build([limit(), price(), await transfer({ to: mine })]), own), "invalid_payment_requirements");
    // Also from a second token account of the same wallet.
    await refused(request(await build([limit(), price(), await transfer({ from: chain.createWallet(20).address, to: mine })]), own), "invalid_payment_requirements");
    // Someone the seller lets spend from its account.
    const same = await ata(seller.address);
    await refused(request(await build([limit(), price(), await transfer({ from: same })])), "invalid_payment_requirements");
  });

  it("refuses the fee payer's own token account as the source, even if the buyer may spend from it", async () => {
    const own = await ata(sponsor.address);
    await refused(request(await build([limit(), price(), await transfer({ from: own })])), "invalid_exact_svm_payload_transaction_fee_payer_transferring_funds");
  });
});

describe("settling twice", () => {
  const count = () => chain.calls.filter(({ method }) => method === "sendTransaction").length;
  const blind = () => chain.onCall("getSignatureStatuses", () => ({ context: { slot: 1 }, value: [null] }));
  const see = () => chain.onCall("getSignatureStatuses", null);

  it("lets one of many requests at once through, over instances that share a store", async () => {
    const asked = request(await build(await usual()));
    const results = await Promise.all(Array.from({ length: 12 }, () => facilitator().settle(asked)));
    const [won] = results.filter(({ success }) => success);
    expect(results.filter(({ success }) => success)).toHaveLength(1);
    // The others learn which transaction it was.
    for (const result of results) if (!result.success) expect(result).toMatchObject({ errorReason: "duplicate_settlement", transaction: won!.transaction });
    expect(await facilitator().settle(asked)).toMatchObject({ errorReason: "duplicate_settlement", transaction: won!.transaction });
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

  it("sends nothing unless it is written down first", async () => {
    const asked = request(await build(await usual()));
    store.down = true;
    expect(await facilitator().settle(asked)).toMatchObject({ success: false, errorReason: "payment_store_unavailable" });
    store.down = false;
    const { replaceRecord } = store;
    store.replaceRecord = async (id, ...rest) => { if (id.startsWith("exact:")) throw new Error("down"); return replaceRecord(id, ...rest); };
    expect(await facilitator().settle(asked)).toMatchObject({ success: false, errorReason: "payment_store_unavailable" });
    expect(count()).toBe(0);
    store.replaceRecord = replaceRecord;
    chain.onCall("sendTransaction", async ({ run }) => {
      const id = await store.readRecord(`exact:${await messageHash(asked)}`);
      expect(JSON.parse(id!)).toMatchObject({ state: "pending" });
      return run();
    });
    expect(await facilitator().settle(asked)).toMatchObject({ success: true });
  });

  it("finds a payment whose answer got lost", async () => {
    chain.onCall("sendTransaction", async ({ run }) => { await run(); throw new DroppedAnswer(); });
    expect(await facilitator().settle(request(await build(await usual())))).toMatchObject({ success: true });
    expect(await chain.tokenBalance(seller.address, USDC)).toBe(PRICE);
  });

  it("isn't misled by an RPC server that sends twice and reports the second try", async () => {
    chain.onCall("sendTransaction", async ({ run }) => { await run(); return run(); });
    const asked = request(await build(await usual()));
    expect(await facilitator().settle(asked)).toMatchObject({ success: true });
    expect(await facilitator().settle(asked)).toMatchObject({ errorReason: "duplicate_settlement" });
  });

  it.each([["preflight failure", new ChainRpcError(-32002, "simulation failed")], ["another error", new ChainRpcError(-32005, "busy")]])("keeps a payment open after a %s, which doesn't prove that nobody has it", async (_name, error) => {
    const asked = request(await build(await usual()));
    chain.onCall("sendTransaction", async ({ run }) => { await run(); throw error; });
    blind();
    const first = await facilitator().settle(asked);
    expect(first).toMatchObject({ errorReason: "settlement_pending" });
    chain.onCall("sendTransaction", null);
    see();
    expect(await facilitator().settle(asked)).toMatchObject({ success: true, transaction: first.transaction });
  });

  it("goes on after a server died: before it sent, and after", async () => {
    for (const sends of [false, true]) {
      const asked = request(await build(await usual(`crash ${sends}`)));
      let reached!: () => void;
      const died = new Promise<void>((resolve) => (reached = resolve));
      chain.onCall("sendTransaction", async ({ run }) => { if (sends) await run(); reached(); return new Promise(() => undefined); });
      void facilitator().settle(asked);
      await died;
      chain.onCall("sendTransaction", null);
      const results = await afterItsPlace(() => Promise.all([1, 2, 3].map(() => facilitator().settle(asked))));
      expect(results.filter(({ success }) => success)).toHaveLength(1);
    }
    expect(await chain.tokenBalance(seller.address, USDC)).toBe(2n * PRICE);
  });

  it("says pending while it can't know, then gives the result once, whatever URL is asked for", async () => {
    blind();
    const asked = request(await build(await usual()));
    const first = await facilitator().settle(asked);
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", network: NETWORK });
    expect(first.transaction).not.toBe("");
    expect(await facilitator().verify(asked)).toMatchObject({ isValid: true, extra: { settlement: "pending" } });
    see();
    store.down = true;
    expect(await facilitator().settle(asked)).toMatchObject({ errorReason: "payment_store_unavailable" });
    store.down = false;
    const elsewhere = request((asked.paymentPayload.payload as { transaction: string }).transaction, terms(), "https://shop.example/a?utm=1");
    const results = await Promise.all([elsewhere, asked, elsewhere, asked].map((one) => facilitator().settle(one)));
    expect(results.filter(({ success }) => success)).toHaveLength(1);
    expect(results.find(({ success }) => success)!.transaction).toBe(first.transaction);
    expect(await chain.tokenBalance(seller.address, USDC)).toBe(PRICE);
  });

  it("gives up on a pending payment only when it can't land any more", async () => {
    // Taken by the server and never passed on.
    chain.onCall("sendTransaction", () => "accepted");
    const asked = request(await build(await usual()));
    expect(await facilitator().settle(asked)).toMatchObject({ errorReason: "settlement_pending" });
    chain.expireBlockhash();
    // Past the blockhash, but not past the margin for servers that lag.
    expect(await facilitator().settle(asked)).toMatchObject({ errorReason: "settlement_pending" });
    chain.expireBlockhash();
    chain.onCall("getSignatureStatuses", () => { throw new DroppedAnswer(); });
    expect(await facilitator().settle(asked)).toMatchObject({ errorReason: "settlement_pending" });
    see();
    for (let i = 0; i < 2; i += 1) expect(await facilitator().settle(asked)).toMatchObject({ errorReason: "invalid_exact_svm_transaction_failed", transaction: expect.stringMatching(/^.{80,}$/) });
    expect(await facilitator().verify(asked)).toMatchObject({ isValid: false });
    expect(await chain.tokenBalance(seller.address, USDC)).toBe(0n);
  });

  it("doesn't take a server's word that lags behind or has lost its history", async () => {
    blind();
    const asked = request(await build(await usual()));
    const { transaction } = await facilitator().settle(asked);
    chain.expireBlockhash();
    chain.expireBlockhash();
    // Its answer is from before the payment was too late.
    expect(await facilitator().settle(asked)).toMatchObject({ errorReason: "settlement_pending" });
    // Up to date, but it no longer has the blocks from back then.
    chain.onCall("getSignatureStatuses", () => ({ context: { slot: 10_000_000_000 }, value: [null] }));
    chain.onCall("getFirstAvailableBlock", () => 9_000_000_000);
    expect(await facilitator().settle(asked)).toMatchObject({ errorReason: "settlement_pending" });
    chain.onCall("getFirstAvailableBlock", null);
    // Wrong in a way that can't be noticed. It must not be for good.
    expect(await facilitator().settle(asked)).toMatchObject({ errorReason: "invalid_exact_svm_transaction_failed" });
    chain.onCall("getSignatureStatuses", () => { throw new DroppedAnswer(); });
    expect(await facilitator().settle(asked)).toMatchObject({ errorReason: "settlement_pending" });
    see();
    expect(await facilitator().verify(asked)).toMatchObject({ isValid: true });
    expect(await facilitator().settle(asked)).toMatchObject({ success: true, transaction });
    expect(await facilitator().settle(asked)).toMatchObject({ errorReason: "duplicate_settlement" });
  });

  it("knows a landed payment even if the store has lost its record", async () => {
    const asked = request(await build(await usual()));
    const { transaction } = await facilitator().settle(asked);
    store = new SharedStore();
    expect(await facilitator().settle(asked)).toMatchObject({ errorReason: "duplicate_settlement", transaction });
  });

  it("repeats a success only to the attempt that got it", async () => {
    const asked = request(await build(await usual()));
    const { transaction } = await facilitator().settle({ ...asked, attempt: "mine" });
    expect(await facilitator().settle({ ...asked, attempt: "mine" })).toMatchObject({ success: true, transaction });
    for (const attempt of ["other", "", undefined, 7 as never]) expect(await facilitator().settle({ ...asked, attempt })).toMatchObject({ errorReason: "duplicate_settlement" });
  });
});

const blindly = () => chain.onCall("getSignatureStatuses", () => ({ context: { slot: 1 }, value: [null] }));
/** Once a first asker whose server stopped has lost its place. */
async function afterItsPlace<T>(run: () => Promise<T>): Promise<T> {
  const now = Date.now;
  Date.now = () => now() + 62_000;
  try {
    return await run();
  } finally {
    Date.now = now;
  }
}
const feeKeys = async () => store.keys().filter((id) => id.startsWith("exact-fees:"));
/** What a window has spent. The record also has something random. */
const lamportsIn = async (key: string) => (await store.readRecord(key))!.split(" ")[0];
const spent = async () => lamportsIn((await feeKeys())[0]!);

/** SHA-256 of what is signed. */
async function messageHash(asked: FacilitatorRequest): Promise<string> {
  const wire = Buffer.from((asked.paymentPayload.payload as { transaction: string }).transaction, "base64");
  return Buffer.from(await crypto.subtle.digest("SHA-256", wire.subarray(1 + 64 * wire[0]!))).toString("hex");
}

describe("the paywall", () => {
  const paid = (transaction: unknown, required = terms({}, { paymentFlow: "upfront" })) =>
    new Request("https://shop.example/a", { headers: { [HEADER_PAYMENT_SIGNATURE]: encodeHeaderJson({ x402Version: 2, accepted: required, payload: { transaction } }) } });
  const offer = (options: Partial<Parameters<typeof standardExact>[0]> = {}) => standardExact({ network: NETWORK, amount: PRICE, payTo: seller.address, facilitator: facilitator(), pendingTimeoutMs: 1, ...options });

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
    // The buyer who lost the answer and asks again must not be asked for more money.
    const again = await shop(good, handler);
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ error: "duplicate_settlement", transaction: expect.any(String) });
    expect(again.headers.get("payment-required")).toBeNull();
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

  it("answers 402 only if nothing can have been sent", async () => {
    const wire = await build(await usual());
    const result = (errorReason: string, transaction = "", status = 200) => ({ status, body: { success: false, errorReason, transaction, network: NETWORK } });
    const cases: Array<[number, { status: number; body: unknown }]> = [
      [402, result("invalid_exact_svm_payload_amount_mismatch")],
      [402, result("invalid_exact_svm_payload_signature_invalid", "", 400)],
      // These depend on the chain or on settings, so another facilitator can say them once the payment has landed.
      ...["unsupported_transaction_version", "invalid_payment_requirements", "invalid_exact_svm_fee_payer_not_managed_by_facilitator", "pay_to_not_allowed", "invalid_exact_svm_recipient_ata_missing",
        ...["excessive_signers", "unknown_instruction", "no_transfer_instruction", "transaction_instructions_order", "transaction_instructions_compute_limit_instruction", "transaction_instructions_compute_price_instruction"].map((name) => `invalid_exact_svm_payload_${name}`),
        ...["simulation_failed", "sender_ata_not_found", "receiver_ata_not_found", "instructions_compute_price_instruction_too_high", "instructions_compute_limit_instruction_too_high"].map((name) => `invalid_exact_svm_payload_transaction_${name}`),
      ].map((reason) => [502, result(reason)] as [number, { status: number; body: unknown }]),
      [502, result("invalid_exact_svm_transaction_simulation_failed")],
      [502, result("transaction_failed")],
      [502, result("internal_error", "", 500)],
      [502, result("invalid_exact_svm_payload_amount_mismatch", "", 500)],
      [502, result("rate_limited", "", 429)],
      [502, result("invalid_exact_svm_payload_amount_mismatch", "", 429)],
      [502, result("invalid_exact_svm_payload_amount_mismatch", "5".repeat(87))],
      [502, result("settlement_pending", "5".repeat(87))],
      [502, result("payment_store_unavailable")],
      [409, result("duplicate_settlement")],
      [502, { status: 200, body: { success: true, transaction: "", network: NETWORK } }],
      [502, { status: 200, body: { success: true, transaction: "5".repeat(87), network: "eip155:1" } }],
      [502, { status: 200, body: "nonsense" }],
      [502, { status: 200, body: null }],
    ];
    // One that says it keeps records has looked for the payment first.
    const ours: typeof cases = [
      ...cases.slice(0, 2),
      [402, result("invalid_exact_svm_transaction_simulation_failed")],
      [402, result("pay_to_not_allowed")],
      ...["excessive_signers", "unknown_instruction", "no_transfer_instruction", "transaction_instructions_order", "transaction_instructions_compute_limit_instruction"].map((name) => [402, result(`invalid_exact_svm_payload_${name}`)] as (typeof cases)[number]),
      [402, result("invalid_exact_svm_transaction_failed", "5".repeat(87))],
      [502, result("invalid_exact_svm_payload_transaction_simulation_failed")],
      [502, result("invalid_exact_svm_transaction_simulation_failed", "5".repeat(87))],
      [502, result("solana_unavailable")],
    ];
    const plain = { ...facilitator().supported(), extra: { feePayer: sponsor.address } };
    for (const [kind, [expected, { status, body }]] of [...cases.map((one) => [plain, one] as const), ...ours.map((one) => [facilitator().supported(), one] as const)]) {
      const remote: typeof fetch = async (input) => (String(input).endsWith("supported") ? Response.json({ kinds: [kind] }) : Response.json(body, { status }));
      const shop = createPaywall({ networks: [], exact: offer({ facilitator: undefined, facilitatorUrl: "https://facilitator.example", fetch: remote }) });
      const answer = await shop(paid(wire), () => new Response("ok"));
      expect([JSON.stringify(body), answer.status]).toEqual([JSON.stringify(body), expected]);
      expect(answer.headers.has("payment-required")).toBe(expected === 402);
      if (expected !== 402) expect(((await answer.json()) as { message: string }).message).toContain("Don't make a new payment");
    }
  }, 60_000);

  it("never takes another facilitator's word for a refusal after an answer got lost", async () => {
    for (const reason of ["invalid_exact_svm_payload_transaction_sender_ata_not_found", "invalid_exact_svm_payload_amount_mismatch"]) {
      let calls = 0;
      const remote: typeof fetch = async (input, init) => {
        if (String(input).endsWith("supported")) return Response.json({ kinds: [{ x402Version: 2, scheme: "exact", network: NETWORK, extra: { feePayer: sponsor.address } }] });
        if ((calls += 1) > 1) return Response.json({ success: false, errorReason: reason, transaction: "", network: NETWORK }, { status: 400 });
        await facilitator().settle(JSON.parse(String(init!.body)));
        throw new TypeError("connection lost");
      };
      const shop = createPaywall({ networks: [], exact: offer({ facilitator: undefined, facilitatorUrl: "https://facilitator.example", fetch: remote }) });
      const answer = await shop(paid(await build(await usual(reason))), () => new Response("ok"));
      expect([calls, answer.status, answer.headers.has("payment-required")]).toEqual([2, 502, false]);
    }
    expect(await chain.tokenBalance(seller.address, USDC)).toBe(2n * PRICE);
  });

  it("never asks for a new payment while a copy that waits could still send the old one", async () => {
    const wire = await build(await usual());
    let first = true;
    // One RPC server behind the shared address doesn't know the new blockhash yet.
    chain.onCall("simulateTransaction", async ({ run }) => {
      if (!first) return run();
      first = false;
      await new Promise((resolve) => setTimeout(resolve, 500));
      return { context: { slot: 1 }, value: { err: "BlockhashNotFound", logs: [] } };
    });
    const ask = () => createPaywall({ networks: [], exact: offer() })(paid(wire), () => new Response("ok"));
    const one = ask();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const two = ask();
    expect([(await one).status, (await two).status, (await ask()).status]).toEqual([402, 402, 402]);
    expect(await chain.tokenBalance(seller.address, USDC)).toBe(0n);
  });

  it("never asks for a new payment while a server with older settings could still send the old one", async () => {
    const wire = await build(await usual());
    const ask = (options = {}, facilitatorOptions = {}) => createPaywall({ networks: [], exact: offer({ facilitator: facilitator(facilitatorOptions), ...options }) })(paid(wire), () => new Response("ok"));
    expect((await ask({ amount: PRICE + 1n })).status).toBe(402);
    expect((await ask()).status).toBe(402);
    expect(await chain.tokenBalance(seller.address, USDC)).toBe(0n);
  });

  it("answers 502 instead of 402 if the refusal can't be recorded", async () => {
    await chain.createTokenAccount(buyer.address, USDC, 0n);
    const { replaceRecord } = store;
    store.replaceRecord = async (id, from, to, ttl) => { if (to?.includes('"refused"')) throw new Error("offline"); return replaceRecord(id, from, to, ttl); };
    const wire = await build(await usual());
    expect((await createPaywall({ networks: [], exact: offer() })(paid(wire), () => new Response("ok"))).status).toBe(502);
  });

  it("serves the buyer although the store's answer to the last write gets lost", async () => {
    const { replaceRecord } = store;
    store.replaceRecord = async (id, from, to, ttl) => { const done = await replaceRecord(id, from, to, ttl); if (to?.includes('"delivered"')) throw new Error("timed out"); return done; };
    const wire = await build(await usual());
    const ask = () => createPaywall({ networks: [], exact: offer() })(paid(wire), () => new Response("ok"));
    expect([(await ask()).status, (await ask()).status]).toEqual([200, 409]);
  });

  describe("a copy from someone who sees the payment on the chain", () => {
    /** The payment lands at once and is confirmed a second later. Copies come as soon as it has landed. */
    async function race(mine: () => Promise<Response>, copy: () => Promise<Response>) {
      let land!: () => void;
      const landed = new Promise<void>((resolve) => (land = resolve));
      let at = 0;
      chain.onCall("sendTransaction", async ({ run }) => { const id = await run(); at ||= Date.now(); land(); return id; });
      chain.onCall("getSignatureStatuses", async ({ run }) => {
        const answer = (await run()) as { value: Array<{ confirmationStatus: string } | null> };
        if (answer.value[0] && Date.now() - at < 1_000) answer.value[0].confirmationStatus = "processed";
        return answer;
      });
      const buyers = mine();
      await landed;
      const copies: Array<Promise<Response>> = [];
      for (let i = 0; i < 12; i += 1) { copies.push(copy()); await new Promise((resolve) => setTimeout(resolve, 100)); }
      return [(await buyers).status, ...(await Promise.all(copies)).map(({ status }) => status)];
    }
    const patient = { confirmTimeoutMs: 5_000 };
    const shop = (options = {}) => createPaywall({ networks: [], exact: offer({ facilitator: facilitator(patient), ...options }) });
    const ok = () => new Response("ok");
    const ONLY_THE_BUYER = [200, ...Array<number>(12).fill(409)];

    it.each(["the same process", "another process of the seller"])("isn't served instead of the buyer, in %s", async (where) => {
      const wire = await build(await usual());
      const one = shop();
      const two = where === "the same process" ? one : shop();
      expect(await race(() => one(paid(wire), ok), () => two(paid(wire), ok))).toEqual(ONLY_THE_BUYER);
    });

    it("isn't settled instead of the buyer's if it goes straight to the facilitator", async () => {
      const wire = await build(await usual());
      const one = shop();
      let copies = 0;
      const copy = async () => {
        const result = await facilitator(patient).settle({ ...request(wire), ...((copies += 1) % 2 && { attempt: "a guess" }) });
        return new Response(null, { status: result.success ? 200 : 409 });
      };
      expect(await race(() => one(paid(wire), ok), copy)).toEqual(ONLY_THE_BUYER);
    });

    it("waits only a little once the first asker has given up", async () => {
      blindly();
      const wire = await build(await usual());
      expect((await shop({ facilitator: facilitator() })(paid(wire), ok)).status).toBe(502);
      chain.onCall("getSignatureStatuses", null);
      const at = Date.now();
      // The buyer comes back, to another process.
      expect((await shop()(paid(wire), ok)).status).toBe(200);
      expect(Date.now() - at).toBeLessThan(13_000);
    });

    it("waits no longer than the first asker could take, if its server stopped and had another clock", async () => {
      const wire = await build(await usual());
      const now = Date.now;
      let isGone = false;
      const dying: typeof fetch = async (input, init) => {
        if (isGone || String(init?.body).includes("sendTransaction")) { isGone = true; return new Promise<Response>(() => undefined); }
        return fetch(input, init);
      };
      // An hour ahead.
      let shift = 3_600_000;
      Date.now = () => now() + shift;
      try {
        void facilitator({ fetch: dying }).settle(request(wire));
        await vi.waitFor(() => expect(isGone).toBe(true), 5_000);
        shift = 0;
        let isAnswered = false;
        const waiting = shop({ facilitator: facilitator() })(paid(wire), ok).then((answer) => { isAnswered = true; return answer; });
        await new Promise((resolve) => setTimeout(resolve, 1_500));
        expect(isAnswered).toBe(false);
        shift = 11_000;
        expect((await waiting).status).toBe(200);
      } finally {
        Date.now = now;
      }
    });

    it("isn't served while the first asker needs longer than usual for each step", async () => {
      const wire = await build(await usual());
      chain.onCall("sendTransaction", async ({ run }) => { const id = await run(); await new Promise((resolve) => setTimeout(resolve, 12_000)); return id; });
      const mine = shop({ facilitator: facilitator() })(paid(wire), ok);
      await vi.waitFor(async () => expect(await chain.tokenBalance(seller.address, USDC)).toBe(PRICE), 5_000);
      const copy = shop({ facilitator: facilitator(), pendingTimeoutMs: 30_000 })(paid(wire), ok);
      expect([(await mine).status, (await copy).status]).toEqual([200, 409]);
    }, 40_000);

    it("isn't served if the confirmation takes longer than one question of the paywall, which asks again", async () => {
      const wire = await build(await usual());
      blindly();
      const mine = shop({ facilitator: facilitator({ confirmTimeoutMs: 300 }), pendingTimeoutMs: 60_000 })(paid(wire), ok);
      await vi.waitFor(async () => expect(await chain.tokenBalance(seller.address, USDC)).toBe(PRICE), 5_000);
      const copies = [0, 1].map(() => shop({ facilitator: facilitator({ confirmTimeoutMs: 300 }), pendingTimeoutMs: 60_000 })(paid(wire), ok));
      await new Promise((resolve) => setTimeout(resolve, 6_000));
      chain.onCall("getSignatureStatuses", null);
      expect([(await mine).status, ...(await Promise.all(copies)).map(({ status }) => status)]).toEqual([200, 409, 409]);
    }, 60_000);

    it("isn't settled between two questions of the paywall", async () => {
      const wire = await build(await usual());
      const ask = (attempt: string) => facilitator().settle({ ...request(wire), attempt });
      blindly();
      expect(await ask("one")).toMatchObject({ errorReason: "settlement_pending" });
      chain.onCall("getSignatureStatuses", null);
      const copy = ask("two");
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      expect([(await ask("one")).success, (await copy).errorReason]).toEqual([true, "duplicate_settlement"]);
    });

    it("doesn't ask again for each copy if the first request got no result", async () => {
      blindly();
      const wire = await build(await usual());
      const one = shop({ facilitator: facilitator({ confirmTimeoutMs: 300 }), pendingTimeoutMs: 4_000 });
      const settle = vi.spyOn(ExactFacilitator.prototype, "settle");
      const answers = await Promise.all(Array.from({ length: 10 }, () => one(paid(wire), ok)));
      const asked = settle.mock.calls.length;
      settle.mockRestore();
      expect(new Set(answers.map(({ status }) => status))).toEqual(new Set([502]));
      expect(asked).toBeLessThan(5);
    });

    it("isn't asked for beyond the time that a request may take, whatever one question takes", async () => {
      blindly();
      const wire = await build(await usual());
      const at = Date.now();
      expect((await shop({ facilitator: facilitator({ confirmTimeoutMs: 4_000 }), pendingTimeoutMs: 7_000 })(paid(wire), ok)).status).toBe(502);
      expect(Date.now() - at).toBeLessThan(7_000);
    });

    it("costs few store commands, although many calls with the same attempt come at once", async () => {
      const asked = { ...request(await build(await usual())), attempt: "one" };
      const { readRecord, replaceRecord } = store;
      let commands = 0;
      const slowly = async () => { commands += 1; await new Promise((resolve) => setTimeout(resolve, 5 + Math.random() * 10)); };
      store.readRecord = async (id) => { await slowly(); return readRecord(id); };
      store.replaceRecord = async (...change) => { await slowly(); return replaceRecord(...change); };
      blindly();
      const one = facilitator();
      expect(await one.settle(asked)).toMatchObject({ errorReason: "settlement_pending" });
      chain.onCall("getSignatureStatuses", null);
      commands = 0;
      const answers = await Promise.all(Array.from({ length: 20 }, () => one.settle(asked)));
      expect(answers.map(({ errorReason }) => errorReason ?? "success")).toEqual(Array<string>(20).fill("success"));
      expect(commands).toBeLessThan(20 * 12);
    }, 40_000);

    it.each([[30_000, 80_000], [15_000, 65_000]])("gives way to a buyer who comes back after a crash, well before the paywall stops asking, with a wait of %i ms", async (confirmTimeoutMs, most) => {
      const wire = await build(await usual());
      const [now, wait] = [Date.now, globalThis.setTimeout];
      const start = now();
      // Everybody's clock and pauses are ten times as fast.
      Date.now = () => start + (now() - start) * 10;
      globalThis.setTimeout = ((run: () => void, ms = 0, ...rest: []) => wait(run, ms / 10, ...rest)) as typeof setTimeout;
      try {
        let isGone = false;
        const dying: typeof fetch = async (input, init) => {
          if (isGone) return new Promise<Response>(() => undefined);
          const answer = await fetch(input, init);
          if (!String(init?.body).includes("sendTransaction")) return answer;
          isGone = true;
          return new Promise<Response>(() => undefined);
        };
        void facilitator({ fetch: dying, confirmTimeoutMs }).settle({ ...request(wire), attempt: "the one that crashed" });
        while (!isGone) await new Promise((resolve) => wait(resolve, 10));
        const at = Date.now();
        expect((await shop({ facilitator: facilitator({ confirmTimeoutMs }), pendingTimeoutMs: undefined })(paid(wire), ok)).status).toBe(200);
        // It asks for about 92 seconds in both cases.
        expect(Date.now() - at).toBeLessThan(most);
      } finally {
        Date.now = now;
        globalThis.setTimeout = wait;
      }
    }, 40_000);

    it("doesn't start over without end if others keep changing the record", async () => {
      blindly();
      const wire = await build(await usual());
      await facilitator().settle(request(wire));
      const { replaceRecord } = store;
      let changes = 0;
      store.replaceRecord = async (id, from, to, ttl) => {
        const entry = JSON.parse(from ?? "null") as { state?: string } | null;
        if (entry?.state !== "pending" || changes > 200) return replaceRecord(id, from, to, ttl);
        changes += 1;
        await replaceRecord(id, from, JSON.stringify({ ...entry, asker: `other ${changes}`, waits: 0 }), ttl);
        return false;
      };
      expect(await facilitator().settle({ ...request(wire), attempt: "one" })).toMatchObject({ errorReason: "settlement_pending" });
      expect(changes).toBeLessThan(15);
    });

    it("gets an answer in time, however often it loses the place to others", async () => {
      blindly();
      const wire = await build(await usual());
      const first = facilitator({ confirmTimeoutMs: 1_000 });
      void first.settle({ ...request(wire), attempt: "first" });
      await vi.waitFor(async () => expect(await chain.tokenBalance(seller.address, USDC)).toBe(PRICE), 5_000);
      // Each time the place is free, somebody else is faster.
      const { replaceRecord } = store;
      let losses = 0;
      const copy = facilitator({ confirmTimeoutMs: 1_000, store: Object.assign(new SharedStore(), { readRecord: (id: string) => store.readRecord(id), async replaceRecord(id: string, from: string | null, to: string | null, ttl: number) {
        const entry = JSON.parse(from ?? "null") as { waits?: number } | null;
        if (entry?.waits === undefined) return replaceRecord(id, from, to, ttl);
        losses += 1;
        await replaceRecord(id, from, JSON.stringify({ ...entry, waits: Date.now() + 3_000, asker: `other ${losses}` }), ttl);
        return false;
      } }) });
      const id = store.keys().find((key) => /^exact:/.test(key))!;
      const text = (await store.readRecord(id))!;
      await replaceRecord(id, text, JSON.stringify({ ...(JSON.parse(text) as object), waits: Date.now() + 3_000 }), 60);
      const at = Date.now();
      expect(await copy.settle({ ...request(wire), attempt: "copy" })).toMatchObject({ errorReason: "settlement_pending" });
      expect(losses).toBeGreaterThan(2);
      expect(Date.now() - at).toBeLessThan(18_500);
    }, 60_000);

    it("can take the place of a first asker whose server stopped, and then keeps it", async () => {
      const wire = await build(await usual());
      // Nothing comes back from the chain for the first one, ever.
      const deaf: typeof fetch = async (input, init) => (String(init?.body).includes("sendTransaction") ? new Promise<Response>(() => undefined) : fetch(input, init));
      const now = Date.now;
      let shift = 0;
      Date.now = () => now() + shift;
      try {
        void shop({ facilitator: facilitator({ fetch: deaf }) })(paid(wire), ok);
        await vi.waitFor(async () => expect(store.keys().some((id) => id.startsWith("exact:"))).toBe(true), 5_000);
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        // Before its time is over, another one is only told to ask again.
        shift = 10_000;
        const early = facilitator().settle({ ...request(wire), attempt: "two" });
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        shift = 30_000;
        expect(await early).toMatchObject({ errorReason: "settlement_pending" });
        shift = 62_000;
        blindly();
        expect(await facilitator().settle({ ...request(wire), attempt: "two" })).toMatchObject({ errorReason: "settlement_pending" });
        chain.onCall("getSignatureStatuses", null);
        const [three, two] = await Promise.all(["three", "two"].map((attempt) => facilitator().settle({ ...request(wire), attempt })));
        expect([two!.success, three!.errorReason]).toEqual([true, "duplicate_settlement"]);
      } finally {
        Date.now = now;
      }
    }, 40_000);

    it("can't keep others waiting, however many there are", async () => {
      blindly();
      const wire = await build(await usual());
      const one = shop({ facilitator: facilitator({ confirmTimeoutMs: 1_000 }) });
      const at = Date.now();
      const answers = await Promise.all(Array.from({ length: 21 }, () => one(paid(wire), ok)));
      expect(new Set(answers.map(({ status }) => status))).toEqual(new Set([502]));
      // All together after the first, not one after the other.
      expect(Date.now() - at).toBeLessThan(10_000);
    });
  });

  describe("after a settings change while a payment is pending", () => {
    const blind = () => chain.onCall("getSignatureStatuses", () => ({ context: { slot: 1 }, value: [null] }));
    async function change(later: Partial<Parameters<typeof standardExact>[0]>) {
      blind();
      const wire = await build(await usual());
      const shop = (options = {}) => createPaywall({ networks: [], exact: offer(options) })(paid(wire), () => new Response("ok"));
      expect((await shop()).status).toBe(502);
      chain.onCall("getSignatureStatuses", null);
      const answer = await shop(later);
      return { answer, shop };
    }

    it.each([
      ["the fee payer's key", () => { const next = chain.createWallet(9); chain.airdrop(next.address, 1_000_000_000n); return { feePayer: next.secretKey }; }],
      ["the smallest amount", () => ({ assets: { [USDC]: PRICE + 1n } })],
      ["the list of tokens", () => ({ assets: { [chain.createWallet(8).address]: 1n } })],
      ["the list of sellers", () => ({ payTo: [thief.address] })],
      ["the compute limit", () => ({ maxComputeUnits: 50_000 })],
    ])("still serves it after a new setting for %s", async (_name, options) => {
      const { answer } = await change({ facilitator: facilitator(options()) });
      expect(answer.status).toBe(200);
      expect(decodeHeaderJson(answer.headers.get(HEADER_PAYMENT_RESPONSE)!)).toMatchObject({ success: true, transaction: expect.stringMatching(/^.{80,}$/) });
      expect(await chain.tokenBalance(seller.address, USDC)).toBe(PRICE);
    });

    describe("and its record is lost", () => {
      const settings: Array<[string, () => Partial<ExactFacilitatorOptions>]> = [
        ["the smallest amount", () => ({ assets: { [USDC]: PRICE + 1n } })],
        ["the list of tokens", () => ({ assets: { [chain.createWallet(8).address]: 1n } })],
        ["the list of sellers", () => ({ payTo: [thief.address] })],
        ["the compute limit", () => ({ maxComputeUnits: 50_000 })],
      ];
      const lookups = () => chain.calls.filter(({ method }) => method === "getSignatureStatuses").length;

      it.each(settings)("a buyer who paid isn't asked to pay again after a new setting for %s", async (_name, options) => {
        const wire = await build(await usual());
        const { transaction } = await facilitator().settle(request(wire));
        store = new SharedStore();
        const target = facilitator(options());
        expect(await target.verify(request(wire))).toMatchObject({ isValid: false, invalidReason: "duplicate_settlement" });
        const answer = await createPaywall({ networks: [], exact: offer({ facilitator: target }) })(paid(wire), () => new Response("ok"));
        expect([answer.status, await answer.json()]).toEqual([409, expect.objectContaining({ error: "duplicate_settlement", transaction })]);
        // Nor if the seller has changed its price.
        const dearer = await createPaywall({ networks: [], exact: offer({ facilitator: facilitator(options()), amount: PRICE + 2n }) })(paid(wire), () => new Response("ok"));
        expect(dearer.status).toBe(409);
      });

      it("asks the chain once for a payment that never landed, within admit, and not at all for junk", async () => {
        const options = settings[0]![1]();
        let admitted = 0;
        const target = facilitator({ ...options, admit: () => (admitted += 1) > 0 });
        const wire = await build(await usual());
        const forged = Buffer.from(wire, "base64");
        forged[70]! ^= 1;
        for (const junk of [forged.toString("base64"), await build([limit(), price(), await transfer({ amount: 1n })])]) expect((await target.settle(request(junk))).success).toBe(false);
        expect([admitted, lookups()]).toEqual([0, 0]);
        for (let i = 0; i < 5; i += 1) expect(await target.settle(request(wire))).toMatchObject({ errorReason: "amount_below_minimum", transaction: "" });
        expect([admitted, lookups()]).toEqual([1, 1]);
        const another = await build(await usual("another"));
        expect(await facilitator({ ...options, admit: () => false }).settle(request(another))).toMatchObject({ errorReason: "rate_limited" });
        chain.onCall("getSignatureStatuses", () => { throw new DroppedAnswer(); });
        const answer = await createPaywall({ networks: [], exact: offer({ facilitator: facilitator(options) }) })(paid(another), () => new Response("ok"));
        expect([answer.status, await answer.json()]).toEqual([502, expect.objectContaining({ error: "solana_unavailable" })]);
      });
    });

    it("sends it with the old key's signature if it never went out", async () => {
      chain.onCall("sendTransaction", () => "accepted");
      const asked = request(await build(await usual()));
      const { transaction } = await facilitator().settle(asked);
      chain.onCall("sendTransaction", null);
      expect(await facilitator({ feePayer: chain.createWallet(9).secretKey }).settle(asked)).toMatchObject({ success: true, transaction });
    });

    it.each([["price", { amount: PRICE + 1n }], ["lower price", { amount: PRICE - 1n }], ["recipient", { payTo: "thief" }]])("neither serves it for another %s nor asks for more, and serves it for its own", async (_name, later) => {
      await chain.createTokenAccount(thief.address, USDC, 0n);
      const { answer, shop } = await change("payTo" in later ? { payTo: thief.address } : later);
      expect(answer.status).toBe(409);
      expect(await answer.json()).toMatchObject({ error: "duplicate_settlement", transaction: expect.stringMatching(/^.{80,}$/) });
      expect((await shop()).status).toBe(200);
      expect((await shop()).status).toBe(409);
    });

    it("waits for a request that is just sending it before a new setting counts", async () => {
      const wire = await build(await usual());
      let changed: Promise<Response> | undefined;
      chain.onCall("simulateTransaction", async ({ run }) => {
        changed ??= createPaywall({ networks: [], exact: offer({ facilitator: facilitator({ assets: { [USDC]: PRICE + 1n } }) }) })(paid(wire), () => new Response("ok"));
        await new Promise((resolve) => setTimeout(resolve, 300));
        return run();
      });
      expect((await createPaywall({ networks: [], exact: offer() })(paid(wire), () => new Response("ok"))).status).toBe(200);
      const answer = await changed!;
      expect([answer.status, answer.headers.has("payment-required")]).toEqual([409, false]);
    });

    it("asks for the new price if the old one was never paid", async () => {
      const wire = await build(await usual());
      const later = (options = {}) => createPaywall({ networks: [], exact: offer({ amount: PRICE + 1n, ...options }) })(paid(wire), () => new Response("ok"));
      const answer = await later();
      expect([answer.status, answer.headers.has("payment-required"), answer.headers.get("cache-control")]).toEqual([402, true, "no-store"]);
      // Another facilitator can't say whether it was.
      const remote: typeof fetch = async () => Response.json({ kinds: [{ x402Version: 2, scheme: "exact", network: NETWORK, extra: { feePayer: sponsor.address } }] });
      expect((await later({ facilitator: undefined, facilitatorUrl: "https://facilitator.example", fetch: remote })).status).toBe(502);
      expect(await chain.tokenBalance(seller.address, USDC)).toBe(0n);
    });
  });

  it("never asks for a new payment after a move to another facilitator that keeps records", async () => {
    chain.onCall("getSignatureStatuses", () => ({ context: { slot: 1 }, value: [null] }));
    const wire = await build(await usual());
    const at = (options: Parameters<typeof offer>[0]) => createPaywall({ networks: [], exact: offer(options) })(paid(wire), () => new Response("ok"));
    expect((await at({})).status).toBe(502);
    chain.onCall("getSignatureStatuses", null);
    const next = chain.createWallet(9);
    chain.airdrop(next.address, 1_000_000_000n);
    const other = (options: Partial<ExactFacilitatorOptions> = {}) => facilitator({ feePayer: next.secretKey, store: new SharedStore(), ...options });
    for (const target of [other(), other({ assets: { [USDC]: PRICE + 1n } }), other({ payTo: [thief.address] })]) {
      const remote: typeof fetch = async (input, init) => Response.json(String(input).endsWith("supported") ? { kinds: [target.supported()] } : await target.settle(JSON.parse(String(init!.body))));
      for (const options of [{ facilitator: target }, { facilitator: undefined, facilitatorUrl: "https://facilitator.example", fetch: remote }, { facilitator: target, amount: PRICE + 1n }]) {
        const answer = await at(options);
        expect([answer.status, answer.headers.has("payment-required")]).toEqual([502, false]);
      }
    }
    expect(await chain.tokenBalance(seller.address, USDC)).toBe(PRICE);
  });

  describe("when something throws that shouldn't, after a payment landed", () => {
    const broken = async (): Promise<never> => { throw new TypeError("unexpected"); };
    const garbage = (method: string) => (): Partial<ExactFacilitatorOptions> => { chain.onCall(method, () => null); return {}; };
    const cases: Array<[string, () => Partial<ExactFacilitatorOptions>]> = [
      ["admit rejects", () => ({ admit: broken })],
      ["admit throws", () => ({ admit: () => { throw new TypeError("unexpected"); } })],
      ["reserve", () => ({ reserve: broken })],
      ["the store's reads", () => { store.readRecord = broken; return {}; }],
      ["the store's writes", () => { store.replaceRecord = broken; return {}; }],
      ["a record that isn't JSON", () => { store.readRecord = async () => "{"; return {}; }],
      ["a record of nothing", () => { store.readRecord = async () => "null"; return {}; }],
      ...["getSignatureStatuses", "getEpochInfo", "getFirstAvailableBlock", "sendTransaction", "simulateTransaction", "getMultipleAccounts", "getAccountInfo", "getGenesisHash"].map((method) => [method, garbage(method)] as [string, () => Partial<ExactFacilitatorOptions>]),
    ];
    it.each(cases)("%s: the buyer isn't asked to pay again", async (name, breakIt) => {
      for (const hasRecord of [true, false]) {
        store = new SharedStore();
        const wire = await build(await usual(String(hasRecord)));
        chain.onCall("getSignatureStatuses", () => ({ context: { slot: 1 }, value: [null] }));
        const ask = (options: Partial<ExactFacilitatorOptions> = {}) => createPaywall({ networks: [], exact: offer({ facilitator: facilitator(options) }) })(paid(wire), () => new Response("ok"));
        expect((await ask()).status).toBe(502);
        chain.onCall("getSignatureStatuses", null);
        if (!hasRecord) store = new SharedStore();
        const answer = await ask(breakIt());
        expect(answer.status).not.toBe(402);
        if (name.startsWith("admit")) expect(await answer.clone().json()).toMatchObject({ error: "rate_limited" });
        expect(answer.headers.has("payment-required")).toBe(false);
        for (const method of ["getSignatureStatuses", "getEpochInfo", "getFirstAvailableBlock", "sendTransaction", "simulateTransaction", "getMultipleAccounts", "getAccountInfo", "getGenesisHash"]) chain.onCall(method, null);
      }
    });

    it("a facilitator that throws", async () => {
      const wire = await build(await usual());
      const real = facilitator();
      const exact = offer({ facilitator: { network: NETWORK, feePayer: real.feePayer, supported: () => real.supported(), isReady: async () => true, verify: broken, settle: broken } });
      const answer = await createPaywall({ networks: [], exact })(paid(wire), () => new Response("ok"));
      expect([answer.status, answer.headers.has("payment-required")]).toEqual([502, false]);
    });
  });

  it("answers a payment that waits for others with a 503 that asks for the same payment, and no new bill", async () => {
    await chain.createTokenAccount(buyer.address, USDC, PRICE);
    blindly();
    chain.onCall("sendTransaction", () => "accepted");
    expect(await facilitator().settle(request(await build(await usual("first"))))).toMatchObject({ errorReason: "settlement_pending" });
    const target = facilitator();
    const remote = (answers: { lost?: boolean; attempts?: boolean; feePayer?: string }): typeof fetch => async (input, init) => {
      const { extra, ...kind } = target.supported();
      if (String(input).endsWith("supported")) return Response.json({ kinds: [{ ...kind, extra: { ...extra, attempts: answers.attempts ?? true, feePayer: answers.feePayer ?? sponsor.address } }] });
      if (answers.lost) { answers.lost = false; throw new TypeError("fetch failed"); }
      return Response.json(await target.settle(JSON.parse(String(init!.body))), { status: 400 });
    };
    let asks = 0;
    const ask = async (options: Parameters<typeof offer>[0]) => {
      // Each with a payment of its own, so that they don't wait for one another.
      const answer = await createPaywall({ networks: [], exact: offer(options) })(paid(await build(await usual(`${(asks += 1)}`))), () => new Response("ok"));
      const { error, message } = (await answer.json()) as Record<string, string>;
      expect([error, answer.headers.has("payment-required")]).toEqual(["other_payments_open", false]);
      return [answer.status, message!.includes("Nothing was sent")];
    };
    const facilitatorUrl = "https://facilitator.example";
    const results = await Promise.all([
      ask({ facilitator: target }),
      ask({ facilitator: undefined, facilitatorUrl, fetch: remote({}) }),
      // It isn't certain after a lost answer, from a facilitator without records, or for the fee payer of another one.
      ask({ facilitator: undefined, facilitatorUrl, fetch: remote({ lost: true }) }),
      ask({ facilitator: undefined, facilitatorUrl, fetch: remote({ attempts: false }) }),
      ask({ facilitator: undefined, facilitatorUrl, fetch: remote({ feePayer: thief.address }) }),
    ]);
    expect(results).toEqual([[503, true], [503, true], [502, false], [502, false], [502, false]]);
    expect(chain.calls.filter(({ method }) => method === "sendTransaction")).toHaveLength(1);
  });

  describe("an RPC server that gives no usable answer", () => {
    const garbage: Array<[string, unknown]> = [
      ["getFirstAvailableBlock", null], ["getFirstAvailableBlock", "0"], ["getFirstAvailableBlock", -0.5],
      ["getEpochInfo", null], ["getEpochInfo", { absoluteSlot: null, blockHeight: 9e9 }],
      ["getSignatureStatuses", { context: { slot: null }, value: [null] }], ["getSignatureStatuses", { context: { slot: "9000000000" }, value: [null] }], ["getSignatureStatuses", { context: { slot: 9e9 }, value: [] }],
      ["getSignatureStatuses", { context: { slot: 9e9 }, value: null }], ["getSignatureStatuses", { context: { slot: 9e9 }, value: [{}] }],
      ["getSignatureStatuses", { context: { slot: 9e9 }, value: [{ confirmationStatus: "confirmed" }] }],
    ];
    it.each(garbage)("never makes a payment that landed a failed one: %s says %j", async (method, answer) => {
      const wire = await build(await usual());
      blindly();
      const ask = () => createPaywall({ networks: [], exact: offer() })(paid(wire), () => new Response("ok"));
      expect((await ask()).status).toBe(502);
      expect(await chain.tokenBalance(seller.address, USDC)).toBe(PRICE);
      // Late enough for everything else to say that it expired.
      chain.onCall("getEpochInfo", () => ({ absoluteSlot: 5_000, blockHeight: 5_000 }));
      chain.onCall("getFirstAvailableBlock", () => 0);
      chain.onCall("getSignatureStatuses", () => ({ context: { slot: 5_000 }, value: [null] }));
      chain.onCall(method, () => answer);
      const unclear = await ask();
      expect([unclear.status, unclear.headers.has("payment-required")]).toEqual([502, false]);
      for (const name of ["getEpochInfo", "getFirstAvailableBlock", "getSignatureStatuses"]) chain.onCall(name, null);
      expect((await ask()).status).toBe(200);
    });

    it("to getEpochInfo gets no offer, because nothing could settle", async () => {
      expect(await facilitator().isReady()).toBe(true);
      chain.onCall("getEpochInfo", () => null);
      expect(await facilitator().isReady()).toBe(false);
      expect(await offer().offer()).toBeNull();
    });

    it("doesn't turn away a buyer who has paid while there is no offer, and never answers with an empty bill", async () => {
      const wire = await build(await usual());
      blindly();
      const ask = (request?: Request) => createPaywall({ networks: [], exact: offer() })(request ?? paid(wire), () => new Response("ok"));
      expect((await ask()).status).toBe(502);
      chain.onCall("getSignatureStatuses", null);
      chain.onCall("getEpochInfo", () => null);
      expect((await ask(new Request("https://shop.example/a"))).status).toBe(503);
      expect((await ask()).status).toBe(200);
      const other = await ask(paid(wire, { ...terms(), network: "solana-edgenet-pq" }));
      expect([other.status, await other.json()]).toEqual([503, { error: "facilitator_unreachable" }]);
      const wrong = await build([limit(), price(), await transfer({ amount: 1n }), memo("wrong")]);
      const refusal = await ask(paid(wrong));
      expect([refusal.status, refusal.headers.has("payment-required")]).toEqual([503, false]);
      expect(await refusal.json()).toMatchObject({ error: "invalid_exact_svm_payload_amount_mismatch" });
    });
  });

  it("doesn't let a facilitator or an RPC server that hangs hold up PQ402's own offers", async () => {
    const ended = new AbortController();
    const hang: typeof fetch = (_, init) => new Promise((_, reject) => { for (const signal of [init!.signal!, ended.signal]) signal.addEventListener("abort", () => reject(new Error("aborted"))); });
    const hanging = () => [
      offer({ facilitator: undefined, facilitatorUrl: "https://facilitator.example", fetch: hang }),
      offer({ facilitator: facilitator({ fetch: hang }) }),
    ];
    const own = { payTo: seller.address, priceLamports: 1_000_000, networks: ["solana-mainnet-bridge" as const] };
    const bridge = createFacilitator({ payTo: seller.address, store: new MemoryPaymentStore(), mainnetRpc: new MainnetRpc({ url: chain.url, fetch: chain.fetch }) });
    const timed = async (work: () => Promise<Response>) => { const at = performance.now(); const { status, headers } = await work(); return { status, ms: performance.now() - at, networks: decodeHeaderJson<{ accepts?: PaymentRequirements[] }>(headers.get("payment-required")!).accepts?.map(({ network }) => network) }; };
    const ask = () => new Request("https://shop.example/a");
    for (const exact of hanging()) {
      const shop = createPaywall({ ...own, facilitator: bridge, exact });
      const first = await timed(() => shop(ask(), () => new Response("ok")));
      expect(first).toMatchObject({ status: 402, networks: ["solana-mainnet-bridge"] });
      expect(first.ms).toBeLessThan(3_500);
      // Later ones don't wait again while the same question is open.
      const second = await timed(() => shop(ask(), () => new Response("ok")));
      expect(second).toMatchObject({ status: 402, networks: ["solana-mainnet-bridge"] });
      expect(second.ms).toBeLessThan(500);
    }
    for (const exact of hanging()) {
      const paying = paid("AA==", { ...terms(), network: "solana-mainnet-bridge" });
      const answer = await timed(() => createPaywall({ ...own, facilitator: bridge, exact })(paying, () => new Response("ok")));
      expect(answer.status).toBe(402);
      expect(answer.ms).toBeLessThan(500);
    }
    ended.abort();
    // A route with nothing else to offer waits longer.
    const target = facilitator();
    const slow: typeof fetch = async () => (await new Promise((resolve) => setTimeout(resolve, 2_500)), Response.json({ kinds: [target.supported()] }));
    const only = createPaywall({ networks: [], exact: offer({ facilitator: undefined, facilitatorUrl: "https://facilitator.example", fetch: slow }) });
    expect(await timed(() => only(ask(), () => new Response("ok")))).toMatchObject({ status: 402, networks: [NETWORK] });
  }, 60_000);

  it("remembers that the facilitator knows attempts when /supported fails", async () => {
    let down = false;
    let lose = false;
    const target = facilitator();
    const remote: typeof fetch = async (input, init) => {
      if (String(input).endsWith("supported")) {
        if (down) throw new TypeError("down");
        return Response.json({ kinds: [target.supported()] });
      }
      const settled = await target.settle(JSON.parse(String(init!.body)));
      if (lose) { lose = false; throw new TypeError("connection lost"); }
      return Response.json(settled, { status: settled.success ? 200 : 400 });
    };
    const exact = offer({ facilitator: undefined, facilitatorUrl: "https://facilitator.example", fetch: remote });
    expect(await exact.offer()).not.toBeNull();
    down = lose = true;
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now + 120_000);
    try {
      expect(await exact.offer()).toBeNull();
      const { headers } = paid(await build(await usual()));
      const required = { x402Version: 2 as const, resource: { url: "https://shop.example/a" }, accepts: [] };
      expect((await exact.respond(decodeHeaderJson(headers.get(HEADER_PAYMENT_SIGNATURE)!), required, () => new Response("ok"))).status).toBe(200);
    } finally {
      clock.mockRestore();
    }
  });

  it("serves a payment whose settlement answer got lost between the facilitator and the seller, once", async () => {
    let lose = 1;
    const target = facilitator();
    const remote = (retries: number): typeof fetch => {
      lose = retries;
      return async (input, init) => {
        if (String(input).endsWith("supported")) return Response.json({ kinds: [target.supported()] });
        const settled = await target.settle(JSON.parse(String(init!.body)));
        if (lose-- > 0) throw new TypeError("connection lost");
        return Response.json(settled, { status: settled.success ? 200 : 400 });
      };
    };
    const shop = (retries: number) => createPaywall({ networks: [], exact: offer({ facilitator: undefined, facilitatorUrl: "https://facilitator.example", fetch: remote(retries) }) });
    expect((await shop(1)(paid(await build(await usual("one"))), () => new Response("ok"))).status).toBe(200);
    // Lost for good at first. The buyer sends it again, several times at once, and one is served.
    const wire = await build(await usual("two"));
    const patient = shop(3);
    expect((await patient(paid(wire), () => new Response("ok"))).status).toBe(502);
    const answers = await Promise.all([1, 2, 3, 4].map(() => patient(paid(wire), () => new Response("ok"))));
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409, 409, 409]);
  }, 20_000);

  it("names the transaction, and no receipt, if a Next.js handler fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const route = withPaywall({ networks: [], exact: offer() }, () => { throw new Error("internal detail"); });
    const answer = await route(paid(await build(await usual())), { params: Promise.resolve({}) });
    log.mockRestore();
    const { transaction } = decodeHeaderJson<{ transaction: string }>(answer.headers.get(HEADER_PAYMENT_RESPONSE)!);
    const body = (await answer.json()) as { message: string };
    expect([answer.status, body]).toEqual([500, { error: "handler_failed", message: expect.stringContaining("Look up the transaction"), transaction }]);
    expect(body.message).not.toContain("receipt");
  });

  it("keeps the place while its facilitator fails for longer than a moment", async () => {
    const target = facilitator();
    const remote = (failures: number): typeof fetch => async (input, init) => {
      if (String(input).endsWith("supported")) return Response.json({ kinds: [target.supported()] });
      const settled = await target.settle(JSON.parse(String(init!.body)));
      return (failures -= 1) >= 0 ? new Response("", { status: 503 }) : Response.json(settled);
    };
    const ask = async (note: string, failures: number, pendingTimeoutMs: number) =>
      createPaywall({ networks: [], exact: offer({ facilitator: undefined, facilitatorUrl: "https://facilitator.example", fetch: remote(failures), pendingTimeoutMs }) })(paid(await build(await usual(note))), () => new Response("ok"));
    expect((await ask("back in time", 5, 20_000)).status).toBe(200);
    const at = Date.now();
    expect((await ask("never back", Infinity, 4_000)).status).toBe(502);
    expect(Date.now() - at).toBeLessThan(4_500);
  }, 40_000);

  describe("a buyer who hangs up and asks again", () => {
    /** The answers, and how often the handler ran. The first request is aborted once `isTime` says so. */
    async function hangUp(isTime: (isServed: Promise<void>) => Promise<unknown>, note = "nonce") {
      let served = 0;
      let serve!: () => void;
      const isServed = new Promise<void>((resolve) => (serve = resolve));
      const shop = createPaywall({ networks: [], exact: offer({ pendingTimeoutMs: 20_000 }) });
      const handler = async () => { served += 1; serve(); await new Promise((resolve) => setTimeout(resolve, 20)); return new Response("ok"); };
      const wire = await build(await usual(note));
      const connection = new AbortController();
      const first = shop(new Request(paid(wire), { signal: connection.signal }), handler);
      await isTime(isServed);
      connection.abort();
      const second = shop(paid(wire), handler);
      return { statuses: [(await first).status, (await second).status, (await shop(paid(wire), handler)).status], served: () => served };
    }

    it("is served once, although the first request was settling", async () => {
      const { statuses, served } = await hangUp(() => new Promise<void>((resolve) => chain.onCall("simulateTransaction", ({ run }) => (resolve(), run()))));
      expect([statuses, served()]).toEqual([[502, 200, 409], 1]);
    });

    it("isn't served again once the handler has begun, because the content may have arrived", async () => {
      const { statuses, served } = await hangUp((isServed) => isServed);
      expect([statuses, served()]).toEqual([[200, 409, 409], 1]);
    });

    it("is never served twice, whenever that happens", async () => {
      await chain.createTokenAccount(buyer.address, USDC, 100n * PRICE);
      for (let ms = 0; ms <= 120; ms += 4) {
        const { statuses, served } = await hangUp(() => new Promise((resolve) => setTimeout(resolve, ms)), String(ms));
        expect([ms, served(), statuses.filter((status) => status === 200).length, statuses[2]]).toEqual([ms, 1, 1, 409]);
      }
    }, 60_000);
  });

  it("doesn't send the attempt to a facilitator that doesn't know it", async () => {
    const bodies: string[] = [];
    const remote: typeof fetch = async (input, init) => {
      if (String(input).endsWith("supported")) return Response.json({ kinds: [{ x402Version: 2, scheme: "exact", network: NETWORK, extra: { feePayer: sponsor.address } }] });
      bodies.push(String(init!.body));
      return Response.json(await facilitator().settle(JSON.parse(String(init!.body))));
    };
    const shop = createPaywall({ networks: [], exact: offer({ facilitator: undefined, facilitatorUrl: "https://facilitator.example", fetch: remote }) });
    expect((await shop(paid(await build(await usual())), () => new Response("ok"))).status).toBe(200);
    expect(bodies).toHaveLength(1);
    expect(JSON.parse(bodies[0]!)).not.toHaveProperty("attempt");
  });

  it("says that the payment settled if the handler fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const answer = await createPaywall({ networks: [], exact: offer() })(paid(await build(await usual())), () => { throw new Error("internal detail"); });
    expect(answer.status).toBe(500);
    expect(decodeHeaderJson(answer.headers.get(HEADER_PAYMENT_RESPONSE)!)).toMatchObject({ success: true });
    expect(await answer.text()).not.toContain("internal detail");
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
  });

  it("makes no standard offer unless it is asked to, and none that can't settle", async () => {
    chain.onCall("getGenesisHash", () => "wrong");
    expect((await createPaywall({ networks: [], exact: offer() })(new Request("https://shop.example/a"), () => new Response("ok"))).status).toBe(503);
    expect(() => createPaywall({ networks: [] })).toThrow("needs exact");
    expect(() => createPaywall({ priceLamports: 1, exact: offer() })).toThrow("exact on Mainnet");
    // Off the curve, as a token account or an ML-DSA-44 address is.
    const offCurve = await ata(seller.address);
    expect(() => offer({ payTo: offCurve })).toThrow("ordinary Solana wallet");
    expect(() => offer({ payTo: SYSTEM })).toThrow("ordinary Solana wallet");
    for (const [feePayer, isGood] of [[sponsor.address, true], [SYSTEM, false], [offCurve, false]] as const) {
      const remote: typeof fetch = async () => Response.json({ kinds: [{ x402Version: 2, scheme: "exact", network: NETWORK, extra: { feePayer } }] });
      expect((await offer({ facilitator: undefined, facilitatorUrl: "https://facilitator.example", fetch: remote }).offer()) !== null).toBe(isGood);
    }
  });
});
