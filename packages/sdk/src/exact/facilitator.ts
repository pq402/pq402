import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256, sha512 } from "@noble/hashes/sha2.js";
import {
  base58Decode,
  base58Encode,
  base64ToBytes,
  bytesToBase64,
  bytesToHex,
  EdgenetRpc,
  equalBytes,
  MemoryPaymentStore,
  randomBytes,
  type ExactSettler,
  type FacilitatorRequest,
  type PaymentRequirements,
  type SettlementStore,
  type SettleResult,
  type SignatureStatus,
  type SupportedKind,
  type VerifyResult,
} from "../index.js";
import { isAddress } from "../base58.js";
import { concatBytes, readUint, utf8ToBytes } from "../bytes.js";
import { isObject } from "../checks.js";
import { isAllowedGuard, MAX_GUARDS, readsBalance } from "./guards.js";
import {
  canBePaid,
  COMPUTE_BUDGET,
  EXACT_USDC,
  ExactFormatError,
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
/** How long one request may check a payment before another may take over. */
const CLAIM_MS = 20_000;
const POLL_MS = 200;
/** How often a request that waits for another one asks the store in the end. */
const SLOW_POLL_MS = 1_500;
/** How long all the waiting of one `settle` can take besides `confirmTimeoutMs`, whatever it waits for. */
const SETTLE_MARGIN_MS = 15_000;
/**
 * How long `verify` waits for a request that is just checking the same payment. Usually that takes a second or two, but a claim can live
 * for `CLAIM_MS`. x402's official server answers any failed `verify` with a 402, also one that only says "not now", so it has to wait.
 */
const VERIFY_WAIT_MS = CLAIM_MS + 5_000;
/** Once refused, always refused, for longer than its blockhash can last. The buyer was told to pay again, so it must never be sent. */
const REFUSED_SECONDS = 3_600;
/**
 * What the first asker can need besides `confirmTimeoutMs`: all of `SETTLE_MARGIN_MS`, and 25 seconds for its last questions. Not more, because after
 * a crash its place has to end while the paywall of a buyer who comes back still asks.
 */
const ASKER_MARGIN_MS = 40_000;
/** Several calls with one `attempt` would else renew the place in turns, and each would undo what another is about to write. */
const ASKER_RENEWS_MS = 10_000;
/** How often one `settle` starts over because others changed the record. */
const MAX_TURNS = 10;
/** A paywall that was told "pending" asks again before this. */
const ASKER_RETURNS_MS = 10_000;
/** How many payments from one token account may be on their way or wait at once. They all stand in one record. */
const MAX_OPEN = 100;
const OPEN_WAIT_MS = 5_000;
/** How many of them one payment looks up at most, so that it can't cost many questions. The oldest are the likeliest to be over. */
const MAX_LOOKED_UP = 10;
/** Longer than a blockhash lasts. An open payment can't land after this. */
const OPEN_SECONDS = 180;
const FAILED = "invalid_exact_svm_transaction_failed";
const LOST_CLAIM = "Another request has taken over this payment, and may have sent it. Send the same request again to ask";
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
  /**
   * How long to wait for a payment to be confirmed once it is sent. Defaults to 30 seconds. `settle` stops waiting, also for other
   * requests, 15 seconds after that at the latest. What it is just asking the RPC server or the store then can still take a moment.
   */
  confirmTimeoutMs?: number;
  fetch?: typeof fetch;
  /** Called before a payment makes this ask the RPC server, once its signature and terms are good. If it returns false, the answer is `rate_limited`. */
  admit?: () => boolean | Promise<boolean>;
  /**
   * Called for each new payment just before it is recorded and sent. If it returns false, the answer is `rate_limited`. A text that
   * it returns is recorded with the payment, and `release` gets it as `note`: what was taken, for example.
   */
  reserve?: (payment: ExactReservation) => Promise<boolean | string>;
  /**
   * Takes back what `reserve` allowed, once: if nothing was sent, or when a request finds that the payment expired without landing.
   * Another server may get that request, maybe with other settings, so it has to work from `payment` alone.
   */
  release?: (payment: ExactReservation) => Promise<unknown>;
}

/** `at` is when it was reserved, in milliseconds, and `fee` the most that the payment can cost. */
export interface ExactReservation { id: string; payer: string; payTo: string; fee: bigint; at: number; note?: string }

/** What the payment's bytes show, whatever the seller or this facilitator want. */
interface Signed {
  payer: string;
  id: string;
  wire: Uint8Array;
  parsed: ExactTransaction;
  /** The token account that pays, and how much. */
  source: string;
  amount: bigint;
  /** A guard of the wallet checks something that every other payment from this account changes. */
  isAlone: boolean;
}
/** `fee` is the most that the network can charge for it. */
type Checked = { tokenProgram: string; fee: bigint };
/** The record of a claimed payment: one request is checking it, and nothing was sent. */
interface Claim {
  state: "claimed";
  at: number;
  /** Makes each claim differ. */
  by: string;
}
/** The record of a payment that was refused for good. Nothing was sent, or it failed on the chain. */
interface Refusal { state: "refused"; by: string; reason: string; message: string; transaction: string }
/** The record of a payment that was sent, or is about to be. "delivered": one caller was told that it settled. "void": it failed. */
interface Sent {
  state: "pending" | "delivered" | "void";
  /** The claim that it comes from. */
  by: string;
  /** The transaction's ID. Kept, because this facilitator may have another key by then. */
  signature: string;
  /** The payment can't have landed before this slot. */
  slot: number;
  /** Past this finalized block height, it can't land. */
  until: number;
  /** What it holds of the fee budget, and in which window. */
  hold?: { key: string; lamports: string };
  /** What `release` needs besides the payment itself. */
  reserved?: { payTo: string; fee: string; at: number; note?: string };
  /** The hash of the `attempt` that came first. Until `waits`, which each of its requests renews, only that one may have the success. */
  asker?: string;
  waits?: number | undefined;
  /** The hash of the `attempt` that was told. */
  attempt?: string;
  /** Random, so that the request that wrote this knows it again after a lost answer. */
  told?: string;
}
type Held<T = Claim | Sent> = { text: string; entry: T };
const isSent = (held: Held | null): held is Held<Sent> => held !== null && held.entry.state !== "claimed";
/** These don't say that the payment is bad. A paywall answers none of them with a new bill, so the same payment may still be sent. */
const OPEN_REASONS = new Set(["duplicate_settlement", "fee_budget_exhausted", "other_payments_open", "payment_store_unavailable", "rate_limited", "settlement_pending", "solana_unavailable"]);
/** What all the steps of one `settle` share. */
interface Limits { deadline: number; turns: number }
/** Takes a reservation back. */
type Undo = () => Promise<unknown>;
type Outcome = "confirmed" | "failed" | "unknown";
type Fail = (errorReason: string, errorMessage?: string, transaction?: string) => SettleResult;

