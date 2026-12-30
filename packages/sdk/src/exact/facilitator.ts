import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import {
  base58Decode,
  base58Encode,
  base64ToBytes,
  bytesToBase64,
  bytesToHex,
  EdgenetRpc,
  equalBytes,
  MemoryPaymentStore,
  type ExactSettler,
  type FacilitatorRequest,
  type PaymentRequirements,
  type SettlementStore,
  type SettleResult,
  type SupportedKind,
  type VerifyResult,
} from "../index.js";
import { readUint, utf8ToBytes } from "../bytes.js";
import { isObject } from "../checks.js";
import {
  COMPUTE_BUDGET,
  EXACT_USDC,
  ExactFormatError,
  isAddress,
  isPq402Memo,
  LIGHTHOUSE,
  MAX_BYTES,
  MAX_MEMO_BYTES,
  MEMO,
  NETWORK_SOLANA_MAINNET,
  parseExactTransaction,
  TOKEN_PROGRAMS,
  tokenAccount,
  TRANSFER_CHECKED,
  type ExactInstruction,
  type ExactNetwork,
  type ExactTransaction,
} from "./transaction.js";

/** Far past the life of a blockhash, after which the transaction can't land. */
const RECORD_TTL_SECONDS = 86_400;
/** How many blocks a blockhash lasts, and some more for servers that lag behind each other. */
const BLOCKHASH_BLOCKS = 150 + 32;
const SIGNATURE_FEE = 5_000n;
const FAILED = "invalid_exact_svm_transaction_failed";
const SIMULATION_FAILED = "invalid_exact_svm_transaction_simulation_failed";
const READY_CACHE_MS = 15_000;
/** Below this, the fee payer can't pay a fee and keep the balance that Solana requires of an account. */
const MIN_FEE_PAYER_LAMPORTS = 1_000_000n;
/** The spec's own ceilings. A higher setting here would be against it. */
const SPEC_MAX_UNITS = 400_000;
const SPEC_MAX_PRICE = 5_000_000;

export interface ExactFacilitatorOptions {
  network: ExactNetwork;
  /** The Ed25519 secret key that pays the network fees: 32 bytes, or the 64 that Solana tools export. Keep little SOL on it. */
  feePayer: Uint8Array;
  /** Your own RPC server for this network. */
  rpcUrl: string;
  /**
   * Records each payment before it is sent. Required on Mainnet, where every instance that settles has to share it and it has to
   * outlive a restart, such as `RedisRestPaymentStore`.
   */
  store?: SettlementStore;
  /** The token mints to accept, each with the smallest payment to pay a fee for. Required on Mainnet. On devnet, any amount of USDC. */
  assets?: Record<string, bigint>;
  /**
   * The most to spend on network fees in each window, a day unless `perSeconds` is set, over all instances that share the store.
   * Required on Mainnet. Nothing else limits the total, not even `payTo`: anyone can pay an allowed seller tiny amounts.
   */
  feeBudget?: { lamports: bigint; perSeconds?: number };
  /** The only wallets whose sales you pay the fees for. Without it, anyone can have you pay for theirs. */
  payTo?: string[];
  /** The most compute units of one payment. Defaults to 200,000. */
  maxComputeUnits?: number;
  /** The highest priority fee, in millionths of a lamport for each compute unit. Defaults to 50,000. */
  maxComputeUnitPrice?: number;
  /** How long to wait for a payment to be confirmed. Defaults to 30 seconds. */
  confirmTimeoutMs?: number;
  fetch?: typeof fetch;
}

/** `fee` is the most that the network can charge for it. */
type Checked = { payer: string; id: string; message: Uint8Array; wire: Uint8Array; tokenProgram: string; fee: bigint };
/** The record of a payment. "delivered": one caller was told that it settled. "void": it can never move money. */
interface Entry {
  state: "pending" | "delivered" | "void";
  /** Past this finalized block height, the transaction can't land. */
  until: number;
  /** The hash of the `attempt` that was told. */
  attempt?: string;
}
type Held = { text: string; entry: Entry };
type Fail = (errorReason: string, errorMessage?: string, transaction?: string) => SettleResult;

