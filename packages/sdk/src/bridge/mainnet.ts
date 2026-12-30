import { ed25519 } from "@noble/curves/ed25519.js";
import { base58Decode, base58Encode, decodeFixedBase58, isAddress } from "../base58.js";
import { base64ToBytes, bytesToHex, bytesToUtf8, concatBytes, readUint, u32Le, u64Le, utf8ToBytes } from "../bytes.js";
import { isDigest } from "../checks.js";
import { ASSET_SOL, ASSET_USDC, BRIDGE_TRANSACTION_DOMAIN, MAINNET_GENESIS_HASH, SYSTEM_PROGRAM_B58, USDC_DECIMALS, USDC_MINT } from "../constants.js";
import { blake3Hash, sha256Hash } from "../crypto/hash.js";
import { createProgramAddress, isOnCurve } from "../solana/address.js";
import { EdgenetRpc, sleep, type RpcClientOptions, type SignatureStatus } from "../solana/rpc.js";
import { checkQavviVerdict, type QavviVerdict } from "../qavvi/verdict.js";
import type { SplitPayment } from "../checkout/types.js";
import { checkBridgeInstructions } from "./instructions.js";

export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const ASSOCIATED_TOKEN_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
export const MEMO_PROGRAM = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
/** The first Memo program, which still runs. A PQ402 memo there never counts. */
const MEMO_PROGRAM_V1 = "Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo";
export const MEMO_PREFIX = "pq402:";
/** In base58. No payment has a memo that long, and decoding a huge one takes a while. */
const MAX_INNER_MEMO = 2_000;
export const COMPUTE_BUDGET_PROGRAM = "ComputeBudget111111111111111111111111111111";
const COMPUTE_UNITS = 100_000;
export const DEFAULT_COMPUTE_UNIT_PRICE = 10_000n;
/** What Mainnet takes. */
const MAX_LEGACY_BYTES = 1_232;
const READY_CACHE_MS = 15_000;

/** An instruction of a Mainnet transaction. Account numbers are positions in `accountKeys`. */
export interface MainnetInstruction {
  programIdIndex: number;
  accounts: number[];
  data: Uint8Array;
}

export interface MainnetMessage {
  numRequiredSignatures: number;
  accountKeys: string[];
  instructions: MainnetInstruction[];
  /** What programs called in turn. Only known once the transaction has landed. */
  inner?: Array<{ programIdIndex: number; data: Uint8Array }>;
}

interface TokenBalance {
  accountIndex: number;
  mint: string;
  owner?: string;
  uiTokenAmount: { amount: string };
}

/** The parts of `getTransaction` with `encoding: "json"` that decide whether a payment is good. */
export interface MainnetTransaction {
  blockTime: number | null;
  transaction: {
    signatures: string[];
    message: {
      accountKeys: string[];
      header: { numRequiredSignatures: number };
      instructions: Array<{ programIdIndex: number; accounts: number[]; data: string }>;
    };
  };
  meta: {
    err: unknown;
    preBalances: number[];
    postBalances: number[];
    preTokenBalances?: TokenBalance[] | null;
    postTokenBalances?: TokenBalance[] | null;
    loadedAddresses?: { writable: string[]; readonly: string[] } | null;
    innerInstructions?: Array<{ instructions: Array<{ programIdIndex: number; data: string }> }> | null;
  } | null;
}

/** A Mainnet RPC client. The URL has no default, because whoever runs it decides what counts as paid. */
export class MainnetRpc extends EdgenetRpc {
  /** How long to wait between looks at a transaction that isn't final. */
  readonly pollMs: number;
  private genesis: Promise<void> | null = null;
  private ready: { at: number; result: Promise<boolean> } | null = null;

  constructor(options: RpcClientOptions & { url: string; pollMs?: number }) {
    if (!options.url) throw new Error("Bridge Mode needs the URL of a Mainnet RPC server");
    super(options);
    this.pollMs = options.pollMs ?? 2_000;
  }

