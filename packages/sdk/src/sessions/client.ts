import { base58Encode } from "../base58.js";
import { base64ToBytes, bytesToBase64, bytesToUtf8, trimEndChar } from "../bytes.js";
import { decodeReceiptKey, HOSTED_RECEIPT_KEY, receiptKeyFingerprint } from "../bridge/trust.js";
import { verifyDeliveryReceipt, type SignedDeliveryReceipt } from "../bridge/receipt.js";
import { assertWithinLimit, createPaymentPayload, isUsable, readJson, readTerms, type EdgenetSignRequest } from "../client/payment.js";
import { isObject } from "../checks.js";
import { isSecureUrl } from "../client/url.js";
import { ASSET_SOL, NETWORK_EDGENET_PQ, PQ402_API_BASE } from "../constants.js";
import { generateMlDsa65Keypair, type MlDsaKeypair } from "../crypto/mldsa.js";
import { decryptPaidResponse, generateKemKeypair, type EncryptedResponse, type KemKeypair } from "../encryption/kem.js";
import { sleep, type EdgenetRpc } from "../solana/rpc.js";
import { computeTransactionId, type TxV2Signer } from "../solana/txv2.js";
import type { PaymentPayload } from "../x402/types.js";
import {
  sessionIdOf,
  sessionRequestHash,
  sessionVoucherHash,
  signSessionClose,
  signSessionOpen,
  signSessionVoucher,
  verifySessionStatement,
  type SignedSessionOpen,
  type SignedSessionStatement,
  type SignedSessionVoucher,
} from "./messages.js";

/** Longer than a server may take to settle a deposit or a refund. */
const SETTLE_TIMEOUT_MS = 90_000;
const CALL_TIMEOUT_MS = 20_000;
const DEFAULT_LIFETIME_MS = 15 * 60_000;
/** How often a request with an unknown outcome is sent again. Every repeat is identical, so it can't pay twice. */
const REPEATS = 3;

/** What a server says about its sessions, in `extra.session` of the 402 terms. Amounts are in lamports. */
export interface SessionTerms {
  minCap: string;
  maxCap: string;
  maxLifetimeSeconds: number;
  /** How long after the expiry an unspent balance can still be claimed. */
  refundWindowSeconds: number;
  minRefund: string;
  serverTime: string;
  /** Price of one call to each endpoint. */
  endpoints: Record<string, string>;
}

/** A session as the server reports it. Amounts are in lamports. */
export interface SessionView {
  id: string;
  status: "open" | "closing" | "closed";
  payer: string;
  facilitator: string;
  cap: string;
  spent: string;
  remaining: string;
  nonce: number;
  calls: number;
  expiresAt: string;
  refundableUntil: string;
  depositTransaction: string;
}

export interface SessionClientOptions {
  /** The ML-DSA-44 wallet that pays the deposit. The refund goes back to its address. */
  wallet: TxV2Signer;
  /** The ML-DSA-65 key that signs vouchers. By default a new one, which exists only in memory. */
  sessionKey?: MlDsaKeypair;
  /** API base of the server that holds the deposit. Defaults to PQ402's own. */
  api?: string;
  /** The server's ML-DSA-65 receipt key, base64. PQ402's own is built in; for any other server, get it from a source you trust. */
  receiptKey?: string;
  /** Refuse a larger deposit. Defaults to 0.01 SOL. */
  maxLamports?: bigint;
  fetch?: typeof fetch;
  rpc?: EdgenetRpc;
  /** Called with the exact deposit transaction before the wallet signs it. If it throws, nothing is signed or sent. */
  beforeEdgenetSign?: (request: EdgenetSignRequest) => Promise<void> | void;
  /** Pause before a request with an unknown outcome is repeated. */
  retryDelayMs?: number;
}

export interface SessionOpenResult {
  session: SessionView;
  receipt: SignedDeliveryReceipt;
  depositTransaction: string;
  /** Size of the signed deposit transaction. */
  depositBytes: number;
  /** Measured here: from sending the signed deposit to the answer. */
  roundTripMs: number;
}