const PREFIX = "invalid_exact_svm_payload_";
const LAYOUT = `${PREFIX}transaction_instructions_`;

class Refused extends Error {
  readonly reason: string;
  readonly payer: string | undefined;
  constructor(reason: string, message?: string, payer?: string) {
    super(message ?? reason);
    this.reason = reason;
    this.payer = payer;
  }
}

/**
 * Settles standard x402 `exact` payments on Solana, whose transactions any x402 client can make. The buyer signs a token
 * transfer straight to the seller, and this adds the signature that pays the network fee. It never holds the money.
 *
 * These payments are signed with Ed25519 alone. They have no ML-DSA authorization and get no PQ402 receipt.
 */
export class ExactFacilitator implements ExactSettler {
  readonly network: ExactNetwork;
  /** The address that pays the network fees. */
  readonly feePayer: string;
  private readonly secret: Uint8Array;
  private readonly rpc: EdgenetRpc;
  private readonly store: SettlementStore;
  private readonly feeBudget: { lamports: bigint; perSeconds?: number } | null;
  private readonly assets: Map<string, bigint>;
  private readonly payTo: string[] | null;
  private readonly maxUnits: number;
  private readonly maxPrice: number;
  private readonly confirmTimeoutMs: number;
  private genesis: Promise<void> | null = null;
  private ready: { at: number; result: Promise<boolean> } | null = null;
  private readonly mints = new Map<string, Promise<string>>();

  constructor(options: ExactFacilitatorOptions) {
    const { network, feePayer, assets, payTo, store, maxComputeUnits = 200_000, maxComputeUnitPrice = 50_000 } = options;
    if (!Object.hasOwn(EXACT_USDC, network)) throw new Error(`Unknown network ${String(network)}`);
    if (network === NETWORK_SOLANA_MAINNET) {
      if (!store || store instanceof MemoryPaymentStore) {
        throw new Error("Standard payments on Mainnet need a payment store that every instance shares and that outlives a restart, such as RedisRestPaymentStore");
      }
      if (!assets) throw new Error("Standard payments on Mainnet need assets, with the smallest payment of each");
      if (!options.feeBudget) throw new Error("Standard payments on Mainnet need a feeBudget");
    }
    if (store && (["readRecord", "replaceRecord"] as const).some((name) => typeof store[name] !== "function")) {
      throw new Error("The payment store has to keep settlement records, as SettlementStore says");
    }
    if (!options.rpcUrl) throw new Error("Standard payments need the rpcUrl of your own Solana RPC server");
    if (feePayer.length !== 32 && feePayer.length !== 64) throw new Error("An Ed25519 secret key has 32 or 64 bytes");
    this.secret = feePayer.slice(0, 32);
    const publicKey = ed25519.getPublicKey(this.secret);
    if (feePayer.length === 64 && !equalBytes(feePayer.subarray(32), publicKey)) throw new Error("The two halves of the secret key don't match");
    this.network = network;
    this.feePayer = base58Encode(publicKey);
    this.assets = new Map(Object.entries(assets ?? { [EXACT_USDC[network]]: 1n }));
    if (this.assets.size === 0 || ![...this.assets].every(([mint, least]) => isAddress(mint) && typeof least === "bigint" && least > 0n)) {
      throw new Error("assets must be token mint addresses, each with its smallest payment as a bigint above zero");
    }
    const { feeBudget } = options;
    if (feeBudget && (typeof feeBudget.lamports !== "bigint" || feeBudget.lamports < 1n || !inRange(feeBudget.perSeconds ?? 1, 31_536_000))) {
      throw new Error("feeBudget needs lamports as a bigint above zero, and perSeconds of at most a year");
    }
    this.feeBudget = feeBudget ? { ...feeBudget } : null;
    this.payTo = payTo ? [...payTo] : null;
    if (this.payTo && (this.payTo.length === 0 || !this.payTo.every(isAddress))) throw new Error("payTo must be wallet addresses");
    if (this.payTo?.includes(this.feePayer)) throw new Error("The fee payer can't be a seller");
    if (!inRange(maxComputeUnits, SPEC_MAX_UNITS)) throw new Error(`maxComputeUnits must be a whole number up to ${SPEC_MAX_UNITS}`);
    if (!inRange(maxComputeUnitPrice, SPEC_MAX_PRICE)) throw new Error(`maxComputeUnitPrice must be a whole number up to ${SPEC_MAX_PRICE}`);
    this.maxUnits = maxComputeUnits;
    this.maxPrice = maxComputeUnitPrice;
    this.confirmTimeoutMs = options.confirmTimeoutMs ?? 30_000;
    this.rpc = new EdgenetRpc({ url: options.rpcUrl, fetch: options.fetch });
    this.store = store ?? new MemoryPaymentStore();
  }

