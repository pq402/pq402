import { bytesToHex, bytesToUtf8, concatBytes, equalBytes, utf8ToBytes } from "../bytes.js";
import { ASSET_SOL, ASSET_USDC, BRIDGE_TRANSACTION_DOMAIN, SYSTEM_PROGRAM_B58, USDC_DECIMALS, USDC_MINT } from "../constants.js";
import { blake3Hash } from "../crypto/hash.js";
import {
  buildBridgeTransaction,
  COMPUTE_BUDGET_PROGRAM,
  digestBridgeTransaction,
  MEMO_PREFIX,
  MEMO_PROGRAM,
  openMessage,
  parseLegacyTransaction,
  TOKEN_PROGRAM,
  type BridgeShare,
  type BridgeTransactionDigests,
} from "./mainnet.js";

/**
 * One instruction of a Bridge Mode transaction, in plain terms. For USDC, `source` and `destination` are token accounts
 * and `authority` is the wallet that owns the money. `reference` is an address that the payment can be found by.
 */
export type BridgeInstruction =
  | { type: "compute-unit-limit"; units: number }
  | { type: "compute-unit-price"; microLamports: string }
  | { type: "transfer"; asset: typeof ASSET_SOL | typeof ASSET_USDC; authority: string; source: string; destination: string; amount: string; reference?: string }
  | { type: "memo"; authorizationHash: string };

/** Everything that a Bridge Mode transaction does, read from its bytes. */
export interface BridgeInspection extends BridgeTransactionDigests {
  /** The only signer, who also pays the network fee. */
  payer: string;
  recentBlockhash: string;
  /** Every instruction, in order. None is left out. */
  instructions: BridgeInstruction[];
  /** What the memo names. */
  authorizationHash: string;
  /** BLAKE3 of the same bytes that `transactionDigest` is the SHA-256 of. */
  transactionBlake3: string;
}

/** Decodes every instruction of a serialized legacy transaction, signed or not. Throws on one that a PQ402 payment never has. */
export function inspectBridgeTransaction(transaction: Uint8Array): BridgeInspection {
  const { message, messageBytes, recentBlockhash } = parseLegacyTransaction(transaction);
  const { accountKeys: keys } = message;
  const key = (index: number) => {
    const found = keys[index];
    if (found === undefined) throw new Error("An instruction names an account that isn't there");
    return found;
  };
  const instructions = message.instructions.map(({ programIdIndex, accounts, data }): BridgeInstruction => {
    const program = key(programIdIndex);
    const names = accounts.map(key);
    if (program === COMPUTE_BUDGET_PROGRAM && names.length === 0) {
      if (data[0] === 2 && data.length === 5) return { type: "compute-unit-limit", units: Number(readUint(data, 1, 4)) };
      if (data[0] === 3 && data.length === 9) return { type: "compute-unit-price", microLamports: String(readUint(data, 1, 8)) };
    }
    if (program === SYSTEM_PROGRAM_B58 && data.length === 12 && readUint(data, 0, 4) === 2n && (names.length === 2 || names.length === 3)) {
      const [source, destination, reference] = names as [string, string, string?];
      return { type: "transfer", asset: ASSET_SOL, authority: source, source, destination, amount: String(readUint(data, 4, 8)), ...(reference && { reference }) };
    }
    if (program === TOKEN_PROGRAM && data.length === 10 && data[0] === 12 && data[9] === USDC_DECIMALS && names[1] === USDC_MINT && (names.length === 4 || names.length === 5)) {
      const [source, , destination, authority, reference] = names as [string, string, string, string, string?];
      return { type: "transfer", asset: ASSET_USDC, authority, source, destination, amount: String(readUint(data, 1, 8)), ...(reference && { reference }) };
    }
    if (program === MEMO_PROGRAM && names.length === 0) {
      const text = bytesToUtf8(data);
      const hash = text.slice(MEMO_PREFIX.length);
      if (text.startsWith(MEMO_PREFIX) && data.length === MEMO_PREFIX.length + 64 && /^[0-9a-f]{64}$/.test(hash)) return { type: "memo", authorizationHash: hash };
    }
    throw new Error("The transaction has an instruction that a PQ402 payment never has");
  });
  const digests = digestBridgeTransaction(transaction);
  return {
    payer: key(0),
    recentBlockhash,
    instructions,
    ...digests,
    transactionBlake3: bytesToHex(blake3Hash(concatBytes(utf8ToBytes(`${BRIDGE_TRANSACTION_DOMAIN}\0`), openMessage(messageBytes, message)))),
  };
}

export interface ExpectedBridgeInstructions {
  payer: string;
  payTo: string;
  asset: string;
  /** The total. */
  amount: bigint | string;
  splits?: BridgeShare[];
  authorizationHash: string;
  /** Millionths of a lamport for each compute unit. Without it, any priority fee is accepted, and `inspection` says which. */
  computeUnitPrice?: bigint;
}

/**
 * Decodes the transaction, builds the one that these terms allow, and compares every byte of the two: the compute budget,
 * each transfer, the memo, their order and the accounts. Whatever else a transaction holds, it is refused.
 */
export function checkBridgeInstructions(
  transaction: Uint8Array,
  expected: ExpectedBridgeInstructions,
): { ok: true; inspection: BridgeInspection } | { ok: false; reason: "unexpected_transaction_contents" } {
  try {
    const inspection = inspectBridgeTransaction(transaction);
    const price = inspection.instructions.find((item) => item.type === "compute-unit-price");
    const computeUnitPrice = expected.computeUnitPrice ?? (price && BigInt(price.microLamports));
    const reference = inspection.instructions.flatMap((item) => (item.type === "transfer" && item.reference ? [item.reference] : []))[0];
    const { payer, payTo, asset, splits, authorizationHash } = expected;
    const allowed = buildBridgeTransaction({
      payer, payTo, asset, splits, authorizationHash, amount: BigInt(expected.amount), recentBlockhash: inspection.recentBlockhash, reference, computeUnitPrice,
    });
    if (equalBytes(parseLegacyTransaction(transaction).messageBytes, parseLegacyTransaction(allowed).messageBytes)) return { ok: true, inspection };
  } catch {
    // Another kind of transaction, or terms that no transaction fits.
  }
  return { ok: false, reason: "unexpected_transaction_contents" };
}

function readUint(data: Uint8Array, offset: number, length: number): bigint {
  let value = 0n;
  for (let i = length - 1; i >= 0; i -= 1) value = (value << 8n) | BigInt(data[offset + i]!);
  return value;
}