  /** Throws unless the server is on Mainnet. Devnet SOL is free, so it must never pass for real money. */
  assertMainnet(): Promise<void> {
    this.genesis ??= this.call<string>("getGenesisHash").then(
      (hash) => {
        if (hash !== MAINNET_GENESIS_HASH) throw new Error("The RPC server is not on Solana Mainnet");
      },
    );
    this.genesis.catch(() => (this.genesis = null));
    return this.genesis;
  }

  /** Whether payments can be checked now. Cached for 15 seconds, since a public status page asks. */
  isReady(): Promise<boolean> {
    if (!this.ready || Date.now() - this.ready.at > READY_CACHE_MS) {
      const result = this.assertMainnet()
        .then(() => this.getHealth())
        .then((health) => health === "ok", () => false);
      this.ready = { at: Date.now(), result };
    }
    return this.ready.result;
  }

  getFinalizedTransaction(signature: string): Promise<MainnetTransaction | null> {
    return this.call("getTransaction", [
      signature,
      { encoding: "json", commitment: "finalized", maxSupportedTransactionVersion: 1 },
    ]);
  }

  /** The same transaction as the bytes that were signed. Null if the server doesn't have it as finalized. */
  async getFinalizedBytes(signature: string): Promise<Uint8Array | null> {
    const found = await this.call<{ transaction: [string, string] } | null>("getTransaction", [
      signature,
      { encoding: "base64", commitment: "finalized", maxSupportedTransactionVersion: 1 },
    ]);
    return found && base64ToBytes(found.transaction[0]);
  }

  /** The highest finalized block. Past a blockhash's last valid block, its transactions can't land. */
  getFinalizedBlockHeight(): Promise<number> {
    return this.call("getBlockHeight", [{ commitment: "finalized" }]);
  }

  /**
   * Waits a while for finality. Null means not final yet, or unknown. A signature nobody has
   * seen is given up on sooner, so made-up ones cost little.
   */
  async waitForFinalized(signature: string): Promise<{ status: SignatureStatus; transaction: MainnetTransaction | null } | null> {
    const deadline = Date.now() + 25_000;
    for (let attempt = 0; attempt < 10 && Date.now() < deadline; attempt += 1) {
      if (attempt > 0) await sleep(this.pollMs);
      const status = await this.getSignatureStatus(signature);
      if (!status && attempt >= 2) return null;
      if (status?.confirmationStatus !== "finalized") continue;
      if (status.err) return { status, transaction: null };
      const transaction = await this.getFinalizedTransaction(signature);
      if (transaction) return { status, transaction };
    }
    return null;
  }
}

/** An ordinary wallet: the address is an Ed25519 public key. An ML-DSA-44 address can't spend on Mainnet. */
export function isMainnetWallet(address: unknown): address is string {
  return isAddress(address) && address !== SYSTEM_PROGRAM_B58 && isOnCurve(base58Decode(address));
}

/** A transaction signature, spelled the only way base58 allows, so it can't be recorded twice under two names. */
export function isMainnetSignature(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 88) return false;
  try {
    const bytes = base58Decode(value);
    return bytes.length === 64 && base58Encode(bytes) === value;
  } catch {
    return false;
  }
}

/** The account that holds a wallet's USDC. */
export function usdcAccount(owner: string): string {
  const seeds = [owner, TOKEN_PROGRAM, USDC_MINT].map(addressBytes);
  for (let bump = 255; bump >= 0; bump -= 1) {
    try {
      return base58Encode(createProgramAddress([...seeds, Uint8Array.of(bump)], base58Decode(ASSOCIATED_TOKEN_PROGRAM)));
    } catch {
      continue;
    }
  }
  throw new Error("No USDC account address for this wallet");
}

/** Every address has a fixed place in the transaction. One of another length would move the rest, and could pay someone else. */
const addressBytes = (address: string) => decodeFixedBase58(address, 32, "Address");

/** What the payment's transaction must say, tying it to one authorization. It reveals nothing but a hash. */
export function bridgeMemo(authorizationHash: string): string {
  return `${MEMO_PREFIX}${authorizationHash}`;
}

/** One recipient of a transfer with several. `SplitPayment` fits. */
export interface BridgeShare {
  payTo: string;
  amount: bigint | string;
}