const PREFIX = "invalid_exact_svm_payload_";
const LAYOUT = `${PREFIX}transaction_instructions_`;

/** `transaction` only if the chain has it already: until then, the ID is a signature that lets anyone send it at the fee payer's cost. */
class Refused extends Error {
  readonly reason: string;
  readonly transaction: string;
  constructor(reason: string, message?: string, transaction = "") {
    super(message ?? reason);
    this.reason = reason;
    this.transaction = transaction;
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
  private readonly admit: ExactFacilitatorOptions["admit"];
  private readonly reserve: ExactFacilitatorOptions["reserve"];
  private readonly release: ExactFacilitatorOptions["release"];
  private genesis: Promise<void> | null = null;
  private probed: { at: number; result: Promise<{ canSend: boolean; canRecord: boolean }> } | null = null;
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
    if (this.payTo && (this.payTo.length === 0 || !this.payTo.every(canBePaid))) throw new Error("payTo must be wallet addresses");
    if (this.payTo?.includes(this.feePayer)) throw new Error("The fee payer can't be a seller");
    if (!inRange(maxComputeUnits, SPEC_MAX_UNITS)) throw new Error(`maxComputeUnits must be a whole number up to ${SPEC_MAX_UNITS}`);
    if (!inRange(maxComputeUnitPrice, SPEC_MAX_PRICE)) throw new Error(`maxComputeUnitPrice must be a whole number up to ${SPEC_MAX_PRICE}`);
    this.maxUnits = maxComputeUnits;
    this.maxPrice = maxComputeUnitPrice;
    this.confirmTimeoutMs = options.confirmTimeoutMs ?? 30_000;
    this.admit = options.admit;
    this.reserve = options.reserve;
    this.release = options.release;
    this.rpc = new EdgenetRpc({ url: options.rpcUrl, fetch: options.fetch });
    this.store = store ?? new MemoryPaymentStore();
  }

  supported(): SupportedKind {
    return { x402Version: 2, scheme: "exact", network: this.network, extra: { feePayer: this.feePayer, transactionVersions: [0], attempts: true } };
  }

  /** Whether the RPC server is on this network and knows what `settle` asks it, the store takes a record, and the fee payer can pay. Cached for 15 seconds. */
  async isReady(): Promise<boolean> {
    const { canSend, canRecord } = await this.probe();
    return canSend && canRecord;
  }

  private probe(): Promise<{ canSend: boolean; canRecord: boolean }> {
    if (!this.probed || Date.now() - this.probed.at > READY_CACHE_MS) {
      const canSend = this.assertNetwork()
        .then(() => Promise.all([this.rpc.getBalance(this.feePayer), this.epoch("confirmed")]))
        .then(([balance]) => balance >= MIN_FEE_PAYER_LAMPORTS, () => false);
      // Or buyers would sign while nothing can be recorded. A new name each time, so servers don't meet at one record.
      const canRecord = this.store.replaceRecord(`exact-ready:${bytesToHex(randomBytes(8))}`, null, "1", 10).catch(() => false);
      this.probed = { at: Date.now(), result: Promise.all([canSend, canRecord]).then(([send, record]) => ({ canSend: send, canRecord: record })) };
    }
    return this.probed.result;
  }

  async verify(request: FacilitatorRequest): Promise<VerifyResult> {
    let payer: string | undefined;
    try {
      const signed = this.read(request);
      payer = signed.payer;
      let held = await this.look(signed.id);
      let isAdmitted = false;
      const deadline = Date.now() + VERIFY_WAIT_MS;
      const isFinal = this.pays(signed, request);
      for (let delay = POLL_MS; !isSent(held); held = await this.look(signed.id)) {
        // Another request is checking it, and can still refuse it or send it.
        const isChecked = held !== null && !isStale(held.entry as Claim);
        if (isChecked && !isFinal) throw new Refused("duplicate_settlement");
        const checked = isChecked ? null : await this.checkUnrecorded(signed, held, request, isFinal);
        if (!isAdmitted) await this.admitted();
        isAdmitted = true;
        if (checked) {
          try {
            await this.checkNew(signed, checked, request.paymentRequirements);
            if (!(await this.probe()).canRecord) throw new Refused("payment_store_unavailable");
            return { isValid: true, payer };
          } catch (error) {
            // A seller that hears "invalid" may ask for a new payment, so no other request may send this one later.
            const refusal = await this.refuse(signed.id, held, error, true);
            if (!(refusal instanceof Refused) || refusal.reason !== "settlement_pending") throw refusal;
          }
        }
        if (Date.now() > deadline) throw new Refused("settlement_pending", "Another request is checking this payment. Ask again");
        await sleep(delay);
        delay = Math.min(2 * delay, SLOW_POLL_MS);
      }
      if (held.entry.state === "delivered" || !this.pays(signed, request)) throw new Refused("duplicate_settlement");
      if (held.entry.state === "void") {
        await this.admitted();
        if ((await this.lookAgain(held.entry.signature)) === "failed") throw new Refused(FAILED);
      }
      return { isValid: true, payer, extra: { settlement: "pending" } };
    } catch (error) {
      const { reason, message } = asRefusal(error, "unexpected_verify_error");
      return { isValid: false, invalidReason: reason, invalidMessage: message, ...(payer && { payer }) };
    }
  }