  supported(): SupportedKind {
    return { x402Version: 2, scheme: "exact", network: this.network, extra: { feePayer: this.feePayer, transactionVersions: [0], attempts: true } };
  }

  /** Whether the RPC server is on this network and the fee payer can pay. Cached for 15 seconds. */
  isReady(): Promise<boolean> {
    if (!this.ready || Date.now() - this.ready.at > READY_CACHE_MS) {
      const result = this.assertNetwork()
        .then(() => this.rpc.getBalance(this.feePayer))
        .then((balance) => balance >= MIN_FEE_PAYER_LAMPORTS, () => false);
      this.ready = { at: Date.now(), result };
    }
    return this.ready.result;
  }

  async verify(request: FacilitatorRequest): Promise<VerifyResult> {
    try {
      const checked = this.checkOffline(request);
      const held = (await this.look(checked.id)) ?? (await this.checkNew(checked, request.paymentRequirements));
      if (held?.entry.state === "delivered") throw new Refused("duplicate_settlement", undefined, checked.payer);
      if (held?.entry.state === "void") throw new Refused(FAILED, undefined, checked.payer);
      return { isValid: true, payer: checked.payer, ...(held && { extra: { settlement: "pending" } }) };
    } catch (error) {
      const { reason, message, payer } = asRefusal(error);
      return { isValid: false, invalidReason: reason, invalidMessage: message, ...(payer && { payer }) };
    }
  }

  /**
   * Checks everything itself, because with the payment flow `upfront` nobody has to call `verify` first. Reports a payment as
   * settled once. Only the `attempt` that got that answer gets it again, so a seller can ask again after a lost answer.
   */
  async settle(request: FacilitatorRequest): Promise<SettleResult> {
    const terms = request?.paymentRequirements;
    let checked: Checked | undefined;
    const fail: Fail = (errorReason, errorMessage, transaction = "") => ({
      success: false,
      errorReason,
      ...(errorMessage && { errorMessage }),
      ...(checked && { payer: checked.payer }),
      transaction,
      network: this.network,
    });
    try {
      checked = this.checkOffline(request);
      const held = (await this.look(checked.id)) ?? (await this.checkNew(checked, terms));
      if (held) return await this.finish(checked, held, request, fail, false);
    } catch (error) {
      const { reason, message } = asRefusal(error);
      return fail(reason, message, checked && reason === "duplicate_settlement" ? this.sign(checked) : "");
    }

    let until: number;
    try {
      // The simulation knew the blockhash, so it is at most this many blocks from its end.
      until = (await this.rpc.call<number>("getBlockHeight", [{ commitment: "confirmed" }])) + BLOCKHASH_BLOCKS;
      if (!Number.isSafeInteger(until)) throw new Error("Not a block height");
    } catch {
      return fail("solana_unavailable");
    }
    const { id, fee } = checked;
    const text = JSON.stringify({ state: "pending", until } satisfies Entry);
    try {
      if (!(await this.addFees(fee))) return fail("fee_budget_exhausted", "The facilitator's budget for network fees is used up for now. Nothing was sent");
      // Before anything is sent, and in one step: of several requests at once only one goes on, and a crash leaves this behind.
      if (!(await this.store.replaceRecord(id, null, text, RECORD_TTL_SECONDS))) {
        await this.addFees(-fee).catch(() => undefined);
        const other = await this.look(id);
        return other ? await this.finish(checked, other, request, fail, false) : fail("payment_store_unavailable");
      }
    } catch {
      return fail("payment_store_unavailable");
    }
    return this.finish(checked, { text, entry: { state: "pending", until } }, request, fail, true);
  }