/**
 * An ordinary legacy transaction, without its signature: one transfer and the memo. Ed25519
 * will sign it. Nothing about it is quantum-safe. With `splits`, one transfer for each recipient,
 * in that order: `payTo` is the first and `amount` the total.
 */
export function buildBridgeTransaction(input: {
  payer: string;
  payTo: string;
  asset: string;
  amount: bigint;
  authorizationHash: string;
  recentBlockhash: string;
  splits?: BridgeShare[];
  /** An address that is added to the first transfer, read-only, so the payment can be found by it. It gets nothing. */
  reference?: string;
  /** Priority fee, in millionths of a lamport for each compute unit. */
  computeUnitPrice?: bigint;
}): Uint8Array {
  const usdc = input.asset === ASSET_USDC;
  if (!usdc && input.asset !== ASSET_SOL) throw new Error(`Unsupported payment asset ${input.asset}`);
  if (input.splits) checkShares(input.splits, input);
  const shares = input.splits ?? [{ payTo: input.payTo, amount: input.amount }];
  const recipients = shares.map(({ payTo }) => (usdc ? usdcAccount(payTo) : payTo));
  const writable = [input.payer, ...(usdc ? [usdcAccount(input.payer)] : []), ...recipients];
  const readonly = [
    ...(usdc ? [USDC_MINT, TOKEN_PROGRAM] : [SYSTEM_PROGRAM_B58]),
    MEMO_PROGRAM,
    COMPUTE_BUDGET_PROGRAM,
    ...(input.reference === undefined ? [] : [input.reference]),
  ];
  const keys = [...writable, ...readonly];
  if (input.reference !== undefined && keys.indexOf(input.reference) !== keys.length - 1) {
    throw new Error("The reference must be an address with no other part in the payment");
  }
  const memo = utf8ToBytes(bridgeMemo(input.authorizationHash));
  if (memo.length > 127) throw new Error("The authorization hash is too long");
  const instruction = (program: string, accounts: number[], data: Uint8Array) =>
    concatBytes(Uint8Array.of(keys.indexOf(program), accounts.length, ...accounts, data.length), data);
  const instructions = [
    instruction(COMPUTE_BUDGET_PROGRAM, [], concatBytes(Uint8Array.of(2), u32Le(COMPUTE_UNITS))),
    instruction(COMPUTE_BUDGET_PROGRAM, [], concatBytes(Uint8Array.of(3), u64Le(input.computeUnitPrice ?? DEFAULT_COMPUTE_UNIT_PRICE))),
    ...shares.map((share, index) => {
      const to = keys.indexOf(recipients[index]!);
      const amount = u64Le(BigInt(share.amount));
      const reference = index === 0 && input.reference !== undefined ? [keys.length - 1] : [];
      return usdc
        ? instruction(TOKEN_PROGRAM, [1, keys.indexOf(USDC_MINT), to, 0, ...reference], concatBytes(Uint8Array.of(12), amount, Uint8Array.of(USDC_DECIMALS)))
        : instruction(SYSTEM_PROGRAM_B58, [0, to, ...reference], concatBytes(u32Le(2), amount));
    }),
    instruction(MEMO_PROGRAM, [], memo),
  ];
  // Every count and length here is under 128, where Solana's compact form is a single byte.
  return concatBytes(
    Uint8Array.of(1),
    new Uint8Array(64),
    Uint8Array.of(1, 0, readonly.length, keys.length),
    ...keys.map(addressBytes),
    decodeFixedBase58(input.recentBlockhash, 32, "Blockhash"),
    Uint8Array.of(instructions.length),
    ...instructions,
  );
}

function checkShares(shares: BridgeShare[], { payer, payTo, amount }: { payer: string; payTo: string; amount: bigint }): void {
  if (shares.length < 2 || shares.length > 3) throw new Error("A split payment has two or three recipients");
  if (!shares.every((share) => isMainnetWallet(share.payTo))) throw new Error("Every recipient must be an ordinary Mainnet wallet");
  if (new Set([payer, ...shares.map((share) => share.payTo)]).size !== shares.length + 1) {
    throw new Error("The recipients of a split payment must be different, and none can be the payer");
  }
  const amounts = shares.map((share) => BigInt(share.amount));
  if (amounts.some((share) => share < 1n)) throw new Error("Every share must be positive");
  if (shares[0]!.payTo !== payTo || amounts.reduce((sum, share) => sum + share, 0n) !== amount) {
    throw new Error("The shares don't add up to the payment");
  }
}