  /**
   * Checks everything itself, because with the payment flow `upfront` nobody has to call `verify` first. Reports a payment as
   * settled once. Only the `attempt` that got that answer gets it again, so a seller can ask again after a lost answer.
   *
   * Looks for a record of the payment before it applies any setting, so a payment that was sent is never refused as if it wasn't.
   *
   * No answer has the fee payer's signature before the pending record is written. With it, the buyer could send the payment without
   * a simulation and outside the budget. Only the RPC server gets it earlier, to look for the payment.
   */
  async settle(request: FacilitatorRequest): Promise<SettleResult> {
    let signed: Signed | undefined;
    const fail: Fail = (errorReason, errorMessage, transaction = "") => ({
      success: false,
      errorReason,
      ...(errorMessage && { errorMessage }),
      ...(signed && { payer: signed.payer }),
      transaction,
      network: this.network,
    });
    const limits: Limits = { deadline: Date.now() + this.confirmTimeoutMs + SETTLE_MARGIN_MS, turns: MAX_TURNS };
    let claim: Held;
    try {
      signed = this.read(request);
      let held = await this.look(signed.id);
      if (isSent(held)) {
        if (held.entry.state !== "delivered") await this.admitted();
        return await this.finish(signed, held, request, fail, false, limits);
      }
      // While another request has it, only the wait below can say whether it was sent. The settings may have changed since.
      if (!held) await this.checkUnrecorded(signed, held, request, this.isFinalFor(signed, request));
      await this.admitted();
      held = await this.claim(signed.id, limits.deadline);
      if (!held) {
        return fail("settlement_pending", "Another request is settling this payment. Send the same request again to ask");
      }
      if (isSent(held)) return await this.finish(signed, held, request, fail, false, limits);
      claim = held;
    } catch (error) {
      const { reason, message, transaction } = asRefusal(error, "unexpected_settle_error");
      return fail(reason, message, transaction);
    }

    const { id } = signed;
    const { by } = claim.entry;
    const undo: Undo[] = [];
    let next: Sent;
    try {
      const checked = this.check(signed, request, false);
      undo.push(await this.open(signed, by));
      await this.checkNew(signed, checked, request.paymentRequirements);
      const now = await this.epoch("confirmed");
      // The simulation knew the blockhash, so it is at most this many blocks from its end.
      next = { state: "pending", by, signature: this.sign(signed), slot: now.absoluteSlot, until: now.blockHeight + BLOCKHASH_BLOCKS };
      const asker = attemptHash(request);
      if (asker) next.asker = asker;
      if (this.reserve) {
        const { payTo } = request.paymentRequirements;
        const reserved = { payTo, fee: String(checked.fee), at: Date.now() };
        const note = await this.reserve(reservation(signed, reserved));
        if (!note) throw new Refused("rate_limited", "This facilitator takes no more payments for this seller for now. Nothing was sent");
        const taken = { ...reserved, ...(typeof note === "string" && { note }) };
        undo.push(async () => this.release?.(reservation(signed, taken)));
        next.reserved = taken;
      }
      if (this.feeBudget) {
        const hold = await this.holdFees(checked.fee, this.feeBudget);
        if (!hold) throw new Refused("fee_budget_exhausted", "The facilitator's budget for network fees is used up for now. Nothing was sent");
        undo.push(() => this.releaseFees(hold));
        next.hold = hold;
      }
    } catch (error) {
      await this.takeBack(undo);
      const { reason, message, transaction } = asRefusal(error, "payment_store_unavailable");
      // A refusal that asks for a new payment stays. Else a copy that waits for this claim could still send the payment.
      const isFinal = error instanceof Refused && !OPEN_REASONS.has(reason) && this.isFinalFor(signed, request);
      const wasMine = await (isFinal ? this.write(id, claim.text, refusalText(by, error), REFUSED_SECONDS) : this.write(id, claim.text, null, RECORD_TTL_SECONDS)).catch(() => false);
      // Without the claim, another request may have sent it by now. Only what the chain says still holds.
      return wasMine || transaction ? fail(reason, message, transaction) : fail("payment_store_unavailable", LOST_CLAIM);
    }
    next.waits = Date.now() + this.askerMs();
    const text = JSON.stringify(next);
    try {
      // Before anything is sent, so a crash leaves this behind. It fails if this took so long that another request took over.
      if (!(await this.write(id, claim.text, text, RECORD_TTL_SECONDS))) {
        await this.takeBack(undo);
        const other = await this.look(id);
        return isSent(other) ? await this.finish(signed, other, request, fail, false, limits) : fail("payment_store_unavailable", LOST_CLAIM);
      }
    } catch {
      return fail("payment_store_unavailable");
    }
    return this.finish(signed, { text, entry: next }, request, fail, true, limits);
  }

