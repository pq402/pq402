import { ed25519 } from "@noble/curves/ed25519.js";
import { base58Decode, base58Encode } from "../base58.js";
import { bytesToUtf8, concatBytes, u32Le, u64Le, utf8ToBytes } from "../bytes.js";
import { ASSET_SOL, ASSET_USDC, SYSTEM_PROGRAM_B58, USDC_DECIMALS, USDC_MINT } from "../constants.js";
import { createProgramAddress, isOnCurve } from "../solana/address.js";
import { EdgenetRpc, type RpcClientOptions, type SignatureStatus } from "../solana/rpc.js";

const GENESIS_HASH = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const ASSOCIATED_TOKEN_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const MEMO_PROGRAM = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
const COMPUTE_BUDGET_PROGRAM = "ComputeBudget111111111111111111111111111111";
const COMPUTE_UNITS = 100_000;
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
        if (hash !== GENESIS_HASH) throw new Error("The RPC server is not on Solana Mainnet");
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

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** An ordinary wallet: the address is an Ed25519 public key. An ML-DSA-44 address can't spend on Mainnet. */
export function isMainnetWallet(address: unknown): address is string {
  if (typeof address !== "string" || address.length > 44) return false;
  try {
    const bytes = base58Decode(address);
    return bytes.length === 32 && address !== SYSTEM_PROGRAM_B58 && isOnCurve(bytes);
  } catch {
    return false;
  }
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
  const seeds = [owner, TOKEN_PROGRAM, USDC_MINT].map(base58Decode);
  for (let bump = 255; bump >= 0; bump -= 1) {
    try {
      return base58Encode(createProgramAddress([...seeds, Uint8Array.of(bump)], base58Decode(ASSOCIATED_TOKEN_PROGRAM)));
    } catch {
      continue;
    }
  }
  throw new Error("No USDC account address for this wallet");
}

/** What the payment's transaction must say, tying it to one authorization. It reveals nothing but a hash. */
export function bridgeMemo(authorizationHash: string): string {
  return `pq402:${authorizationHash}`;
}

/**
 * An ordinary legacy transaction, without its signature: one transfer and the memo. Ed25519
 * will sign it. Nothing about it is quantum-safe.
 */
export function buildBridgeTransaction(input: {
  payer: string;
  payTo: string;
  asset: string;
  amount: bigint;
  authorizationHash: string;
  recentBlockhash: string;
  /** Priority fee, in millionths of a lamport for each compute unit. */
  computeUnitPrice?: bigint;
}): Uint8Array {
  const usdc = input.asset === ASSET_USDC;
  if (!usdc && input.asset !== ASSET_SOL) throw new Error(`Unsupported payment asset ${input.asset}`);
  const writable = usdc ? [input.payer, usdcAccount(input.payer), usdcAccount(input.payTo)] : [input.payer, input.payTo];
  const readonly = usdc
    ? [USDC_MINT, TOKEN_PROGRAM, MEMO_PROGRAM, COMPUTE_BUDGET_PROGRAM]
    : [SYSTEM_PROGRAM_B58, MEMO_PROGRAM, COMPUTE_BUDGET_PROGRAM];
  const keys = [...writable, ...readonly];
  const memo = utf8ToBytes(bridgeMemo(input.authorizationHash));
  const instruction = (program: string, accounts: number[], data: Uint8Array) =>
    concatBytes(Uint8Array.of(keys.indexOf(program), accounts.length, ...accounts, data.length), data);
  const instructions = [
    instruction(COMPUTE_BUDGET_PROGRAM, [], concatBytes(Uint8Array.of(2), u32Le(COMPUTE_UNITS))),
    instruction(COMPUTE_BUDGET_PROGRAM, [], concatBytes(Uint8Array.of(3), u64Le(input.computeUnitPrice ?? 10_000n))),
    usdc
      ? instruction(TOKEN_PROGRAM, [1, 3, 2, 0], concatBytes(Uint8Array.of(12), u64Le(input.amount), Uint8Array.of(USDC_DECIMALS)))
      : instruction(SYSTEM_PROGRAM_B58, [0, 1], concatBytes(u32Le(2), u64Le(input.amount))),
    instruction(MEMO_PROGRAM, [], memo),
  ];
  // Every count here is under 128, where Solana's compact form is a single byte.
  return concatBytes(
    Uint8Array.of(1),
    new Uint8Array(64),
    Uint8Array.of(1, 0, readonly.length, keys.length),
    ...keys.map(base58Decode),
    base58Decode(input.recentBlockhash),
    Uint8Array.of(instructions.length),
    ...instructions,
  );
}