/** Reads a legacy transaction with one signature. Throws on anything else, including leftover bytes. */
export function parseLegacyTransaction(wire: Uint8Array): {
  signature: Uint8Array;
  messageBytes: Uint8Array;
  message: MainnetMessage;
  recentBlockhash: string;
} {
  let offset = 0;
  const take = (length: number) => {
    if (offset + length > wire.length) throw new Error("The transaction is cut short");
    offset += length;
    return wire.subarray(offset - length, offset);
  };
  const byte = () => take(1)[0]!;
  const count = () => {
    const low = byte();
    if (low < 0x80) return low;
    const high = byte();
    if (high === 0 || high > 0x7f) throw new Error("The transaction has a malformed length");
    return (low & 0x7f) | (high << 7);
  };
  if (count() !== 1) throw new Error("The transaction doesn't have exactly one signature");
  const signature = take(64);
  const messageBytes = wire.subarray(offset);
  const numRequiredSignatures = byte();
  if (numRequiredSignatures !== 1) throw new Error("Not a legacy transaction with one signer");
  take(2);
  const accountKeys = Array.from({ length: count() }, () => base58Encode(take(32)));
  const recentBlockhash = base58Encode(take(32));
  const instructions = Array.from({ length: count() }, () => ({
    programIdIndex: byte(),
    accounts: [...take(count())],
    data: take(count()),
  }));
  if (offset !== wire.length) throw new Error("The transaction has leftover bytes");
  return { signature, messageBytes, message: { numRequiredSignatures, accountKeys, instructions }, recentBlockhash };
}

/** Lowercase hex, 64 characters each. */
export interface BridgeTransactionDigests {
  /** SHA-256 of a domain, a zero byte and the message, with the 64 characters of the hash in its PQ402 memo set to `0`. */
  transactionDigest: string;
  /** SHA-256 of the message as it is. */
  messageSha256: string;
  /** BLAKE3 of the message as it is. */
  messageBlake3: string;
}

/**
 * The digests of a serialized legacy transaction, signed or not. The memo holds the authorization's hash, so the
 * authorization can't hold a hash of the final bytes. `transactionDigest` leaves that hash out. Together with the memo's
 * `authorizationHash`, it fixes every byte of the message.
 *
 * Throws unless exactly one memo starts with `pq402:`, and 64 lowercase hex characters are the rest of it.
 */
export function digestBridgeTransaction(transaction: Uint8Array): BridgeTransactionDigests & { authorizationHash: string } {
  const { messageBytes, message } = parseLegacyTransaction(transaction);
  const memo = pq402Memo(message);
  return {
    transactionDigest: bytesToHex(sha256Hash(concatBytes(utf8ToBytes(`${BRIDGE_TRANSACTION_DOMAIN}\0`), openMessage(messageBytes, message)))),
    messageSha256: bytesToHex(sha256Hash(messageBytes)),
    messageBlake3: bytesToHex(blake3Hash(messageBytes)),
    authorizationHash: bytesToUtf8(memo).slice(MEMO_PREFIX.length),
  };
}

/** The data of the one PQ402 memo. */
function pq402Memo({ accountKeys, instructions }: MainnetMessage): Uint8Array {
  const memos = instructions.filter(({ programIdIndex, data }) => accountKeys[programIdIndex] === MEMO_PROGRAM && bytesToUtf8(data).startsWith(MEMO_PREFIX));
  const memo = memos[0]?.data;
  if (memos.length !== 1 || memo!.length !== MEMO_PREFIX.length + 64 || !isDigest(bytesToUtf8(memo!).slice(MEMO_PREFIX.length))) {
    throw new Error("The transaction needs exactly one PQ402 memo");
  }
  return memo!;
}