  /**
   * Learns what became of a recorded payment, sends it if that is still open, and lets one caller have the success. The deadline only
   * ends the waiting: a payment that is recorded is still sent and looked up once.
   */
  private async finish(signed: Signed, held: Held<Sent>, request: FacilitatorRequest, fail: Fail, isNew: boolean, limits: Limits): Promise<SettleResult> {
    const { id, payer, wire } = signed;
    let { text, entry } = held;
    const { signature } = entry;
    const attempt = attemptHash(request);
    // For other terms than those it pays, the caller only learns that the payment was used.
    const pays = isNew || this.pays(signed, request);
    const success = (): SettleResult => ({ success: true, payer, transaction: signature, network: this.network, amount: request.paymentRequirements.amount });
    const used = () => fail("duplicate_settlement", undefined, signature);
    const failed = () => fail(FAILED, "The transaction failed or expired, so nothing was paid", signature);
    const pending = () => fail("settlement_pending", "The payment was sent and isn't confirmed yet. Send the same request again to ask", signature);
    if (entry.state === "delivered") return pays && attempt !== undefined && attempt === entry.attempt ? success() : used();
    limits.turns -= 1;
    if (limits.turns < 0) return pending();

    let isAsker = isNew || (attempt !== undefined && attempt === entry.asker);
    if (entry.state === "pending" && !isNew) {
      // Whoever sees the payment on the chain can send a copy of it here, before the first one to ask has its answer.
      const later = isAsker ? held : await this.waitForAsker(id, held, limits.deadline);
      if (!later) return pending();
      if (later.entry.state !== "pending") return this.finish(signed, later, request, fail, false, limits);
      ({ text, entry } = later);
      // The first asker is back, or it is gone and this one takes its place.
      const isFresh = isAsker && (entry.waits ?? 0) - Date.now() > this.askerMs() - ASKER_RENEWS_MS;
      if (pays && attempt && !isFresh) {
        const mine: Sent = { ...entry, asker: attempt, waits: Date.now() + this.askerMs() };
        const renewed = await this.write(id, text, JSON.stringify(mine), RECORD_TTL_SECONDS).catch(() => null);
        if (renewed === false) {
          const other = await this.look(id).catch(() => null);
          return isSent(other) && other.text !== text ? this.finish(signed, other, request, fail, false, limits) : pending();
        }
        if (renewed) {
          isAsker = true;
          entry = mine;
          text = JSON.stringify(mine);
        }
      }
    }

    let outcome: Outcome;
    let expired = false;
    if (entry.state === "void") {
      outcome = await this.lookAgain(signature);
      if (outcome === "failed") return failed();
    } else {
      outcome = isNew ? "unknown" : await this.statusOf(signature);
      if (outcome === "unknown" && !isNew) expired = await this.isExpired(entry);
      if (outcome === "unknown" && !expired) {
        wire.set(base58Decode(signature), 1);
        // Whatever the answer, a server in between may have passed it on, so only the chain can say. Sending it again changes nothing.
        await this.rpc.sendTransaction(wire).catch(() => undefined);
        outcome = await this.waitFor(signature, Math.min(limits.deadline, Date.now() + this.confirmTimeoutMs));
        if (outcome === "unknown") expired = await this.isExpired(entry);
      }
      if (expired) outcome = "failed";
    }
    if (outcome === "unknown") {
      const { waits, ...open } = entry;
      // One with an `attempt` is a paywall that asks again at once. Any other has its answer, so nobody has to wait for it any more.
      if (isAsker && waits) await this.store.replaceRecord(id, text, JSON.stringify({ ...open, ...(attempt && { waits: Date.now() + ASKER_RETURNS_MS }) }), RECORD_TTL_SECONDS).catch(() => undefined);
      return pending();
    }
    await this.close(signed, entry.by);
    // The record stays as it is, so whoever asks for the right terms can still have the success.
    if (outcome === "confirmed" && !pays) return used();
    const { hold, reserved, ...rest } = entry;
    // A payment that failed on the chain has cost its fee. One that never landed hasn't.
    const next: Sent = { ...rest, waits: undefined, ...(hold && !expired && { hold }), state: outcome === "confirmed" ? "delivered" : "void", ...(outcome === "confirmed" && attempt && { attempt }), told: bytesToHex(randomBytes(8)) };
    try {
      if (await this.write(id, text, JSON.stringify(next), RECORD_TTL_SECONDS)) {
        // Only one caller gets here for each payment.
        if (expired) await this.takeBack([async () => hold && this.releaseFees(hold), async () => reserved && this.release?.(reservation(signed, reserved))]);
        return outcome === "confirmed" ? success() : failed();
      }
      const other = await this.look(id);
      return isSent(other) && other.text !== text ? await this.finish(signed, other, request, fail, false, limits) : pending();
    } catch {
      return pending();
    }
  }

  /** How long only the first asker can have the success, from when it writes the record. */
  private askerMs(): number {
    return this.confirmTimeoutMs + ASKER_MARGIN_MS;
  }

  /** The record once another request may go on with it, or null if the first asker still has time and this one has waited long enough. */
  private async waitForAsker(id: string, held: Held<Sent>, deadline: number): Promise<Held<Sent> | null> {
    let latest = held;
    for (let delay = POLL_MS; ; delay = Math.min(2 * delay, SLOW_POLL_MS)) {
      const { state, waits = 0 } = latest.entry;
      const left = waits - Date.now();
      if (state !== "pending" || left <= 0) return latest;
      // More time than anyone gets: the other server's clock is ahead, so it says nothing.
      if (Date.now() > deadline) return left > this.askerMs() ? latest : null;
      await sleep(Math.min(delay, left, Math.max(deadline - Date.now(), 1)));
      const now = await this.look(id).catch(() => latest);
      if (!isSent(now)) return null;
      latest = now;
    }
  }

  /** The fee payer's signature, which is also the transaction's ID. Always the same for the same message. */
  private sign({ parsed }: Signed): string {
    return base58Encode(ed25519.sign(parsed.message, this.secret));
  }

  /** The record of a payment. Throws the refusal if it was refused for good. */
  private async look(id: string): Promise<Held | null> {
    let held: Held<Claim | Sent | Refusal> | null;
    try {
      const text = await this.store.readRecord(id);
      held = text === null ? null : { text, entry: JSON.parse(text) as Claim | Sent | Refusal };
    } catch {
      throw new Refused("payment_store_unavailable");
    }
    if (held?.entry.state === "refused") throw new Refused(held.entry.reason, held.entry.message, held.entry.transaction);
    return held as Held | null;
  }

  /**
   * Makes a refusal final, for a request that has no claim. Returns what to say: something else if another request has the payment,
   * because that one may still send it. `isFinal` is false if the refusal is about the request and not the payment.
   */
  private async refuse(id: string, held: Held | null, error: unknown, isFinal: boolean): Promise<unknown> {
    if (!(error instanceof Refused) || OPEN_REASONS.has(error.reason)) return error;
    if (held && !isStale(held.entry as Claim)) return new Refused("settlement_pending");
    if (!isFinal) return error;
    const isMine = await this.write(id, held?.text ?? null, refusalText(bytesToHex(randomBytes(8)), error), REFUSED_SECONDS).catch(() => null);
    return isMine ? error : new Refused(isMine === null ? "payment_store_unavailable" : "settlement_pending", "Another request may be settling this payment. Send the same request again to ask");
  }

  /** Makes this the one request that checks and sends the payment, or returns what another one recorded. Null if that takes too long. */
  private async claim(id: string, deadline: number): Promise<Held | null> {
    for (let delay = POLL_MS; ; delay = Math.min(2 * delay, SLOW_POLL_MS)) {
      const held = await this.look(id);
      if (isSent(held)) return held;
      if (!held || isStale(held.entry as Claim)) {
        const entry: Claim = { state: "claimed", at: Date.now(), by: bytesToHex(randomBytes(8)) };
        const text = JSON.stringify(entry);
        const mine = await this.write(id, held?.text ?? null, text, RECORD_TTL_SECONDS).catch(() => {
          throw new Refused("payment_store_unavailable");
        });
        if (mine) return { text, entry };
      }
      if (Date.now() > deadline) return null;
      await sleep(delay);
    }
  }

