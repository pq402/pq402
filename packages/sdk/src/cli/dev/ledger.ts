import {
  AIRDROP_LAMPORTS_MAX,
  base58Decode,
  base58Encode,
  base64ToBytes,
  bytesToBase64,
  bytesToHex,
  computeTransactionId,
  EdgenetRpc,
  findSystemTransfer,
  MAX_TX_V2_BYTES,
  parseTransactionV2,
  randomBytes,
  requiredFeeLamports,
  RpcError,
  SCHEME_ML_DSA_44,
  transactionIndexKey,
  verifyTypedSignature,
  type ParsedTransactionV2,
} from "../../index.js";

const SLOT_MS = 400;
/** How many slots a blockhash stays usable, as on Solana: about a minute. */
const BLOCKHASH_SLOTS = 150;
/** Limits on compute units and account data. PQ402 always sets these two and nothing else. */
const SUPPORTED_CONFIG = 0x0c;
const MAX_BLOCKHASHES = 10_000;
const MAX_HISTORY = 1_000;
const MAX_ACCOUNTS = 100_000;

const INVALID_PARAMS = -32602;
const METHOD_NOT_FOUND = -32601;
const SIGNATURE_FAILURE = -32003;
const PREFLIGHT_FAILURE = -32002;
const UNSUPPORTED_VERSION = -32015;

interface Entry {
  slot: number;
  /** The last slot in which the same transaction could be sent again. */
  lastValidSlot: number;
  /** Null for an airdrop, which on Solana is a legacy transaction. */
  sent: { wire: Uint8Array; fee: number } | null;
}

const invalid = (message: string) => new RpcError(message, INVALID_PARAMS);
const refused = (reason: string) => new RpcError(`Transaction simulation failed: ${reason}`, PREFLIGHT_FAILURE);

/**
 * A chain in memory, for `pq402 dev`. It checks transactions with the code that checks real ones,
 * and applies System transfers to its own balances. It has no consensus, rent, compute metering or
 * other programs, and a transaction counts as confirmed at once.
 *
 * `call` never waits, so each transaction is checked and applied in one step.
 */
export class LocalLedger extends EdgenetRpc {
  private readonly now: () => number;
  private readonly startedAt: number;
  private readonly balances = new Map<string, bigint>();
  private readonly history = new Map<string, Entry>();
  /** Each blockhash and its last valid slot, oldest first. */
  private readonly blockhashes = new Map<string, number>();

  constructor(options: { url: string; now?: () => number }) {
    super({ url: options.url });
    this.now = options.now ?? Date.now;
    this.startedAt = this.now();
  }

  override async call<T>(method: string, params: unknown[] = []): Promise<T> {
    return this.answer(method, params) as T;
  }

  private answer(method: string, params: unknown[]): unknown {
    const context = { slot: this.slot() };
    switch (method) {
      case "getHealth":
        return "ok";
      case "getVersion":
        return { "solana-core": "local-sim", "feature-set": 0 };
      case "getSlot":
        return context.slot;
      case "getBlockTime":
        return Math.floor((this.startedAt + Number(params[0]) * SLOT_MS) / 1000);
      case "getLatestBlockhash":
        return { context, value: this.latestBlockhash() };
      case "getBalance": {
        const balance = this.balanceOf(readAddress(params[0]));
        return { context, value: balance <= Number.MAX_SAFE_INTEGER ? Number(balance) : String(balance) };
      }
      case "requestAirdrop":
        return this.airdrop(readAddress(params[0]), params[1]);
      case "sendTransaction":
        return this.send(params[0], params[1]);
      case "getSignatureStatuses": {
        if (!Array.isArray(params[0]) || params[0].length > 256) throw invalid("Expected up to 256 transaction IDs");
        return { context, value: params[0].map((id) => this.status(readId(id))) };
      }
      case "getTransaction":
        return this.transaction(readId(params[0]), params[1]);
      default:
        throw new RpcError("Method not found", METHOD_NOT_FOUND);
    }
  }

  private slot(): number {
    return Math.floor((this.now() - this.startedAt) / SLOT_MS);
  }

  private balanceOf(address: string): bigint {
    return this.balances.get(address) ?? 0n;
  }

  /**
   * Always a new one, where Solana has one for each slot. The same payment with the same blockhash
   * is the same transaction, so this lets a wallet pay the same price again at once.
   */
  private latestBlockhash(): { blockhash: string; lastValidBlockHeight: number } {
    const [oldest] = this.blockhashes.keys();
    if (oldest && this.blockhashes.size >= MAX_BLOCKHASHES) this.blockhashes.delete(oldest);
    // Random, so a payment signed for this ledger is worthless on any other, and the reverse.
    const blockhash = base58Encode(randomBytes(32));
    const lastValidBlockHeight = this.slot() + BLOCKHASH_SLOTS;
    this.blockhashes.set(blockhash, lastValidBlockHeight);
    return { blockhash, lastValidBlockHeight };
  }

  private airdrop(address: string, lamports: unknown): string {
    if (!Number.isInteger(lamports) || Number(lamports) < 1 || Number(lamports) > AIRDROP_LAMPORTS_MAX) {
      throw invalid(`lamports must be an integer between 1 and ${AIRDROP_LAMPORTS_MAX}`);
    }
    this.write(new Map([[address, this.balanceOf(address) + BigInt(Number(lamports))]]));
    const signature = base58Encode(randomBytes(64));
    this.record(signature, { slot: this.slot(), lastValidSlot: -1, sent: null });
    return signature;
  }