  /** Learns what became of a recorded payment, sends it if that is still open, and lets one caller have the success. */
  private async finish(checked: Checked, { text, entry }: Held, request: FacilitatorRequest, fail: Fail, isNew: boolean): Promise<SettleResult> {
    const { id, payer, wire } = checked;
    const signature = this.sign(checked);
    const attempt = typeof request.attempt === "string" ? bytesToHex(sha256(utf8ToBytes(request.attempt))) : undefined;
    const success: SettleResult = { success: true, payer, transaction: signature, network: this.network, amount: request.paymentRequirements.amount };
    if (entry.state === "delivered") return attempt !== undefined && attempt === entry.attempt ? success : fail("duplicate_settlement", undefined, signature);
    // No money moved, so there is no transaction to look up.
    if (entry.state === "void") return fail(FAILED, `Nothing was paid. Transaction ${signature}`);

    let outcome = isNew ? "unknown" : await this.statusOf(signature);
    if (outcome === "unknown" && (isNew || !(await this.isExpired(entry, signature)))) {
      wire.set(base58Decode(signature), 1);
      // Whatever the answer, a server in between may have passed it on, so only the chain can say. Sending it again changes nothing.
      await this.rpc.sendTransaction(wire).catch(() => undefined);
      outcome = await this.waitFor(signature);
    }
    if (outcome === "unknown" && (await this.isExpired(entry, signature))) outcome = "failed";
    const pending = () => fail("settlement_pending", "The payment was sent and isn't confirmed yet. Send the same request again to ask", signature);
    if (outcome === "unknown") return pending();
    const next: Entry = outcome === "confirmed" ? { state: "delivered", until: entry.until, ...(attempt && { attempt }) } : { state: "void", until: entry.until };
    try {
      if (await this.store.replaceRecord(id, text, JSON.stringify(next), RECORD_TTL_SECONDS)) {
        return outcome === "confirmed" ? success : fail(FAILED, `Nothing was paid. Transaction ${signature}`);
      }
      const other = await this.look(id);
      return other && other.entry.state !== "pending" ? await this.finish(checked, other, request, fail, false) : pending();
    } catch {
      return pending();
    }
  }

  /** The fee payer's signature, which is also the transaction's ID. Always the same for the same message. */
  private sign({ message }: Checked): string {
    return base58Encode(ed25519.sign(message, this.secret));
  }

  private async look(id: string): Promise<Held | null> {
    try {
      const text = await this.store.readRecord(id);
      return text === null ? null : { text, entry: JSON.parse(text) as Entry };
    } catch {
      throw new Refused("payment_store_unavailable");
    }
  }