  private async admitted(): Promise<void> {
    // An error of it says nothing about the payment, which may have been sent.
    const isAdmitted = !this.admit || (await Promise.resolve().then(this.admit).catch(() => false));
    if (!isAdmitted) throw new Refused("rate_limited");
  }

  private async takeBack(undo: Undo[]): Promise<void> {
    // `async`, so that one that throws at once doesn't stop the others.
    await Promise.allSettled(undo.map(async (run) => run()));
  }

  /**
   * Like `check`, for a payment without a record. If a setting refuses it now, an older one may have let it through before the
   * record was lost, so this looks for it on the chain. It can't find one that was sent with another fee payer's key.
   */
  private async checkUnrecorded(signed: Signed, held: Held | null, request: FacilitatorRequest, isFinal: boolean): Promise<Checked> {
    try {
      return this.check(signed, request, false);
    } catch (error) {
      const { paymentPayload } = request;
      // What doesn't pay the terms that it accepted itself was never sent from here.
      if (signed.parsed.accountKeys[0] !== this.feePayer || !this.pays(signed, { ...request, paymentRequirements: paymentPayload.accepted })) throw error;
      await this.admitted();
      const signature = this.sign(signed);
      const { status } = await this.seen(signature).catch(() => {
        throw new Refused("solana_unavailable");
      });
      if (status && !status.err) throw new Refused("duplicate_settlement", undefined, signature);
      // Another server may still have the older setting.
      throw await this.refuse(signed.id, held, error, isFinal);
    }
  }

  /** Whether the chain would take a payment that has no record. */
  private async checkNew(signed: Signed, checked: Checked, terms: PaymentRequirements): Promise<void> {
    try {
      await this.checkOnChain(signed, checked, terms);
    } catch (error) {
      if (!(error instanceof Refused) || error.reason !== SIMULATION_FAILED) throw error;
      throw await this.whyNot(signed, error);
    }
  }

  /** A payment also can't be made any more if it is on the chain already, under a record that this store has lost. */
  private async whyNot(signed: Signed, refusal: Refused): Promise<Refused> {
    const signature = this.sign(signed);
    const { status } = await this.seen(signature).catch(() => {
      throw new Refused("solana_unavailable");
    });
    if (status) return status.err ? new Refused(FAILED, undefined, signature) : new Refused("duplicate_settlement", undefined, signature);
    if (refusal.message.includes("AlreadyProcessed")) return new Refused("duplicate_settlement");
    return refusal;
  }

  /**
   * `replaceRecord`, for a text that only this request can write. If the answer gets lost, or something on the way sends the command
   * twice so that the second one finds it done, the record itself shows that it worked.
   */
  private async write(id: string, from: string | null, to: string | null, ttlSeconds: number): Promise<boolean> {
    let failure: { error: unknown } | null = null;
    try {
      if (await this.store.replaceRecord(id, from, to, ttlSeconds)) return true;
    } catch (error) {
      failure = { error };
    }
    const now = await this.store.readRecord(id).catch((error: unknown) => {
      throw failure ? failure.error : error;
    });
    if (now === to) return true;
    if (failure) throw failure.error;
    return false;
  }

  /** Changes a record that others change too. What `change` returns has to differ from what others write, or to mean the same. `change` returns null to leave it, and then this returns false. Throws if the store can't say. */
  private async update(key: string, ttlSeconds: number, change: (text: string | null) => string | null): Promise<boolean> {
    for (let tries = 0; tries < 100; tries += 1) {
      const text = await this.store.readRecord(key);
      const next = change(text);
      if (next === null) return false;
      if (await this.write(key, text, next, ttlSeconds)) return true;
      await sleep(Math.random() * Math.min(20 * (tries + 1), 300));
    }
    throw new Error("The payment store is too busy");
  }

  /** Adds to what this window's payments may cost. Null if that is too much. */
  private async holdFees(fee: bigint, { lamports: most, perSeconds = 86_400 }: { lamports: bigint; perSeconds?: number }): Promise<Sent["hold"] | null> {
    const key = `exact-fees:${this.network}:${this.feePayer}:${Math.floor(Date.now() / 1000 / perSeconds)}`;
    const held = await this.update(key, 2 * perSeconds, (text) => {
      const spent = spentIn(text) + fee;
      return spent > most ? null : spentText(spent);
    });
    return held ? { key, lamports: String(fee) } : null;
  }

  /** In the window that it was held in, which may be over. */
  private async releaseFees({ key, lamports }: NonNullable<Sent["hold"]>): Promise<void> {
    await this.update(key, 2 * (this.feeBudget?.perSeconds ?? 86_400), (text) => (text === null ? null : spentText(spentIn(text) > BigInt(lamports) ? spentIn(text) - BigInt(lamports) : 0n)));
  }

  /**
   * Lets payments from one token account go on together only if its balance covers all of them. Otherwise many could pass the
   * simulation with money for one, and the others would cost a fee each. One whose guard checks what the others change goes alone,
   * for the same reason. Waits a little for the others to land.
   */
  private async open(signed: Signed, by: string): Promise<Undo> {
    const { id, source, amount, isAlone } = signed;
    let before: OpenPayment[] = [];
    const add = () => this.update(this.openKey(signed), OPEN_SECONDS, (text) => {
      before = openPayments(text).filter((one) => one.id !== id);
      return before.length < MAX_OPEN ? JSON.stringify([...before, { id, by, amount: String(amount), until: Date.now() + OPEN_SECONDS * 1000, ...(isAlone && { isAlone }) }]) : null;
    });
    // Only for a payment without a record, so it certainly wasn't sent. A paywall relies on that.
    const tooMany = () => new Refused("other_payments_open", "Other payments from this account are still open. Nothing was sent. Send the same payment again shortly");
    if (!(await add())) {
      await this.closeOver(signed, before);
      if (!(await add())) throw tooMany();
    }
    const close = () => this.close(signed, by);
    try {
      let isLast = false;
      let delay = POLL_MS;
      for (const deadline = Date.now() + OPEN_WAIT_MS; before.length > 0; ) {
        const needed = before.reduce((sum, one) => sum + BigInt(one.amount), amount);
        const balance = await this.balanceOf(source);
        if (balance >= needed && !isAlone && !before.some((one) => one.isAlone)) break;
        // Waiting for the others wouldn't help.
        if (balance < amount) throw await this.whyNot(signed, new Refused(SIMULATION_FAILED, "The account has less than the price"));
        if (isLast) throw tooMany();
        if (Date.now() > deadline) {
          isLast = true;
          await this.closeOver(signed, before);
        } else {
          await sleep(delay);
          delay = Math.min(2 * delay, 1_000);
        }
        const list = openPayments(await this.store.readRecord(this.openKey(signed)));
        const place = list.findIndex((one) => one.id === id && one.by === by);
        before = place < 0 ? list : list.slice(0, place);
      }
      return close;
    } catch (error) {
      await close();
      throw error;
    }
  }