export interface SessionCallResult<Result = Record<string, unknown>> {
  result: Result;
  lamports: string;
  voucher: SignedSessionVoucher;
  /** Measured here: from sending the voucher to the end of the answer. */
  roundTripMs: number;
  /** Measured by the server. */
  serverMs: number;
  /** The first answer was lost, and this is the same one again. It was charged once. */
  repeated: boolean;
  /** Only with `encrypt`: the answer as it arrived, and how long decrypting it took here. */
  encrypted?: EncryptedResponse;
  decryptMs?: number;
}

export interface SessionCloseResult {
  statement: SignedSessionStatement;
  /** Lamports. */
  refunded: string;
  refundTransaction: string | null;
  roundTripMs: number;
}

/** `code` is the server's refusal code, or one of the client's own: `cap_exceeded`, `outcome_unknown`, `invalid_answer`, `not_open`. */
export class SessionError extends Error {
  readonly code: string;
  readonly status: number | null;
  constructor(code: string, message: string, status: number | null = null) {
    super(message);
    this.code = code;
    this.status = status;
    this.name = "SessionError";
  }
}

export interface SessionCallOptions {
  /** Sends a new ML-KEM-768 key, which the voucher covers, and decrypts the answer here. */
  encrypt?: boolean;
}

export interface SessionClient {
  /**
   * Pays the deposit once. After `outcome_unknown`, call it again: it sends the same deposit, never a second one. It signs a new one
   * only if the server said that nothing was paid. If `deposit_already_used` stays, look the deposit up, and make a new client to give it up.
   */
  open(options: { cap: bigint | number | string; lifetimeMs?: number }): Promise<SessionOpenResult>;
  /** Signs the next voucher and makes one call. Calls run one after another. Never signs above the cap. Copies `input` at once. */
  call<Result = Record<string, unknown>>(endpoint: string, input?: object, options?: SessionCallOptions): Promise<SessionCallResult<Result>>;
  /** Ends the session and waits for the refund. Safe to call again. */
  close(): Promise<SessionCloseResult>;
  /** This client's own count, not what the server says. Null until the session is open. */
  readonly state: SessionClientState | null;
  readonly sessionKey: MlDsaKeypair;
}

export interface SessionClientState {
  sessionId: string;
  facilitator: string;
  cap: bigint;
  spent: bigint;
  nonce: number;
  calls: number;
  closed: boolean;
  /** Price of one call to each endpoint, as agreed when the session was opened. */
  prices: Readonly<Record<string, string>>;
}

interface Answer {
  status: number;
  body: Record<string, unknown>;
  ms: number;
}
interface Deposit {
  open: SignedSessionOpen;
  payment: PaymentPayload;
  terms: SessionTerms;
  receiptKey: Uint8Array;
}
interface Pending {
  endpoint: string;
  input: object;
  voucher: SignedSessionVoucher;
  price: bigint;
  kem: (KemKeypair & { text: string }) | null;
  /** No answer said what became of it, so the server may have charged for it. */
  unclear?: boolean;
}

const LAMPORTS = /^[1-9][0-9]{0,18}$/;