/** The message with the authorization's hash in its memo set to zeros, which is what the digests cover. `message` has to be read from these bytes. */
export function openMessage(messageBytes: Uint8Array, message: MainnetMessage): Uint8Array {
  // A copy, also of a Node.js Buffer, whose slice() would share the caller's memory.
  const open = Uint8Array.from(messageBytes);
  const slot = pq402Memo(message).byteOffset - messageBytes.byteOffset + MEMO_PREFIX.length;
  return open.fill(0x30, slot, slot + 64);
}

/** `amount` is the total. `destination` is the account of the first recipient, and `destinations` has all of them. */
export type BridgeTransfer = { payer: string; amount: bigint; destination: number; destinations: number[] };
type Refusal = { reason: string };
interface ExpectedTransfer {
  payTo: string;
  asset: string;
  authorizationHash: string;
  /** With several recipients, each has to get exactly its share, in one transfer. */
  splits?: BridgeShare[];
}

/**
 * Whether someone could take this data for a PQ402 memo: `pq402:` anywhere in it, in any case or width, and with
 * spaces, zero bytes or invisible characters in between.
 */
function looksLikePq402Memo(data: Uint8Array): boolean {
  return bytesToUtf8(data).normalize("NFKC").replace(/[^!-~]/g, "").toLowerCase().includes(MEMO_PREFIX);
}

const hasOnePq402Memo = ({ instructions, inner = [] }: MainnetMessage): boolean =>
  [...instructions, ...inner].filter(({ data }) => looksLikePq402Memo(data)).length === 1;

/**
 * Finds the payment in a transaction: the memo with this authorization's hash, and exactly one direct
 * transfer to the seller, or to each of `splits`. Transfers made by another program aren't counted.
 * One transfer pays for one authorization. So a transaction is refused if any other instruction, of any program,
 * has something that looks like a PQ402 memo.
 */
export function findBridgeTransfer(message: MainnetMessage, expected: ExpectedTransfer): BridgeTransfer | Refusal {
  const { accountKeys: keys, instructions } = message;
  const memo = bridgeMemo(expected.authorizationHash);
  const program = (instruction: MainnetInstruction) => keys[instruction.programIdIndex];
  if (!instructions.some((item) => program(item) === MEMO_PROGRAM && bytesToUtf8(item.data) === memo)) {
    return { reason: "authorization_not_in_transaction" };
  }
  if (!hasOnePq402Memo(message)) return { reason: "unexpected_transaction_contents" };
  const usdc = expected.asset === ASSET_USDC;
  const read = (item: MainnetInstruction) =>
    program(item) === (usdc ? TOKEN_PROGRAM : SYSTEM_PROGRAM_B58) ? (usdc ? readUsdcTransfer(item, keys) : readSolTransfer(item)) : null;
  const shares: Array<{ payTo: string; amount?: bigint | string }> = expected.splits ?? [{ payTo: expected.payTo }];
  const destinations = shares.map(({ payTo }) => keys.indexOf(usdc ? usdcAccount(payTo) : payTo));
  if (new Set(destinations).size !== destinations.length) return { reason: "missing_mainnet_transfer" };
  let payer: number | undefined;
  let total = 0n;
  for (const [index, share] of shares.entries()) {
    const destination = destinations[index]!;
    const transfers = instructions.map(read).filter((item) => item !== null && item.to === destination);
    const transfer = transfers[0];
    if (destination < 0 || !transfer) return { reason: "missing_mainnet_transfer" };
    const { from, amount } = transfer;
    if (transfers.length > 1 || !(from < message.numRequiredSignatures) || (payer ??= from) !== from) {
      return { reason: "unexpected_transaction_contents" };
    }
    if (share.amount !== undefined && amount !== BigInt(share.amount)) return { reason: "split_mismatch" };
    total += amount;
  }
  if (expected.splits) {
    // Nothing else may touch what a recipient has: not its wallet, and not its token account.
    const theirs = new Set(shares.flatMap(({ payTo }) => (usdc ? [payTo, usdcAccount(payTo)] : [payTo])));
    const others = instructions.filter((item) => item.accounts.some((account) => theirs.has(keys[account]!)));
    if (others.length !== shares.length || theirs.has(keys[payer!]!)) return { reason: "unexpected_transaction_contents" };
  }
  return { payer: keys[payer!]!, amount: total, destination: destinations[0]!, destinations };
}