  /** Only the entry of this claim: another request may have taken the payment over, and sent it. */
  private close(signed: Signed, by: string): Promise<void> {
    return this.closeAll(signed, [{ id: signed.id, by }]);
  }

  /** Closes what a server that stopped has left open, which would otherwise hold up the account until the entry runs out. */
  private async closeOver(signed: Signed, open: OpenPayment[]): Promise<void> {
    const oldest = open.slice(0, MAX_LOOKED_UP);
    const over = await Promise.all(oldest.map((one) => this.isOver(one).catch(() => false)));
    await this.closeAll(signed, oldest.filter((_, i) => over[i]));
  }

  /** Whether an open payment has left the balance already, or can't any more. */
  private async isOver({ id, by }: OpenPayment): Promise<boolean> {
    const held = await this.look(id).catch((error: unknown) => {
      // Refused for good, so it can't be sent any more.
      if (error instanceof Refused && error.reason !== "payment_store_unavailable") return null;
      throw error;
    });
    // Without its record, a request can't send. Another one that took the payment over has an entry of its own.
    if (!held || held.entry.by !== by) return true;
    if (isSent(held)) return held.entry.state !== "pending" || (await this.statusOf(held.entry.signature)) !== "unknown" || (await this.isExpired(held.entry));
    return isStale(held.entry as Claim) && (await this.store.replaceRecord(id, held.text, null, RECORD_TTL_SECONDS));
  }

  private async closeAll(signed: Signed, over: Array<Pick<OpenPayment, "id" | "by">>): Promise<void> {
    const isIt = (one: OpenPayment) => over.some(({ id, by }) => one.id === id && one.by === by);
    await this.update(this.openKey(signed), OPEN_SECONDS, (text) => {
      const list = openPayments(text);
      return list.some(isIt) ? JSON.stringify(list.filter((one) => !isIt(one))) : null;
    }).catch(() => undefined);
  }

  /** With the payer, so that nobody can hold up the payments of an account that isn't theirs. */
  private openKey({ source, payer }: Signed): string {
    return `exact-open:${this.network}:${source}:${payer}`;
  }

  private async balanceOf(account: string): Promise<bigint> {
    try {
      const { value } = await this.rpc.call<{ value: { data: [string, string] } | null }>("getAccountInfo", [account, { encoding: "base64", commitment: "confirmed" }]);
      return value ? readUint(base64ToBytes(value.data[0]), 64, 8) : 0n;
    } catch {
      throw new Refused("solana_unavailable");
    }
  }

  private async epoch(commitment: "confirmed" | "finalized"): Promise<{ absoluteSlot: number; blockHeight: number }> {
    const info = await this.rpc.call<{ absoluteSlot: number; blockHeight: number }>("getEpochInfo", [{ commitment }]).catch(() => null);
    if (!info || !Number.isSafeInteger(info.absoluteSlot) || !Number.isSafeInteger(info.blockHeight)) throw new Refused("solana_unavailable");
    return info;
  }

  /**
   * What the RPC server knows of a transaction, and at which slot. Throws unless the answer has the form that Solana gives it,
   * because "not found" can decide that a payment failed.
   */
  private async seen(signature: string): Promise<{ status: SignatureStatus | null; slot: number }> {
    const { context, value } = await this.rpc.call<{ context: { slot: number }; value: Array<SignatureStatus | null> }>("getSignatureStatuses", [[signature], { searchTransactionHistory: true }]);
    const status = value[0];
    if (!Number.isSafeInteger(context.slot) || (status !== null && !(isObject(status) && "err" in status))) throw new Refused("solana_unavailable");
    return { status, slot: context.slot };
  }

  private async statusOf(signature: string): Promise<Outcome> {
    const status = await this.seen(signature).then((seen) => seen.status, () => null);
    if (status?.confirmationStatus !== "confirmed" && status?.confirmationStatus !== "finalized") return "unknown";
    return status.err ? "failed" : "confirmed";
  }

  /** For a payment that counts as failed. One wrong answer from the RPC server must not cost the buyer the money for good. */
  private async lookAgain(signature: string): Promise<Outcome> {
    try {
      if ((await this.seen(signature)).status === null) return "failed";
    } catch {
      return "unknown";
    }
    return this.statusOf(signature);
  }

  private async waitFor(signature: string, deadline: number): Promise<Outcome> {
    for (let delay = 250; ; delay = 1_000) {
      const outcome = await this.statusOf(signature);
      if (outcome !== "unknown" || Date.now() + delay > deadline) return outcome;
      await sleep(delay);
    }
  }

  /** Whether the transaction can't land any more: its blockhash is too old for every finalized block to come, and nobody has seen it. */
  private async isExpired({ signature, slot, until }: Sent): Promise<boolean> {
    try {
      // Without its history back to then, the server wouldn't know the transaction if it had landed.
      const first = await this.rpc.call<number>("getFirstAvailableBlock");
      if (!Number.isSafeInteger(first) || first > slot) return false;
      const { absoluteSlot, blockHeight } = await this.epoch("finalized");
      if (blockHeight <= until) return false;
      const seen = await this.seen(signature);
      // Several servers may answer under one address. This one has to have seen the slot at which it was too late.
      return seen.status === null && seen.slot >= absoluteSlot;
    } catch {
      return false;
    }
  }