  private send(data: unknown, options: unknown): string {
    if (typeof data !== "string" || (options as { encoding?: unknown } | null | undefined)?.encoding !== "base64") {
      throw invalid("Expected a transaction with encoding base64");
    }
    const wire = base64ToBytes(data);
    if (wire.length > MAX_TX_V2_BYTES) throw invalid(`Transaction is ${wire.length} bytes; the limit is ${MAX_TX_V2_BYTES}`);
    let parsed: ParsedTransactionV2;
    try {
      parsed = parseTransactionV2(wire);
    } catch (error) {
      throw invalid(`failed to deserialize transaction: ${(error as Error).message}`);
    }
    parsed.signatures.forEach(({ scheme }, index) => {
      if (scheme !== SCHEME_ML_DSA_44) throw new RpcError(`Signer ${index} uses Ed25519. Only ML-DSA-44 is accepted`, SIGNATURE_FAILURE);
      if (!verifyTypedSignature(parsed, index)) {
        throw new RpcError(`Transaction signature verification failure: signer ${index}`, SIGNATURE_FAILURE);
      }
    });

    const id = computeTransactionId(wire);
    if (this.history.has(id)) throw refused("This transaction has already been processed");
    const lastValidSlot = this.blockhashes.get(base58Encode(parsed.lifetimeSpecifier)) ?? -1;
    if (lastValidSlot < this.slot()) throw refused("Blockhash not found");

    const fee = requiredFeeLamports(parsed.signatures.length);
    this.write(this.execute(parsed, fee));
    this.record(id, { slot: this.slot(), lastValidSlot, sent: { wire, fee: Number(fee) } });
    return id;
  }

  /** The balances after the fee and every transfer. Throws, changing nothing, if any part can't be done. */
  private execute(parsed: ParsedTransactionV2, fee: bigint): Map<string, bigint> {
    if (parsed.configMask !== SUPPORTED_CONFIG) {
      throw refused("The simulator supports only the compute-unit and account-data limits");
    }
    const { numRequiredSignatures: signers, addresses } = parsed;
    const writable = (index: number) =>
      index < signers
        ? index < signers - parsed.numReadonlySignedAccounts
        : index < addresses.length - parsed.numReadonlyUnsignedAccounts;
    const names = addresses.map(base58Encode);
    const next = new Map<string, bigint>();
    const add = (index: number, lamports: bigint) => {
      const name = names[index]!;
      const balance = next.get(name) ?? this.balanceOf(name);
      if (balance + lamports < 0n) {
        throw refused(`Insufficient funds: ${name} has ${balance} lamports and needs ${-lamports}`);
      }
      next.set(name, balance + lamports);
    };

    add(0, -fee);
    for (const instruction of parsed.instructions) {
      const transfer = findSystemTransfer({ ...parsed, instructions: [instruction] });
      if (!transfer) throw refused("The simulator runs only System transfers");
      const { fromIndex, toIndex, lamports } = transfer;
      if (fromIndex >= signers) throw refused("The sender of a transfer must sign");
      if (!writable(fromIndex) || !writable(toIndex)) throw refused("A transfer changes a read-only account");
      add(fromIndex, -lamports);
      add(toIndex, lamports);
    }
    return next;
  }

  private write(changes: Map<string, bigint>): void {
    if (this.balances.size + changes.size > MAX_ACCOUNTS) throw refused("The simulator is full. Restart it");
    for (const [address, balance] of changes) {
      if (balance > 0n) this.balances.set(address, balance);
      else this.balances.delete(address);
    }
  }

  private record(id: string, entry: Entry): void {
    this.history.set(id, entry);
    // One that could still be sent again has to stay, or it could be paid with twice.
    for (const [old, { lastValidSlot }] of this.history) {
      if (this.history.size <= MAX_HISTORY) break;
      if (lastValidSlot < entry.slot) this.history.delete(old);
    }
  }

  private status(id: string): object | null {
    const entry = this.history.get(id);
    return entry ? { slot: entry.slot, confirmations: null, err: null, confirmationStatus: "finalized" } : null;
  }

  /** Always answers in base64, whatever encoding is asked for. */
  private transaction(id: string, options: unknown): object | null {
    const entry = this.history.get(id);
    if (!entry?.sent) return null;
    if ((options as { maxSupportedTransactionVersion?: unknown } | undefined)?.maxSupportedTransactionVersion !== 2) {
      throw new RpcError("Transaction version (2) is not supported by the requesting client", UNSUPPORTED_VERSION);
    }
    return {
      slot: entry.slot,
      blockTime: Math.floor((this.startedAt + entry.slot * SLOT_MS) / 1000),
      version: 2,
      transaction: [bytesToBase64(entry.sent.wire), "base64"],
      meta: { err: null, fee: entry.sent.fee },
    };
  }
}

function decode(value: unknown, maxLength: number): Uint8Array {
  // The length is checked first because decoding a long string is slow.
  if (typeof value !== "string" || value.length > maxLength) return new Uint8Array();
  try {
    return base58Decode(value);
  } catch {
    return new Uint8Array();
  }
}

function readAddress(value: unknown): string {
  if (decode(value, 44).length !== 32) throw invalid("Not a Solana address");
  return value as string;
}

/** Transaction IDs come as hex or as an index key. Airdrops have an ordinary base58 signature. */
function readId(value: unknown): string {
  if (typeof value === "string" && /^[0-9a-f]{64}$/i.test(value)) return value.toLowerCase();
  const bytes = decode(value, 88);
  if (bytes.length !== 64) throw invalid("Not a transaction ID");
  const id = bytesToHex(bytes.subarray(0, 32));
  return transactionIndexKey(id) === value ? id : (value as string);
}