function readSolTransfer({ accounts, data }: MainnetInstruction) {
  if (data.length !== 12 || accounts.length < 2 || readUint(data, 0, 4) !== 2n) return null;
  return { from: accounts[0]!, to: accounts[1]!, amount: readUint(data, 4, 8) };
}

/** TransferChecked, which names the mint. `from` is the wallet that owns the money, not its token account. */
function readUsdcTransfer({ accounts, data }: MainnetInstruction, keys: string[]) {
  if (data.length !== 10 || data[0] !== 12 || data[9] !== USDC_DECIMALS) return null;
  if (accounts.length < 4 || keys[accounts[1]!] !== USDC_MINT) return null;
  return { from: accounts[3]!, to: accounts[2]!, amount: readUint(data, 1, 8) };
}

/**
 * Checks a finalized transaction from an RPC server against an authorization and a price. The balances
 * have to agree with the transfer, so money that is sent and taken back doesn't count.
 */
export function checkBridgeTransaction(
  signature: string,
  { transaction, meta }: MainnetTransaction,
  expected: ExpectedTransfer & { minimum: bigint },
): { payer: string; amount: bigint } | Refusal {
  if (transaction.signatures[0] !== signature || !meta) return { reason: "invalid_payload" };
  if (meta.err !== null) return { reason: "transaction_failed" };
  const { accountKeys, header, instructions } = transaction.message;
  const loaded = meta.loadedAddresses;
  const keys = [...accountKeys, ...(loaded?.writable ?? []), ...(loaded?.readonly ?? [])];
  const innerMemos = (meta.innerInstructions ?? [])
    .flatMap((group) => group.instructions)
    .filter(({ programIdIndex }) => [MEMO_PROGRAM, MEMO_PROGRAM_V1].includes(keys[programIdIndex]!));
  if (innerMemos.some(({ data }) => data.length > MAX_INNER_MEMO)) return { reason: "unexpected_transaction_contents" };
  const found = findBridgeTransfer(
    {
      numRequiredSignatures: header.numRequiredSignatures,
      accountKeys: keys,
      instructions: instructions.map((item) => ({ ...item, data: base58Decode(item.data) })),
      inner: innerMemos.map((item) => ({ ...item, data: base58Decode(item.data) })),
    },
    expected,
  );
  if ("reason" in found) return found;
  const { payer, amount, destinations } = found;
  const received = (destination: number, owner: string) =>
    expected.asset === ASSET_USDC
      ? tokenBalance(meta.postTokenBalances, destination, owner) - tokenBalance(meta.preTokenBalances, destination)
      : BigInt(meta.postBalances[destination]!) - BigInt(meta.preBalances[destination]!);
  if (amount < expected.minimum) return { reason: "insufficient_amount" };
  if (expected.splits) {
    const exact = expected.splits.every((share, index) => received(destinations[index]!, share.payTo) === BigInt(share.amount));
    return exact ? { payer, amount } : { reason: "split_mismatch" };
  }
  if (received(destinations[0]!, expected.payTo) < expected.minimum) return { reason: "insufficient_amount" };
  return { payer, amount };
}

/**
 * Checks a signed transaction before anyone sends it: the payment in it is exactly the expected one, and the Ed25519
 * signature is valid. Wallets may add instructions of their own, such as a priority fee, unless `transactionDigest` is
 * given: then every byte of the message has to be the authorized one, and `digests` is in the answer. With the verdict of
 * an optional Qavvi review, the transaction may also hold nothing but this payment, and the verdict has to fit it. Takes
 * untrusted bytes.
 */
