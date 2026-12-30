import { base58Decode, base58Encode, bytesToUtf8, createProgramAddress, isOnCurve } from "../index.js";
import { concatBytes, u32Le, u64Le, utf8ToBytes } from "../bytes.js";

/** Networks of standard x402 are CAIP-2 names: the first 32 characters of the chain's genesis hash. PQ402's own networks never look like this. */
export const NETWORK_SOLANA_MAINNET = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
export const NETWORK_SOLANA_DEVNET = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1";
export type ExactNetwork = typeof NETWORK_SOLANA_MAINNET | typeof NETWORK_SOLANA_DEVNET;

/** Circle's USDC, by network. */
export const EXACT_USDC: Record<ExactNetwork, string> = {
  [NETWORK_SOLANA_MAINNET]: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  [NETWORK_SOLANA_DEVNET]: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
};

export const COMPUTE_BUDGET = "ComputeBudget111111111111111111111111111111";
export const MEMO = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
export const LIGHTHOUSE = "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95";
export const TOKEN_PROGRAMS = ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"];
const ASSOCIATED_TOKEN = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
export const TRANSFER_CHECKED = 12;
/** The limit for version 0. */
export const MAX_BYTES = 1_232;
export const MAX_MEMO_BYTES = 256;

/** Enough for one transfer and the longest memo. */
const COMPUTE_UNITS = 60_000;

export interface ExactInstruction {
  program: string;
  accounts: string[];
  data: Uint8Array;
}

export interface ExactTransaction {
  signatures: Uint8Array[];
  /** What is signed. */
  message: Uint8Array;
  accountKeys: string[];
  recentBlockhash: string;
  instructions: ExactInstruction[];
}

/** Its message is the `errorReason` that x402 has for it. */
export class ExactFormatError extends Error {}

/** Whether this is 32 bytes in base58, spelled the only way there is. */
export function isAddress(value: unknown): value is string {
  try {
    return typeof value === "string" && value.length <= 44 && base58Decode(value).length === 32 && base58Encode(base58Decode(value)) === value;
  } catch {
    return false;
  }
}

/** Whether a wallet with an ordinary Ed25519 key can own this address. */
export const isOnCurveAddress = (value: unknown): value is string => isAddress(value) && isOnCurve(base58Decode(value));

/** Without a list, only version 0 is taken. One that holds anything but 0 and 1 is invalid as a whole. */
export function takesVersion0(versions: unknown): boolean {
  if (versions === undefined) return true;
  return Array.isArray(versions) && versions.includes(0) && versions.every((version) => version === 0 || version === 1);
}

/** Whether this ties the transaction to a Bridge Mode authorization. */
export const isPq402Memo = ({ program, data }: ExactInstruction) => program === MEMO && bytesToUtf8(data).startsWith("pq402:");

/** The account that holds a wallet's tokens of one mint. */
export function tokenAccount(owner: string, mint: string, tokenProgram: string): string {
  const seeds = [owner, tokenProgram, mint].map(base58Decode);
  for (let bump = 255; bump >= 0; bump -= 1) {
    try {
      return base58Encode(createProgramAddress([...seeds, Uint8Array.of(bump)], base58Decode(ASSOCIATED_TOKEN)));
    } catch {
      continue;
    }
  }
  throw new Error("No token account address for this wallet");
}

/**
 * Reads a version 0 transaction. Throws an `ExactFormatError` on any other version, on address lookup tables, whose accounts
 * can't be seen here, and on anything that isn't spelled the one way Solana does, including leftover bytes.
 */
export function parseExactTransaction(wire: Uint8Array): ExactTransaction {
  const bad = () => new ExactFormatError("invalid_exact_svm_payload_transaction_could_not_be_decoded");
  // Version 1 and later start with their version byte instead of the number of signatures.
  if (wire[0]! >= 0x80) throw new ExactFormatError("unsupported_transaction_version");
  if (wire.length > MAX_BYTES) throw new ExactFormatError("invalid_exact_svm_payload_transaction_size_exceeded");
  let offset = 0;
  const take = (length: number) => {
    if (offset + length > wire.length) throw bad();
    offset += length;
    return wire.subarray(offset - length, offset);
  };
  const byte = () => take(1)[0]!;
  const count = () => {
    const low = byte();
    if (low < 0x80) return low;
    const high = byte();
    if (high === 0 || high > 0x7f) throw bad();
    return (low & 0x7f) | (high << 7);
  };
  const signatures = Array.from({ length: count() }, () => take(64));
  const message = wire.subarray(offset);
  if (byte() !== 0x80) throw new ExactFormatError("unsupported_transaction_version");
  const [required] = take(3);
  const accountKeys = Array.from({ length: count() }, () => base58Encode(take(32)));
  if (signatures.length !== required || required! > accountKeys.length || new Set(accountKeys).size !== accountKeys.length) throw bad();
  const key = (index: number) => {
    const found = accountKeys[index];
    if (found === undefined) throw bad();
    return found;
  };
  const recentBlockhash = base58Encode(take(32));
  const raw = Array.from({ length: count() }, () => ({ program: byte(), accounts: [...take(count())], data: take(count()) }));
  if (count() !== 0) throw new ExactFormatError("invalid_exact_svm_smart_wallet_alt_resolution_not_available");
  if (offset !== wire.length) throw bad();
  const instructions = raw.map(({ program, accounts, data }) => ({ program: key(program), accounts: accounts.map(key), data }));
  return { signatures, message, accountKeys, recentBlockhash, instructions };
}

/** Solana's short length. Everything here is under 16,384. */
const short = (value: number) => (value < 0x80 ? Uint8Array.of(value) : Uint8Array.of((value & 0x7f) | 0x80, value >> 7));

/**
 * The transaction that the `exact` scheme asks for, unsigned: compute limit, compute price, `TransferChecked` and a memo.
 * The first signature is the fee payer's and the second is the buyer's.
 */
export function buildExactTransaction(input: {
  feePayer: string;
  payer: string;
  payTo: string;
  mint: string;
  tokenProgram: string;
  decimals: number;
  amount: bigint;
  memo: string;
  recentBlockhash: string;
}): Uint8Array {
  const { feePayer, payer, mint, tokenProgram } = input;
  const keys = [feePayer, payer, tokenAccount(payer, mint, tokenProgram), tokenAccount(input.payTo, mint, tokenProgram), mint, tokenProgram, MEMO, COMPUTE_BUDGET];
  if (new Set(keys).size !== keys.length) throw new Error("The payment names the same account twice");
  const instruction = (program: number, accounts: number[], data: Uint8Array) =>
    concatBytes(Uint8Array.of(program, accounts.length, ...accounts), short(data.length), data);
  return concatBytes(
    Uint8Array.of(2),
    new Uint8Array(128),
    // Version 0. Two signers, of whom the buyer is read-only, and four read-only accounts that don't sign.
    Uint8Array.of(0x80, 2, 1, 4, keys.length),
    ...keys.map(base58Decode),
    base58Decode(input.recentBlockhash),
    Uint8Array.of(4),
    instruction(7, [], concatBytes(Uint8Array.of(2), u32Le(COMPUTE_UNITS))),
    instruction(7, [], concatBytes(Uint8Array.of(3), u64Le(1n))),
    instruction(5, [2, 4, 3, 1], concatBytes(Uint8Array.of(TRANSFER_CHECKED), u64Le(input.amount), Uint8Array.of(input.decimals))),
    instruction(6, [], utf8ToBytes(input.memo)),
    Uint8Array.of(0),
  );
}