/** Reads a legacy transaction with one signature. Throws on anything else, including leftover bytes. */
export function parseLegacyTransaction(wire: Uint8Array): { signature: Uint8Array; messageBytes: Uint8Array; message: MainnetMessage } {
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
  take(32);
  const instructions = Array.from({ length: count() }, () => ({
    programIdIndex: byte(),
    accounts: [...take(count())],
    data: take(count()),
  }));
  if (offset !== wire.length) throw new Error("The transaction has leftover bytes");
  return { signature, messageBytes, message: { numRequiredSignatures, accountKeys, instructions } };
}

export type BridgeTransfer = { payer: string; amount: bigint; destination: number };
type Refusal = { reason: string };

/**
 * Finds the payment in a transaction: the memo with this authorization's hash, and exactly one direct
 * transfer to the seller. Transfers made by another program aren't counted.
 */
export function findBridgeTransfer(
  message: MainnetMessage,
  expected: { payTo: string; asset: string; authorizationHash: string },
): BridgeTransfer | Refusal {
  const { accountKeys: keys, instructions } = message;
  const memo = bridgeMemo(expected.authorizationHash);
  const program = (instruction: MainnetInstruction) => keys[instruction.programIdIndex];
  if (!instructions.some((item) => program(item) === MEMO_PROGRAM && bytesToUtf8(item.data) === memo)) {
    return { reason: "authorization_not_in_transaction" };
  }
  const usdc = expected.asset === ASSET_USDC;
  const destination = keys.indexOf(usdc ? usdcAccount(expected.payTo) : expected.payTo);
  const transfers = instructions.flatMap((item) => {
    const transfer = program(item) === (usdc ? TOKEN_PROGRAM : SYSTEM_PROGRAM_B58) && (usdc ? readUsdcTransfer(item, keys) : readSolTransfer(item));
    return transfer && transfer.to === destination ? [transfer] : [];
  });
  if (destination < 0 || transfers.length === 0) return { reason: "missing_mainnet_transfer" };
  const [{ from, amount }, ...more] = transfers as [(typeof transfers)[0], ...typeof transfers];
  if (more.length > 0 || !(from < message.numRequiredSignatures)) return { reason: "unexpected_transaction_contents" };
  return { payer: keys[from]!, amount, destination };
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

function readUint(data: Uint8Array, offset: number, length: number): bigint {
  let value = 0n;
  for (let i = length - 1; i >= 0; i -= 1) value = (value << 8n) | BigInt(data[offset + i]!);
  return value;
}

/**
 * Checks a finalized transaction from an RPC server against an authorization and a price. The balances
 * have to agree with the transfer, so money that is sent and taken back doesn't count.
 */
export function checkBridgeTransaction(
  signature: string,
  { transaction, meta }: MainnetTransaction,
  expected: { payTo: string; asset: string; authorizationHash: string; minimum: bigint },
): { payer: string; amount: bigint } | Refusal {
  if (transaction.signatures[0] !== signature || !meta) return { reason: "invalid_payload" };
  if (meta.err !== null) return { reason: "transaction_failed" };
  const { accountKeys, header, instructions } = transaction.message;
  const loaded = meta.loadedAddresses;
  const found = findBridgeTransfer(
    {
      numRequiredSignatures: header.numRequiredSignatures,
      accountKeys: [...accountKeys, ...(loaded?.writable ?? []), ...(loaded?.readonly ?? [])],
      instructions: instructions.map((item) => ({ ...item, data: base58Decode(item.data) })),
    },
    expected,
  );
  if ("reason" in found) return found;
  const { payer, amount, destination } = found;
  const received =
    expected.asset === ASSET_USDC
      ? tokenBalance(meta.postTokenBalances, destination, expected.payTo) - tokenBalance(meta.preTokenBalances, destination)
      : BigInt(meta.postBalances[destination]!) - BigInt(meta.preBalances[destination]!);
  if (amount < expected.minimum || received < expected.minimum) return { reason: "insufficient_amount" };
  return { payer, amount };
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
      signed.set(ed25519.sign(transaction.subarray(65), seed), 1);
      return signed;
    },
  };
}