export function checkSignedBridgeTransaction(
  signed: Uint8Array,
  expected: ExpectedTransfer & { amount: bigint; payer?: string; transactionDigest?: string; qavviCapsuleReview?: string; qavviVerdict?: QavviVerdict },
): { payer: string; transaction: string; recentBlockhash: string; digests?: BridgeTransactionDigests } | Refusal {
  let parsed: ReturnType<typeof parseLegacyTransaction>;
  try {
    if (signed.length > MAX_LEGACY_BYTES) return { reason: "invalid_payload" };
    parsed = parseLegacyTransaction(signed);
  } catch {
    return { reason: "invalid_payload" };
  }
  const found = findBridgeTransfer(parsed.message, expected);
  if ("reason" in found) {
    // With a second memo there is no digest either, and that is the more exact answer.
    const noDigest = expected.transactionDigest !== undefined && found.reason === "unexpected_transaction_contents" && !hasOnePq402Memo(parsed.message);
    return noDigest ? { reason: "transaction_digest_mismatch" } : found;
  }
  if (found.amount !== expected.amount) return { reason: "insufficient_amount" };
  // The only signer is the first account, so it is the payer.
  if (expected.payer !== undefined && found.payer !== expected.payer) return { reason: "payer_mismatch" };
  let digests: BridgeTransactionDigests | undefined;
  if (expected.transactionDigest !== undefined) {
    try {
      const { transactionDigest, messageSha256, messageBlake3 } = digestBridgeTransaction(signed);
      digests = { transactionDigest, messageSha256, messageBlake3 };
    } catch {
      // Another PQ402 memo. Without a digest, nothing says which bytes were authorized.
    }
    if (digests?.transactionDigest !== expected.transactionDigest) return { reason: "transaction_digest_mismatch" };
  }
  if (expected.qavviVerdict !== undefined) {
    const terms = { ...expected, payer: found.payer, amount: String(found.amount), splits: expected.splits as SplitPayment[] | undefined };
    if (checkQavviVerdict(terms) !== null) return { reason: "qavvi_verdict_mismatch" };
    const whole = checkBridgeInstructions(signed, terms);
    if (!whole.ok) return { reason: whole.reason };
  }
  if (!ed25519.verify(parsed.signature, parsed.messageBytes, base58Decode(found.payer))) return { reason: "invalid_transfer_signature" };
  return { payer: found.payer, transaction: base58Encode(parsed.signature), recentBlockhash: parsed.recentBlockhash, ...(digests && { digests }) };
}

/** An account that didn't exist has no entry, which counts as zero. */
function tokenBalance(balances: TokenBalance[] | null | undefined, accountIndex: number, owner?: string): bigint {
  const entry = balances?.find((item) => item.accountIndex === accountIndex && item.mint === USDC_MINT);
  return entry && (owner === undefined || entry.owner === owner) ? BigInt(entry.uiTokenAmount.amount) : 0n;
}

/** Whoever holds the Ed25519 key that pays. A browser wallet's `signTransaction` fits this shape. */
export interface MainnetWallet {
  address: string;
  /** Takes a serialized transaction and returns it signed. It must not send it. */
  signTransaction(transaction: Uint8Array): Promise<Uint8Array> | Uint8Array;
}

/** A Mainnet wallet from its Ed25519 secret key: 32 bytes, or the 64 that Solana tools export. */
export function mainnetWalletFromSecretKey(secretKey: Uint8Array): MainnetWallet {
  if (secretKey.length !== 32 && secretKey.length !== 64) throw new Error("An Ed25519 secret key has 32 or 64 bytes");
  const seed = secretKey.slice(0, 32);
  const address = base58Encode(ed25519.getPublicKey(seed));
  if (secretKey.length === 64 && base58Encode(secretKey.subarray(32)) !== address) {
    throw new Error("The two halves of the secret key don't match");
  }
  return {
    address,
    signTransaction(transaction) {
      const signed = transaction.slice();
      const signers = transaction[0]!;
      const message = transaction.subarray(1 + 64 * signers);
      // Of several signers, this one's place is that of its key. The keys come after the header, which is a byte longer with a version.
      const keys = message.subarray(message[0]! >> 7 ? 5 : 4);
      let slot = signers - 1;
      while (slot > 0 && base58Encode(keys.subarray(32 * slot, 32 * slot + 32)) !== address) slot -= 1;
      signed.set(ed25519.sign(message, seed), 1 + 64 * slot);
      return signed;
    },
  };
}