export function createSessionClient(options: SessionClientOptions): SessionClient {
  const api = trimEndChar(options.api ?? PQ402_API_BASE, "/");
  if (!isSecureUrl(new URL(api))) throw new Error("Sessions need https, except on localhost");
  const fetchImpl: typeof fetch = options.fetch ?? ((input, init) => fetch(input, init));
  const sessionKey = options.sessionKey ?? generateMlDsa65Keypair();
  const payer = base58Encode(options.wallet.address);

  let deposit: Deposit | null = null;
  let state: SessionClientState | null = null;
  let pending: Pending | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  /** One request at a time: each voucher builds on the one before it. */
  function inTurn<T>(work: () => Promise<T>): Promise<T> {
    const turn = queue.then(work, work);
    queue = turn.catch(() => undefined);
    return turn;
  }

  async function post(path: "open" | "call" | "close", body: unknown): Promise<Answer> {
    const text = JSON.stringify(body);
    const started = performance.now();
    const response = await fetchImpl(`${api}/sessions/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: text,
      redirect: "error",
      signal: AbortSignal.timeout(path === "call" ? CALL_TIMEOUT_MS : SETTLE_TIMEOUT_MS),
    });
    // The result of a paid call may have any length.
    const answer: unknown = await (path === "call" && response.ok ? response.json() : readJson(response));
    if (!isObject(answer)) throw new Error("The answer is not a JSON object");
    return { status: response.status, body: answer, ms: performance.now() - started };
  }

  /**
   * Repeats the identical request while its outcome is unknown: no answer, or one that says so. The server recognizes
   * a repeated deposit, voucher or close, so none of them counts twice.
   */
  async function settle(path: "open" | "call" | "close", body: unknown): Promise<Answer> {
    for (let attempt = 0; ; attempt += 1) {
      const answer = await post(path, body).catch(() => null);
      if (answer?.status === 200 && answer.body.ok === true) return answer;
      // A rate limit says nothing about an earlier attempt that got no answer.
      const refused = answer !== null && (answer.status === 429 ? attempt === 0 : answer.status < 500 || answer.body.charged === false);
      if (refused) {
        const error = refusal(answer);
        if (path === "open" && answer.status !== 429) {
          // Only then was nothing paid, so that the next attempt may sign a new deposit.
          if (answer.body.charged === false) deposit = null;
          else error.message = `Deposit ${deposit!.open.fields.depositTransaction} may have been paid, so this client signs no other. Look it up first. To give it up, make a new client. The server said: ${error.message}`;
        }
        throw error;
      }
      if (attempt >= REPEATS) {
        throw new SessionError("outcome_unknown", `The server didn't confirm the ${path}. Try it again: the same request is sent, so it can't be charged twice`, answer?.status ?? null);
      }
      await sleep(options.retryDelayMs ?? 1500);
    }
  }

  async function prepareDeposit(cap: string, lifetimeMs: number): Promise<Deposit> {
    const response = await fetchImpl(`${api}/sessions/open`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ cap }),
      redirect: "error",
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
    if (response.status !== 402) {
      const body: unknown = await readJson(response).catch(() => null);
      throw refusal({ status: response.status, body: isObject(body) ? body : {}, ms: 0 });
    }
    const required = await readTerms(response);
    const requirements = required.accepts.find((item) => item?.network === NETWORK_EDGENET_PQ && isUsable(item));
    const terms = requirements?.extra?.session as SessionTerms | undefined;
    if (!requirements || !isObject(terms) || !isObject(terms.endpoints) || !Object.values(terms.endpoints).every((price) => typeof price !== "object" && LAMPORTS.test(String(price)))) {
      throw new SessionError("invalid_answer", "The server's terms don't describe a session that this client can pay for");
    }
    assertWithinLimit(requirements, options.maxLamports);
    // The deposit has to go to the address that pays refunds.
    if (requirements.amount !== cap || requirements.asset !== ASSET_SOL || requirements.payTo !== requirements.extra?.feePayer) {
      throw new SessionError("invalid_answer", "The server's terms don't match the deposit that was asked for");
    }
    const receiptKey = trustedKey(requirements.extra?.receiptPublicKey);
    const payment = await createPaymentPayload({ required, requirements, keys: { agent: options.wallet }, rpc: options.rpc, beforeEdgenetSign: options.beforeEdgenetSign });
    // The server's clock decides when the session ends, so its time counts here too.
    const now = Date.parse(terms.serverTime);
    const open = signSessionOpen(
      {
        network: NETWORK_EDGENET_PQ,
        facilitator: requirements.payTo,
        depositTransaction: computeTransactionId(depositWire(payment)),
        cap,
        expiresAt: new Date((Number.isFinite(now) ? now : Date.now()) + Math.min(lifetimeMs, terms.maxLifetimeSeconds * 1000)).toISOString(),
      },
      sessionKey,
    );
    return { open, payment, terms, receiptKey };
  }

  function trustedKey(offered: unknown): Uint8Array {
    const key = decodeReceiptKey(options.receiptKey ?? offered);
    if (!key) throw new SessionError("invalid_answer", "The server's receipt key is not an ML-DSA-65 key");
    if (options.receiptKey === undefined && api === PQ402_API_BASE && receiptKeyFingerprint(key) !== HOSTED_RECEIPT_KEY) {
      throw new SessionError("invalid_answer", "The server doesn't use PQ402's receipt key");
    }
    return key;
  }

  async function open({ cap, lifetimeMs = DEFAULT_LIFETIME_MS }: { cap: bigint | number | string; lifetimeMs?: number }): Promise<SessionOpenResult> {
    if (state) throw new SessionError("already_open", "This client already has a session. Make a new client for another one");
    const amount = String(cap);
    if (!LAMPORTS.test(amount)) throw new Error("cap must be a positive whole number of lamports");
    // A deposit whose outcome is unknown is finished, never replaced.
    if (deposit && deposit.open.fields.cap !== amount) throw new SessionError("outcome_unknown", "An earlier deposit is still unconfirmed. Open with the same cap to finish it");
    deposit ??= await prepareDeposit(amount, lifetimeMs);
    const { open: signed, payment, terms, receiptKey } = deposit;
    const { fields } = signed;
    const answer = await settle("open", { open: signed, paymentPayload: payment });
    const session = answer.body.session as SessionView | undefined;
    const receipt = answer.body.receipt as SignedDeliveryReceipt | undefined;
    const sessionId = sessionIdOf(fields);
    // From here on the deposit is paid. Set first, so that `close` can ask for the refund whatever else is wrong.
    state = { sessionId, facilitator: fields.facilitator, cap: BigInt(amount), spent: 0n, nonce: 0, calls: 0, closed: false, prices: { ...terms.endpoints } };
    if (session?.id !== sessionId || session.payer !== payer || session.cap !== amount) throw new SessionError("invalid_answer", "The server opened a different session");
    const paid = receipt?.fields;
    if (!receipt || !verifyDeliveryReceipt(receipt, receiptKey).valid || paid?.transaction !== fields.depositTransaction || paid.payer !== payer || paid.amount !== amount) {
      throw new SessionError("invalid_answer", "The receipt doesn't prove this deposit");
    }
    return { session, receipt, depositTransaction: fields.depositTransaction, depositBytes: depositWire(payment).length, roundTripMs: answer.ms };
  }

  async function send(own: Pending): Promise<SessionCallResult> {
    const { endpoint, input, voucher, price, kem } = own;
    let answer: Answer;
    try {
      answer = await settle("call", { endpoint, input, voucher, ...(kem && { kemPublicKey: kem.text }) });
    } catch (error) {
      const { code, status } = error as SessionError;
      if (code === "outcome_unknown") own.unclear = true;
      // Refused, so the voucher bought nothing and the next one takes its place.
      // But a rate limit or a closed session is reported before the voucher is looked at, so neither says what an earlier attempt did.
      else if (!own.unclear || (status !== 429 && code !== "session_closed")) pending = null;
      throw error;
    }
    pending = null;
    state = { ...state!, spent: BigInt(voucher.fields.amount), nonce: voucher.fields.nonce, calls: state!.calls + 1 };
    const { result, ...opened } = kem ? await decrypt(answer.body.encrypted, kem, voucher) : { result: answer.body.result };
    if (!isObject(result)) throw new SessionError("invalid_answer", "The answer has no result");
    return {
      result,
      lamports: price.toString(),
      voucher,
      roundTripMs: answer.ms,
      serverMs: Number(answer.body.serverMs),
      repeated: answer.body.repeated === true,
      ...opened,
    };
  }

  /** The envelope has to name this voucher, so an answer to another call doesn't pass for this one's. */
  async function decrypt(envelope: unknown, { secretKey }: KemKeypair, voucher: SignedSessionVoucher) {
    const encrypted = envelope as EncryptedResponse;
    const started = performance.now();
    try {
      const body = await decryptPaidResponse({ secretKey, receiptId: sessionVoucherHash(voucher.fields), envelope: encrypted });
      return { result: JSON.parse(bytesToUtf8(body)) as unknown, encrypted, decryptMs: performance.now() - started };
    } catch {
      throw new SessionError("invalid_answer", "The answer isn't encrypted to this call's key and voucher");
    }
  }

  async function call(endpoint: string, input: object, encrypt: boolean): Promise<SessionCallResult> {
    if (!state || state.closed) throw new SessionError("not_open", "The session is not open");
    if (pending) {
      // The last voucher may have been accepted. Until that is known, nothing can be built on it.
      const unknown = pending;
      const same = encrypt === (unknown.kem !== null) && unknown.voucher.fields.requestHash === sessionRequestHash(endpoint, input, unknown.kem?.text);
      const settled = await send(unknown).catch((error: unknown) => {
        if (same || pending) throw error;
        return null;
      });
      if (same && settled) return settled;
    }
    const price = Object.hasOwn(state.prices, endpoint) ? BigInt(state.prices[endpoint]!) : null;
    if (price === null) throw new SessionError("unknown_endpoint", `The session has no endpoint ${endpoint}`);
    const amount = state.spent + price;
    if (amount > state.cap) throw new SessionError("cap_exceeded", `This call costs ${price} lamports, and ${state.cap - state.spent} are left of the session's cap`);
    const pair = encrypt ? generateKemKeypair() : null;
    const kem = pair && { ...pair, text: bytesToBase64(pair.publicKey) };
    const voucher = signSessionVoucher(
      {
        network: NETWORK_EDGENET_PQ,
        sessionId: state.sessionId,
        facilitator: state.facilitator,
        nonce: state.nonce + 1,
        amount: amount.toString(),
        endpoint,
        requestHash: sessionRequestHash(endpoint, input, kem?.text),
      },
      sessionKey,
    );
    pending = { endpoint, input, voucher, price, kem };
    return send(pending);
  }

  async function close(): Promise<SessionCloseResult> {
    if (!state || !deposit) throw new SessionError("not_open", "The session is not open");
    const { sessionId, facilitator } = state;
    const signed = signSessionClose({ network: NETWORK_EDGENET_PQ, sessionId, facilitator }, sessionKey);
    const answer = await settle("close", { close: signed });
    state = { ...state, closed: true };
    const statement = answer.body.statement as SignedSessionStatement;
    const problem = statementProblem(statement, deposit, state, pending);
    if (problem) throw new SessionError("invalid_answer", `The closing statement is wrong: ${problem}`);
    return { statement, refunded: statement.fields.refunded, refundTransaction: statement.fields.refundTransaction, roundTripMs: answer.ms };
  }

  function statementProblem(statement: SignedSessionStatement, { open: { fields: opened }, terms, receiptKey }: Deposit, own: SessionClientState, unknown: Pending | null): string | null {
    const checked = verifySessionStatement(statement, receiptKey);
    if (!checked.valid) return checked.reason ?? "invalid";
    const { fields } = statement;
    if (fields.sessionId !== own.sessionId || fields.payer !== payer || fields.cap !== opened.cap || fields.depositTransaction !== opened.depositTransaction) return "it is for another session";
    // A voucher whose answer was lost may count, because this client signed it.
    const signedFor = [own.spent, ...(unknown ? [BigInt(unknown.voucher.fields.amount)] : [])];
    if (!signedFor.includes(BigInt(fields.spent))) return "it charges for something this client didn't sign";
    if (unknown && BigInt(fields.spent) !== own.spent && fields.finalVoucherHash !== sessionVoucherHash(unknown.voucher.fields)) return "its final voucher is another one";
    const left = BigInt(fields.cap) - BigInt(fields.spent);
    if (fields.refundTransaction === null ? BigInt(fields.refunded) !== 0n || left >= BigInt(terms.minRefund) : BigInt(fields.refunded) !== left) {
      return "the refund is not what was left";
    }
    return null;
  }

  return {
    open: (request) => inTurn(() => open(request)),
    call: async <Result>(endpoint: string, input: object = {}, { encrypt = false }: SessionCallOptions = {}) => {
      // Copied before it waits its turn, so the caller can change the object. JSON is what gets sent.
      const copy = JSON.parse(JSON.stringify(input)) as object;
      return (await inTurn(() => call(endpoint, copy, encrypt))) as SessionCallResult<Result>;
    },
    close: () => inTurn(close),
    get state() {
      return state && { ...state };
    },
    sessionKey,
  };
}

const depositWire = (payment: PaymentPayload): Uint8Array => base64ToBytes((payment.payload as { transaction: string }).transaction);

function refusal({ status, body }: Answer): SessionError {
  const code = typeof body.error === "string" ? body.error : `http_${status}`;
  return new SessionError(code, typeof body.message === "string" ? body.message : `The server refused: ${code}`, status);
}