  /** Reads the payment. Nothing here depends on the settings, or asks the network. */
  private read(request: FacilitatorRequest): Signed {
    try {
      return this.readSigned(request);
    } catch (error) {
      throw error instanceof Refused || error instanceof ExactFormatError ? error : new Refused("invalid_payload");
    }
  }

  private readSigned(request: FacilitatorRequest): Signed {
    const { paymentPayload: payment, paymentRequirements: terms } = request;
    if (!isObject(payment) || !isObject(terms) || !isObject(payment.accepted)) throw new Refused("invalid_payload");
    if (request.x402Version !== 2 || payment.x402Version !== 2) throw new Refused("invalid_x402_version");
    const { accepted } = payment;
    if (terms.scheme !== "exact" || accepted.scheme !== "exact") throw new Refused("invalid_exact_svm_unsupported_scheme");
    if (terms.network !== this.network || accepted.network !== this.network) throw new Refused("invalid_exact_svm_network_mismatch");
    const { transaction } = (payment.payload ?? {}) as { transaction?: unknown };
    // Four characters of base64 stand for three bytes.
    if (typeof transaction !== "string" || transaction.length > Math.ceil(MAX_BYTES / 3) * 4) {
      throw new Refused(typeof transaction === "string" ? `${PREFIX}transaction_size_exceeded` : `${PREFIX}transaction_could_not_be_decoded`);
    }
    // A copy, because the fee payer's signature is written into it.
    const wire = base64ToBytes(transaction).slice();
    const parsed = parseExactTransaction(wire);
    const payer = parsed.accountKeys[1]!;
    if (parsed.signatures.length !== 2) throw new Refused(`${PREFIX}excessive_signers`, "The only signers can be the fee payer and the buyer");
    // The simulation doesn't look at it, and a payment that Solana refuses would hold a part of the budget for nothing.
    if (!isValidSignature(parsed.signatures[1]!, parsed.message, base58Decode(payer))) throw new Refused(`${PREFIX}signature_invalid`);
    const transfer = parsed.instructions.find(isTransfer);
    return {
      payer,
      // The signatures aren't part of it, so the same transfer can't come back in another form.
      id: `exact:${bytesToHex(sha256(parsed.message))}`,
      wire,
      parsed,
      source: transfer?.accounts[0] ?? "",
      amount: transfer?.data.length === 10 ? readUint(transfer.data, 1, 8) : 0n,
      isAlone: parsed.instructions.some((item) => item.program === LIGHTHOUSE && item.accounts[0] === transfer?.accounts[0] && readsBalance(item)),
    };
  }