  /** Whether the chain would take a payment that has no record. Returns the record if another request made one in the meantime. */
  private async checkNew(checked: Checked, terms: PaymentRequirements): Promise<Held | null> {
    try {
      await this.checkOnChain(checked, terms);
      return null;
    } catch (error) {
      const other = await this.look(checked.id);
      if (other) return other;
      if (!(error instanceof Refused) || error.reason !== SIMULATION_FAILED) throw error;
      // It also fails if the payment is on the chain already, under a record that this store has lost.
      const status = await this.rpc.getSignatureStatus(this.sign(checked)).catch(() => {
        throw new Refused("solana_unavailable", undefined, checked.payer);
      });
      if (status?.err) throw new Refused(FAILED, undefined, checked.payer);
      if (status || error.message.includes("AlreadyProcessed")) throw new Refused("duplicate_settlement", undefined, checked.payer);
      throw error;
    }
  }

  /** Adds to what this window's payments may cost, or returns false if that is too much. Throws if the store can't say. */
  private async addFees(lamports: bigint): Promise<boolean> {
    if (!this.feeBudget) return true;
    const { lamports: most, perSeconds = 86_400 } = this.feeBudget;
    const key = `exact-fees:${this.network}:${this.feePayer}:${Math.floor(Date.now() / 1000 / perSeconds)}`;
    for (let tries = 0; tries < 30; tries += 1) {
      const text = await this.store.readRecord(key);
      const spent = BigInt(text ?? 0) + lamports;
      if (lamports > 0n && spent > most) return false;
      if (await this.store.replaceRecord(key, text, String(spent < 0n ? 0n : spent), 2 * perSeconds)) return true;
      // Others are writing it too.
      await new Promise((resolve) => setTimeout(resolve, Math.random() * 20 * (tries + 1)));
    }
    throw new Error("The payment store is too busy");
  }

  private async statusOf(signature: string): Promise<"confirmed" | "failed" | "unknown"> {
    const status = await this.rpc.getSignatureStatus(signature).catch(() => null);
    if (status?.confirmationStatus !== "confirmed" && status?.confirmationStatus !== "finalized") return "unknown";
    return status.err ? "failed" : "confirmed";
  }

