import {
  AccountRole, address, appendTransactionMessageInstructions, blockhash, compileTransaction, createKeyPairSignerFromBytes, createTransactionMessage,
  getBase64EncodedWireTransaction, partiallySignTransaction, pipe, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import { HEADER_PAYMENT_SIGNATURE, encodeHeaderJson, type FacilitatorRequest, type PaymentRequirements } from "@pq402xyz/sdk";
import { createExactFacilitator, EXACT_USDC, NETWORK_SOLANA_MAINNET, standardExact, type ExactFacilitatorOptions } from "@pq402xyz/sdk/x402";
import { findAssociatedTokenPda } from "@solana-program/token";
import { afterEach, beforeEach, expect } from "vitest";
import { SharedStore } from "./shared-store.js";
import { startSvmChain, type SvmChain, type SvmWallet } from "./svm-chain.js";
import { withQuickClock } from "./quick-clock.js";

/** What the tests of the facilitator and of the paywall for standard x402 payments share. @solana/kit builds the transactions, so this shares no code with it. */
export const NETWORK = NETWORK_SOLANA_MAINNET;
export const USDC = EXACT_USDC[NETWORK];
export const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const COMPUTE = "ComputeBudget111111111111111111111111111111";
export const MEMO = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
export const LIGHTHOUSE = "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95";
export const SYSTEM = "11111111111111111111111111111111";
export const PRICE = 10_000n;
export const { READONLY, WRITABLE, READONLY_SIGNER, WRITABLE_SIGNER } = AccountRole;

export interface Ix { program: string; accounts?: Array<[string, AccountRole]>; data: Uint8Array }

export let chain: SvmChain;
export let sponsor: SvmWallet;
export let buyer: SvmWallet;
export let seller: SvmWallet;
export let thief: SvmWallet;
export let store: SharedStore;
/** A store without records, as after a loss. An importer can't assign `store` itself. */
export const newStore = () => (store = new SharedStore());

export const le = (value: bigint, length: number) => Uint8Array.from({ length }, (_, i) => Number((value >> BigInt(8 * i)) & 255n));
export const text = (value: string) => new TextEncoder().encode(value);
export const ata = async (owner: string, mint = USDC, program = TOKEN) => (await findAssociatedTokenPda({ owner: address(owner), mint: address(mint), tokenProgram: address(program) }))[0] as string;
export const limit = (units = 60_000n): Ix => ({ program: COMPUTE, data: Uint8Array.of(2, ...le(units, 4)) });
export const price = (value = 1n): Ix => ({ program: COMPUTE, data: Uint8Array.of(3, ...le(value, 8)) });
export const memo = (value: string): Ix => ({ program: MEMO, data: text(value) });
export const guard = (first: number, accounts: Ix["accounts"] = []): Ix => ({ program: LIGHTHOUSE, accounts, data: Uint8Array.of(first, 0) });
export async function transfer(change: { from?: string; to?: string; owner?: string; amount?: bigint; mint?: string; program?: string; more?: Ix["accounts"] } = {}): Promise<Ix> {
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
export const hex = (value: string) => Uint8Array.from(Buffer.from(value.replaceAll(" ", ""), "hex"));
/** A Lighthouse guard of one account. */
export const read = (account: string, data: string): Ix => ({ program: LIGHTHOUSE, accounts: [[account, READONLY]], data: hex(data) });
export const ZERO8 = "0000000000000000";
/** Captured from Solflare on Mainnet, on 6 December 2026: what it checks of the wallet and of a token account. */
export const SOLFLARE = {
  wallet: `0605 03 00 3ddf0f0000000000 04 03 00 00 01 ${ZERO8} 00`,
  account: `0a05 06 08 02 ${ZERO8} 04 03 00 00 06 ${ZERO8} 00 01 089c9af684b154b97efe787b6264b52cca77bf14b3034f68e2d5ae8524653e4e 00 07 00 00`,
};
/**
 * `wallet` and `owner` are captured from Phantom on Mainnet, on 7 December 2026. The others are made from what x402's issues 4437 and
 * 3318 say of its guards on a sponsored payment, and have the lengths given there: 17, 52, 16 and 27 bytes. Those bytes aren't public.
 */
export const PHANTOM = {
  wallet: `0604 03 00 2cc9f00300000000 04 03 00 00 01 ${ZERO8} 00`,
  owner: "0604 01 02 ce70d6fb568e43ebfc964a90156c3be9563b0817067cab694ebc83efddb37e86 00",
  seller: `0a04 03 06 ${ZERO8} 00 03 00 00 08`,
  account: `0604 03 03 01 00 01 a500000000000000 00 08 ${"ab".repeat(32)} 00 a501`,
  feePayer: `0604 02 03 00 00 01 ${ZERO8} 00`,
  after: `0a04 04 02 ${ZERO8} 04 06 ${ZERO8} 00 03 00 00 08`,
};
export const passesLayout = async (instructions: Ix[]) => expect((await facilitator().verify(request(await build(instructions)))).invalidReason).toBe("invalid_exact_svm_transaction_simulation_failed");
export const usual = async (note = "nonce"): Promise<Ix[]> => [limit(), price(), await transfer(), memo(note)];

export async function build(instructions: Ix[], change: { feePayer?: string; signers?: SvmWallet[]; version?: 0 | "legacy" } = {}): Promise<string> {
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

export const terms = (change: Partial<PaymentRequirements> = {}, extra: Record<string, unknown> = {}): PaymentRequirements => ({
  scheme: "exact", network: NETWORK, amount: String(PRICE), asset: USDC, payTo: seller.address, maxTimeoutSeconds: 60, ...change, extra: { feePayer: sponsor.address, ...extra },
});
export const request = (transaction: unknown, required = terms(), url = "https://shop.example/a"): FacilitatorRequest => ({
  x402Version: 2,
  paymentPayload: { x402Version: 2, resource: { url }, accepted: required, payload: { transaction } as never },
  paymentRequirements: required,
});
export const facilitator = (options: Partial<ExactFacilitatorOptions> = {}) =>
  createExactFacilitator({ network: NETWORK, feePayer: sponsor.secretKey, rpcUrl: chain.url, store, assets: { [USDC]: 1n }, feeBudget: { lamports: 1_000_000_000n }, confirmTimeoutMs: 300, ...options });

/** A new chain and store for each test of a file. */
export function useChain(): void {
  beforeEach(async () => {
    chain = await startSvmChain({ genesisHash: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d" });
    [sponsor, buyer, seller, thief] = [1, 2, 3, 4].map((seed) => chain.createWallet(seed)) as [SvmWallet, SvmWallet, SvmWallet, SvmWallet];
    chain.airdrop(sponsor.address, 1_000_000_000n);
    chain.createMint({ address: USDC, decimals: 6 });
    for (const [wallet, amount] of [[sponsor, 5_000_000n], [buyer, 1_000_000n], [seller, 0n], [thief, 0n]] as const) await chain.createTokenAccount(wallet.address, USDC, amount);
    newStore();
  });
  afterEach(() => chain.close());
}

/** Refused by both calls, nothing is sent, and the fee payer loses nothing. */
export async function refused(asked: FacilitatorRequest, reason: string, options: Partial<ExactFacilitatorOptions> = {}): Promise<void> {
  const before = [chain.balance(sponsor.address), await chain.tokenBalance(sponsor.address, USDC), await chain.tokenBalance(buyer.address, USDC)];
  const target = facilitator(options);
  expect(await target.verify(asked)).toMatchObject({ isValid: false, invalidReason: reason });
  expect(await target.settle(asked)).toMatchObject({ success: false, errorReason: reason, transaction: "" });
  expect(chain.calls.filter(({ method }) => method === "sendTransaction")).toEqual([]);
  expect([chain.balance(sponsor.address), await chain.tokenBalance(sponsor.address, USDC), await chain.tokenBalance(buyer.address, USDC)]).toEqual(before);
}

export async function expectReason(transaction: unknown, required: PaymentRequirements, reason: string): Promise<void> {
  expect(await facilitator().verify(request(transaction, required))).toMatchObject({ isValid: false, invalidReason: reason });
}

export const blindly = () => chain.onCall("getSignatureStatuses", () => ({ context: { slot: 1 }, value: [null] }));
/** Once a first asker whose server stopped has lost its place. */
export async function afterItsPlace<T>(run: () => Promise<T>): Promise<T> {
  const now = Date.now;
  Date.now = () => now() + 62_000;
  try {
    return await run();
  } finally {
    Date.now = now;
  }
}
export const feeKeys = async () => store.keys().filter((id) => id.startsWith("exact-fees:"));
/** What a window has spent. The record also has something random. */
export const lamportsIn = async (key: string) => (await store.readRecord(key))!.split(" ")[0];
export const spent = async () => lamportsIn((await feeKeys())[0]!);

/** SHA-256 of what is signed. */
export async function messageHash(asked: FacilitatorRequest): Promise<string> {
  const wire = Buffer.from((asked.paymentPayload.payload as { transaction: string }).transaction, "base64");
  return Buffer.from(await crypto.subtle.digest("SHA-256", wire.subarray(1 + 64 * wire[0]!))).toString("hex");
}

export const paid = (transaction: unknown, required = terms({}, { paymentFlow: "upfront" })) =>
  new Request("https://shop.example/a", { headers: { [HEADER_PAYMENT_SIGNATURE]: encodeHeaderJson({ x402Version: 2, accepted: required, payload: { transaction } }) } });
export const offer = (options: Partial<Parameters<typeof standardExact>[0]> = {}) => standardExact({ network: NETWORK, amount: PRICE, payTo: seller.address, facilitator: facilitator(), pendingTimeoutMs: 1, ...options });

/** A test that mostly waits, on a clock that jumps over the waiting. */
export const quickly = <Args extends unknown[]>(run: (...given: Args) => Promise<void>) => (...given: Args) => withQuickClock(chain, () => run(...given));