  /** Whether a recorded payment pays these terms, whatever the settings are by now. */
  private pays(signed: Signed, request: FacilitatorRequest): boolean {
    try {
      this.check(signed, request, true);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Whether a refusal by `settle` has to stay. Not if the request's own terms are the reason, because anyone can send a payment with
   * other terms. The exception is a payment that fits all but the price, token or seller, and pays those that it accepted. That is what a paywall sends
   * after a change of its price, and it asks for a new payment then, so a server with the old price must not send this one.
   */
  private isFinalFor(signed: Signed, request: FacilitatorRequest): boolean {
    const { amount, asset, payTo } = request.paymentPayload.accepted;
    return this.pays(signed, { ...request, paymentRequirements: { ...request.paymentRequirements, amount, asset, payTo } });
  }

  /** Whether the payment pays these terms as the scheme says and, unless it is `recorded`, within the settings. Doesn't ask the network. */
  private check({ parsed, payer }: Signed, { paymentPayload: { accepted }, paymentRequirements: terms }: FacilitatorRequest, recorded: boolean): Checked {
    const [first] = parsed.accountKeys;
    for (const name of ["amount", "asset", "payTo"] as const) {
      if (accepted[name] !== terms[name]) throw new Refused("invalid_payment_requirements", `The payment accepts another ${name}`);
    }
    const { amount, asset, payTo } = terms;
    if (typeof amount !== "string" || !/^[1-9][0-9]{0,19}$/.test(amount)) throw new Refused("invalid_payment_requirements", "amount must be a positive whole number as a string");
    if (!canBePaid(payTo)) throw new Refused("invalid_payment_requirements", "payTo must be the Solana address of a wallet");
    if (!recorded) {
      const least = this.assets.get(asset);
      if (least === undefined) throw new Refused("invalid_payment_requirements", "This facilitator doesn't take this asset");
      if (BigInt(amount) < least) throw new Refused("amount_below_minimum", `This facilitator settles payments from ${least} of the token's smallest unit`);
      if (this.payTo && !this.payTo.includes(payTo)) throw new Refused("pay_to_not_allowed", "This facilitator doesn't pay the fees for this seller");
    }
    const extra = isObject(terms.extra) ? terms.extra : {};
    if (typeof extra.feePayer !== "string") throw new Refused("invalid_exact_svm_payload_missing_fee_payer");
    if (!recorded && extra.feePayer !== this.feePayer) throw new Refused("invalid_exact_svm_fee_payer_not_managed_by_facilitator");
    if (payTo === extra.feePayer) throw new Refused("invalid_payment_requirements", "The fee payer can't be a seller");
    this.checkUnsupported(extra);
    if (first !== extra.feePayer) throw new Refused("invalid_exact_svm_fee_payer_mismatch");
    // Nothing would move, and the fee payer would pay for it.
    if (payer === payTo) throw new Refused("invalid_payment_requirements", "The buyer can't be the seller");
    return this.checkInstructions(parsed, terms, extra.memo, recorded);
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
  private checkInstructions(parsed: ExactTransaction, terms: PaymentRequirements, expectedMemo: unknown, recorded: boolean): Checked {
    const no = (reason: string, message?: string) => new Refused(reason, message);
    const [feePayer, payer] = parsed.accountKeys as [string, string];
    const [limit, price, transfer, ...memos] = parsed.instructions.filter(({ program }) => program !== LIGHTHOUSE);
    const [source = "", mint, destination = "", authority] = transfer?.accounts ?? [];
    const guards = parsed.instructions.filter(({ program }) => program === LIGHTHOUSE);
    const isAllowed = (item: ExactInstruction) => isAllowedGuard(item, { feePayer, payer, source, destination });
    for (const item of parsed.instructions) {
      // First, and for every instruction. Whatever a program does, it can't touch the money of an account that it isn't given.
      // Lighthouse can only read it, and Phantom has it check that this is a plain wallet. x402's spec doesn't allow that yet.
      const isGuard = item.program === LIGHTHOUSE && isAllowed(item);
      if (item.program === feePayer || (item.accounts.includes(feePayer) && !isGuard)) throw no(`${PREFIX}transaction_fee_payer_transferring_funds`);
    }
    // The two variants below these write to accounts instead of checking them.
    if (guards.some(({ data }) => !(data[0]! >= 2 && data[0]! <= 17))) throw no(`${PREFIX}invalid_lighthouse_instruction`);
    const known = (item: ExactInstruction) => item.program === COMPUTE_BUDGET || item.program === MEMO || isTransfer(item);
    if (![limit, price, transfer, ...memos].every((item) => !item || known(item))) throw no(`${PREFIX}unknown_instruction`);
    if (!parsed.instructions.some(isTransfer)) throw no(`${PREFIX}no_transfer_instruction`);
    if (limit!.program !== COMPUTE_BUDGET || limit!.data[0] !== 2 || limit!.data.length !== 5) throw no(`${LAYOUT}compute_limit_instruction`);
    if (price?.program !== COMPUTE_BUDGET || price.data[0] !== 3 || price.data.length !== 9) throw no(`${LAYOUT}compute_price_instruction`);
    if (!transfer || !isTransfer(transfer) || memos.some(({ program }) => program !== MEMO)) throw no(`${LAYOUT}order`);
    if (!recorded && readUint(limit!.data, 1, 4) > BigInt(this.maxUnits)) throw no(`${LAYOUT}compute_limit_instruction_too_high`);
    if (!recorded && readUint(price.data, 1, 8) > BigInt(this.maxPrice)) throw no(`${LAYOUT}compute_price_instruction_too_high`);

    const { program, accounts, data } = transfer;
    // More accounts would mean a multisig or a transfer hook, whose effect isn't known here.
    if (accounts.length !== 4 || data.length !== 10 || authority !== payer) throw no(`${PREFIX}no_transfer_instruction`, "The transfer must be a plain one by the buyer");
    // Even if its owner once let the buyer spend from it.
    if (source === tokenAccount(feePayer, mint!, program)) throw no(`${PREFIX}transaction_fee_payer_transferring_funds`);
    // Nothing would move here either.
    if (source === destination) throw no("invalid_payment_requirements", "The buyer can't pay from the seller's own account");
    if (mint !== terms.asset) throw no(`${PREFIX}mint_mismatch`);
    if (destination !== tokenAccount(terms.payTo, terms.asset, program)) throw no(`${PREFIX}recipient_mismatch`);
    if (readUint(data, 1, 8) !== BigInt(terms.amount)) throw no(`${PREFIX}amount_mismatch`);

    if (guards.length > MAX_GUARDS) throw no(`${PREFIX}guard_count_exceeded`, `A payment can have ${MAX_GUARDS} Lighthouse guards`);
    if (!guards.every(isAllowed)) throw no(`${PREFIX}guard_not_allowed`, "A Lighthouse guard can only check what this payment's accounts hold, and nothing that other transactions change");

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

  private async checkOnChain({ wire }: Signed, { tokenProgram }: Checked, { asset, payTo }: PaymentRequirements): Promise<void> {
    const no = (reason: string, message?: string) => new Refused(reason, message);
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

const attemptHash = ({ attempt }: FacilitatorRequest) => (typeof attempt === "string" ? bytesToHex(sha256(utf8ToBytes(attempt))) : undefined);

const reservation = ({ id, payer }: Signed, { fee, ...rest }: NonNullable<Sent["reserved"]>): ExactReservation => ({ id, payer, ...rest, fee: BigInt(fee) });

const isTransfer = (item: ExactInstruction) => TOKEN_PROGRAMS.includes(item.program) && item.data[0] === TRANSFER_CHECKED;

/** A request that takes longer than this loses its claim, and then can't send. The clock of its server may be ahead. */
const isStale = ({ at }: Claim) => Math.abs(Date.now() - at) > CLAIM_MS;

const refusalText = (by: string, { reason, message, transaction }: Refused) => JSON.stringify({ state: "refused", by, reason, message, transaction } satisfies Refusal);

type OpenPayment = { id: string; by: string; amount: string; until: number; isAlone?: boolean };
const openPayments = (text: string | null) => (JSON.parse(text ?? "[]") as OpenPayment[]).filter(({ until }) => until > Date.now());

/** The lamports, and something random: two servers can come to the same sum, and only one of them has written it. */
const spentText = (lamports: bigint) => `${lamports} ${bytesToHex(randomBytes(8))}`;
const spentIn = (text: string | null) => BigInt((text ?? "0").split(" ")[0]!);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const inRange = (value: number, most: number) => Number.isSafeInteger(value) && value > 0 && value <= most;

/**
 * As strict as Solana, which follows `verify_strict` of ed25519-dalek. `ed25519.verify` refuses a number that isn't reduced and a key
 * of small order, but multiplies its equation by 8. So it accepts an `R` with a part of small order, and Solana doesn't.
 */
function isValidSignature(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array): boolean {
  try {
    if (!ed25519.verify(signature, message, publicKey, { zip215: false })) return false;
    const { Point } = ed25519;
    const r = signature.subarray(0, 32);
    const R = Point.fromBytes(r);
    const k = Point.Fn.create(readUint(sha512(concatBytes(r, publicKey, message)), 0, 64));
    const expected = Point.BASE.multiplyUnsafe(readUint(signature, 32, 32)).subtract(Point.fromBytes(publicKey).multiplyUnsafe(k));
    return !R.isSmallOrder() && expected.equals(R);
  } catch {
    return false;
  }
}

/** `unexpected` is for errors that nobody planned for. It must not be a code that a seller takes as "nothing was sent". */
function asRefusal(error: unknown, unexpected: string): { reason: string; message?: string; transaction?: string } {
  if (error instanceof Refused) return { reason: error.reason, transaction: error.transaction, ...(error.message !== error.reason && { message: error.message }) };
  if (error instanceof ExactFormatError) return { reason: error.message };
  return { reason: unexpected };
}

export function createExactFacilitator(options: ExactFacilitatorOptions): ExactFacilitator {
  return new ExactFacilitator(options);
}