  private async waitFor(signature: string): Promise<"confirmed" | "failed" | "unknown"> {
    const deadline = Date.now() + this.confirmTimeoutMs;
    for (let delay = 250; ; delay = 1_000) {
      const outcome = await this.statusOf(signature);
      if (outcome !== "unknown" || Date.now() + delay > deadline) return outcome;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }

  /** Whether the transaction can't land any more: its blockhash is too old for every finalized block to come, and nobody has seen it. */
  private async isExpired({ until }: Entry, signature: string): Promise<boolean> {
    try {
      const height = await this.rpc.call<number>("getBlockHeight", [{ commitment: "finalized" }]);
      // Only then the signature, because it could have landed just before.
      return height > until && (await this.rpc.getSignatureStatus(signature)) === null;
    } catch {
      return false;
    }
  }

  /** What the request itself shows. Nothing here asks the network, so junk costs little. */
  private checkOffline(request: FacilitatorRequest): Checked {
    const { paymentPayload: payment, paymentRequirements: terms } = request;
    if (!isObject(payment) || !isObject(terms) || !isObject(payment.accepted)) throw new Refused("invalid_payload");
    if (request.x402Version !== 2 || payment.x402Version !== 2) throw new Refused("invalid_x402_version");
    const { accepted } = payment;
    if (terms.scheme !== "exact" || accepted.scheme !== "exact") throw new Refused("invalid_exact_svm_unsupported_scheme");
    if (terms.network !== this.network || accepted.network !== this.network) throw new Refused("invalid_exact_svm_network_mismatch");
    for (const name of ["amount", "asset", "payTo"] as const) {
      if (accepted[name] !== terms[name]) throw new Refused("invalid_payment_requirements", `The payment accepts another ${name}`);
    }
    const { amount, asset, payTo } = terms;
    if (typeof amount !== "string" || !/^[1-9][0-9]{0,19}$/.test(amount)) throw new Refused("invalid_payment_requirements", "amount must be a positive whole number as a string");
    if (!isAddress(payTo)) throw new Refused("invalid_payment_requirements", "payTo must be a Solana address");
    const least = this.assets.get(asset);
    if (least === undefined) throw new Refused("invalid_payment_requirements", "This facilitator doesn't take this asset");
    if (BigInt(amount) < least) throw new Refused("amount_below_minimum", `This facilitator settles payments from ${least} of the token's smallest unit`);
    if (this.payTo && !this.payTo.includes(payTo)) throw new Refused("pay_to_not_allowed", "This facilitator doesn't pay the fees for this seller");
    const extra = isObject(terms.extra) ? terms.extra : {};
    if (typeof extra.feePayer !== "string") throw new Refused("invalid_exact_svm_payload_missing_fee_payer");
    if (extra.feePayer !== this.feePayer) throw new Refused("invalid_exact_svm_fee_payer_not_managed_by_facilitator");
    if (payTo === this.feePayer) throw new Refused("invalid_payment_requirements", "The fee payer can't be a seller");
    this.checkUnsupported(extra);

    const { transaction } = (payment.payload ?? {}) as { transaction?: unknown };
    // Four characters of base64 stand for three bytes.
    if (typeof transaction !== "string" || transaction.length > Math.ceil(MAX_BYTES / 3) * 4) {
      throw new Refused(typeof transaction === "string" ? `${PREFIX}transaction_size_exceeded` : `${PREFIX}transaction_could_not_be_decoded`);
    }
    // A copy, because the fee payer's signature is written into it.
    const wire = base64ToBytes(transaction).slice();
    const parsed = parseExactTransaction(wire);
    const [first, payer] = parsed.accountKeys;
    if (first !== this.feePayer) throw new Refused("invalid_exact_svm_fee_payer_mismatch");
    if (parsed.signatures.length !== 2) throw new Refused(`${PREFIX}excessive_signers`, "The only signers can be the fee payer and the buyer");
    // Strict, so that no signature passes here that Solana refuses.
    if (!isValidSignature(parsed.signatures[1]!, parsed.message, base58Decode(payer!))) throw new Refused(`${PREFIX}signature_invalid`, undefined, payer);
    const { tokenProgram, fee } = this.checkInstructions(parsed, payer!, terms, extra.memo);
    return {
      payer: payer!,
      // The signatures aren't part of it, so the same transfer can't come back in another form.
      id: `exact:${bytesToHex(sha256(parsed.message))}`,
      message: parsed.message,
      wire,
      tokenProgram,
      fee,
    };
  }

  /** What the scheme allows a facilitator to leave out. The spec says to refuse it rather than to ignore it. */
  private checkUnsupported({ splits, ataCreationRequired, paymentFlow = "authorization", assetTransferMethod }: Record<string, unknown>): void {
    if (splits !== undefined && !Array.isArray(splits)) throw new Refused("invalid_exact_svm_splits_invalid");
    if (splits !== undefined && (splits as unknown[]).length > 0) throw new Refused("split_count_exceeded");
    if (ataCreationRequired !== undefined && ataCreationRequired !== false) throw new Refused("split_ata_creation_not_authorized");
    if (paymentFlow !== "authorization" && paymentFlow !== "upfront") throw new Refused("invalid_payment_requirements", "Unsupported payment flow");
    if (assetTransferMethod !== undefined) throw new Refused("invalid_payment_requirements", "Unsupported asset transfer method");
  }

  /** The fixed layout of the spec, section 3.1. Returns the token program and the highest fee. */
  private checkInstructions(parsed: ExactTransaction, payer: string, terms: PaymentRequirements, expectedMemo: unknown): { tokenProgram: string; fee: bigint } {
    const no = (reason: string, message?: string) => new Refused(reason, message, payer);
    for (const { program, accounts, data } of parsed.instructions) {
      // First, and for every instruction. Whatever a program does, it can't touch the money of an account that it isn't given.
      if (program === this.feePayer || accounts.includes(this.feePayer)) throw no(`${PREFIX}transaction_fee_payer_transferring_funds`);
      // The two variants below these write to accounts instead of checking them.
      if (program === LIGHTHOUSE && !(data[0]! >= 2 && data[0]! <= 17)) throw no(`${PREFIX}invalid_lighthouse_instruction`);
    }
    const [limit, price, transfer, ...memos] = parsed.instructions.filter(({ program }) => program !== LIGHTHOUSE);
    const isTransfer = (item?: ExactInstruction) => item !== undefined && TOKEN_PROGRAMS.includes(item.program) && item.data[0] === TRANSFER_CHECKED;
    const known = (item: ExactInstruction) => item.program === COMPUTE_BUDGET || item.program === MEMO || isTransfer(item);
    if (![limit, price, transfer, ...memos].every((item) => !item || known(item))) throw no(`${PREFIX}unknown_instruction`);
    if (!parsed.instructions.some(isTransfer)) throw no(`${PREFIX}no_transfer_instruction`);
    if (limit!.program !== COMPUTE_BUDGET || limit!.data[0] !== 2 || limit!.data.length !== 5) throw no(`${LAYOUT}compute_limit_instruction`);
    if (price?.program !== COMPUTE_BUDGET || price.data[0] !== 3 || price.data.length !== 9) throw no(`${LAYOUT}compute_price_instruction`);
    if (!isTransfer(transfer) || memos.some(({ program }) => program !== MEMO)) throw no(`${LAYOUT}order`);
    if (readUint(limit!.data, 1, 4) > BigInt(this.maxUnits)) throw no(`${LAYOUT}compute_limit_instruction_too_high`);
    if (readUint(price.data, 1, 8) > BigInt(this.maxPrice)) throw no(`${LAYOUT}compute_price_instruction_too_high`);

    const { program, accounts, data } = transfer!;
    const [source, mint, destination, authority] = accounts;
    // More accounts would mean a multisig or a transfer hook, whose effect isn't known here.
    if (accounts.length !== 4 || data.length !== 10 || authority !== payer) throw no(`${PREFIX}no_transfer_instruction`, "The transfer must be a plain one by the buyer");
    // Even if its owner once let the buyer spend from it.
    if (source === tokenAccount(this.feePayer, mint!, program)) throw no(`${PREFIX}transaction_fee_payer_transferring_funds`);
    if (mint !== terms.asset) throw no(`${PREFIX}mint_mismatch`);
    if (destination !== tokenAccount(terms.payTo, terms.asset, program)) throw no(`${PREFIX}recipient_mismatch`);
    if (readUint(data, 1, 8) !== BigInt(terms.amount)) throw no(`${PREFIX}amount_mismatch`);

    if (memos.some(isPq402Memo)) {
      // Bridge Mode takes a transfer with such a memo as its own, so the same money would count twice.
      throw no(`${PREFIX}memo_mismatch`, "The memo belongs to PQ402's Bridge Mode");
    }
    if (expectedMemo !== undefined) {
      if (typeof expectedMemo !== "string" || utf8ToBytes(expectedMemo).length > MAX_MEMO_BYTES) throw no("invalid_payment_requirements", "extra.memo must be a text of at most 256 bytes");
      if (memos.length !== 1) throw no(`${PREFIX}memo_count`);
      if (!equalBytes(memos[0]!.data, utf8ToBytes(expectedMemo))) throw no(`${PREFIX}memo_mismatch`);
    }
    // Solana rounds the priority fee up.
    const priority = (readUint(limit!.data, 1, 4) * readUint(price.data, 1, 8) + 999_999n) / 1_000_000n;
    return { tokenProgram: program, fee: 2n * SIGNATURE_FEE + priority };
  }

  private async checkOnChain({ payer, wire, tokenProgram }: Checked, { asset, payTo }: PaymentRequirements): Promise<void> {
    const no = (reason: string, message?: string) => new Refused(reason, message, payer);
    let mintProgram: string;
    let destination: unknown;
    let simulated: { value: { err: unknown } };
    try {
      await this.assertNetwork();
      mintProgram = await this.mintProgram(asset);
      if (mintProgram !== tokenProgram) throw no(`${PREFIX}mint_mismatch`, "The transfer uses another token program than the mint");
      const account = await this.rpc.call<{ value: unknown }>("getAccountInfo", [tokenAccount(payTo, asset, tokenProgram), { encoding: "base64", commitment: "confirmed" }]);
      destination = account.value;
      if (!destination) throw no("invalid_exact_svm_recipient_ata_missing", "The seller has no account for this token yet");
      // The fee payer hasn't signed, so the server can't check signatures. The buyer's was checked above.
      simulated = await this.rpc.call("simulateTransaction", [
        bytesToBase64(wire),
        { encoding: "base64", sigVerify: false, replaceRecentBlockhash: false, commitment: "confirmed" },
      ]);
    } catch (error) {
      if (error instanceof Refused) throw error;
      // The error could name the RPC server, whose URL may hold a key.
      throw no("solana_unavailable", "The Solana RPC server gave no usable answer");
    }
    // Anything but a clear success counts as a failure.
    if (!isObject(simulated?.value) || simulated.value.err !== null) {
      throw no(SIMULATION_FAILED, `The payment would fail: ${JSON.stringify(simulated?.value?.err ?? "no answer")}`);
    }
  }

  /** Throws unless the server is on this network, so that devnet tokens can't pass for real money. */
  private assertNetwork(): Promise<void> {
    this.genesis ??= this.rpc.call<string>("getGenesisHash").then((hash) => {
      if (String(hash).slice(0, 32) !== this.network.slice("solana:".length)) throw new Error("The RPC server is on another network");
    });
    this.genesis.catch(() => (this.genesis = null));
    return this.genesis;
  }

  /** The token program that owns the mint. */
  private mintProgram(mint: string): Promise<string> {
    let found = this.mints.get(mint);
    if (!found) {
      found = this.rpc.call<{ value: { owner: string; data: [string, string] } | null }>("getAccountInfo", [mint, { encoding: "base64", commitment: "confirmed" }]).then(({ value }) => {
        if (!value || !TOKEN_PROGRAMS.includes(value.owner)) throw new Error("The asset isn't a token mint");
        if (keepsPart(base64ToBytes(value.data[0]))) throw new Refused("invalid_payment_requirements", "A token that keeps part of each transfer can't pay an exact price");
        return value.owner;
      });
      this.mints.set(mint, found);
      found.catch(() => this.mints.delete(mint));
    }
    return found;
  }
}

/** Whether a Token-2022 mint has transfer fees. The extensions come after the 165 bytes of the longest account and one that says what it is. */
function keepsPart(mint: Uint8Array): boolean {
  const TRANSFER_FEE_CONFIG = 1n;
  for (let offset = 166; offset + 4 <= mint.length; offset += 4 + Number(readUint(mint, offset + 2, 2))) {
    if (readUint(mint, offset, 2) === TRANSFER_FEE_CONFIG) return true;
  }
  return false;
}

const inRange = (value: number, most: number) => Number.isSafeInteger(value) && value > 0 && value <= most;

function isValidSignature(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array): boolean {
  try {
    return ed25519.verify(signature, message, publicKey, { zip215: false });
  } catch {
    return false;
  }
}

function asRefusal(error: unknown): { reason: string; message?: string; payer?: string } {
  if (error instanceof Refused) return { reason: error.reason, ...(error.message !== error.reason && { message: error.message }), payer: error.payer };
  if (error instanceof ExactFormatError) return { reason: error.message };
  return { reason: "invalid_payload" };
}

export function createExactFacilitator(options: ExactFacilitatorOptions): ExactFacilitator {
  return new ExactFacilitator(options);
}
