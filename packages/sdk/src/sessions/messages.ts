import { base58Decode } from "../base58.js";
import { base64ToBytes, bytesToBase64, utf8ToBytes } from "../bytes.js";
import { canonicalBytes, canonicalHashHex } from "../bridge/canonical.js";
import { ML_DSA65_PUBLIC_KEY_LEN, ML_DSA65_SIGNATURE_LEN, NETWORK_EDGENET_PQ, NETWORK_LOCAL_SIM } from "../constants.js";
import { signMlDsa65, verifyMlDsa65, type MlDsaKeypair } from "../crypto/mldsa.js";

export type SessionNetwork = typeof NETWORK_EDGENET_PQ | typeof NETWORK_LOCAL_SIM;

/** Opens a session. Naming the deposit's transaction ID ties that deposit to this key alone. */
export interface SessionOpenFields {
  network: SessionNetwork;
  /** Address that receives and holds the deposit. */
  facilitator: string;
  /** ML-DSA-65, base64. It signs the vouchers and the close. */
  sessionPublicKey: string;
  depositTransaction: string;
  /** Lamports. Always the whole deposit. */
  cap: string;
  expiresAt: string;
}

/** A claim on the deposit. `amount` is everything spent so far, this call included, so only the latest voucher counts. */
export interface SessionVoucherFields {
  network: SessionNetwork;
  sessionId: string;
  facilitator: string;
  nonce: number;
  amount: string;
  endpoint: string;
  /** Ties the voucher to the exact input of the call. See `sessionRequestHash`. */
  requestHash: string;
}

export interface SessionCloseFields {
  network: SessionNetwork;
  sessionId: string;
  facilitator: string;
}

/** The facilitator's final account of a session, signed with its receipt key. */
export interface SessionStatementFields {
  network: SessionNetwork;
  sessionId: string;
  facilitator: string;
  payer: string;
  cap: string;
  calls: number;
  spent: string;
  refunded: string;
  depositTransaction: string;
  /** Null when what was left was too small to send back. */
  refundTransaction: string | null;
  /** Null when no call was made. */
  finalVoucherHash: string | null;
  closedAt: string;
}

export interface SignedSessionMessage<Fields> {
  fields: Fields;
  /** ML-DSA-65, base64. */
  signature: string;
}
export type SignedSessionOpen = SignedSessionMessage<SessionOpenFields>;
export type SignedSessionVoucher = SignedSessionMessage<SessionVoucherFields>;
export type SignedSessionClose = SignedSessionMessage<SessionCloseFields>;
export type SignedSessionStatement = SignedSessionMessage<SessionStatementFields> & { publicKey: string };

export interface SessionCheck {
  valid: boolean;
  reason?: string;
}

type Rule = (value: unknown) => boolean;
const text = (pattern: RegExp): Rule => (value) => typeof value === "string" && pattern.test(value);
const isHash = text(/^[0-9a-f]{64}$/);
const isAmount = text(/^(0|[1-9][0-9]{0,18})$/);
const isNetwork: Rule = (value) => value === NETWORK_EDGENET_PQ || value === NETWORK_LOCAL_SIM;
const isCount: Rule = (value) => Number.isSafeInteger(value) && (value as number) >= 0;
const orNull = (rule: Rule): Rule => (value) => value === null || rule(value);
const isAddress: Rule = (value) => {
  if (typeof value !== "string" || value.length < 32 || value.length > 44) return false;
  try {
    return base58Decode(value).length === 32;
  } catch {
    return false;
  }
};
const isTime: Rule = (value) => {
  if (typeof value !== "string" || value.length !== 24) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
};
/** One accepted spelling, so the same bytes can't be written two ways. */
function isBase64Of(value: unknown, length: number): value is string {
  if (typeof value !== "string" || value.length !== Math.ceil(length / 3) * 4) return false;
  try {
    return bytesToBase64(base64ToBytes(value)) === value;
  } catch {
    return false;
  }
}
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
function hasExactly(value: unknown, keys: string[]): value is Record<string, unknown> {
  return isObject(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

/**
 * One kind of message. Each has its own domain in the signed bytes and its own ML-DSA context,
 * so a signature made for one is never valid for another.
 */
class MessageKind<Fields extends object> {
  private readonly context: Uint8Array;
  constructor(
    private readonly domain: string,
    context: string,
    private readonly rules: { [Key in keyof Fields]: Rule },
  ) {
    this.context = utf8ToBytes(context);
  }

  hash(fields: Fields): string {
    return canonicalHashHex(this.domain, fields);
  }

  sign(fields: Fields, keypair: MlDsaKeypair): SignedSessionMessage<Fields> {
    if (!this.accepts(fields)) throw new Error("A session message has a missing, unknown or malformed field");
    const signature = signMlDsa65(canonicalBytes(this.domain, fields), keypair.secretKey, { context: this.context });
    return { fields, signature: bytesToBase64(signature) };
  }

  private accepts(fields: unknown): fields is Fields {
    const rules = Object.entries(this.rules) as Array<[string, Rule]>;
    return hasExactly(fields, rules.map(([key]) => key)) && rules.every(([key, rule]) => rule(fields[key]));
  }

  /** Checks the shape of untrusted JSON, and nothing about who signed it. */
  isWellFormed(value: unknown, more: string[] = []): value is SignedSessionMessage<Fields> {
    return (
      hasExactly(value, ["fields", "signature", ...more]) &&
      this.accepts(value.fields) &&
      isBase64Of(value.signature, ML_DSA65_SIGNATURE_LEN)
    );
  }

  /** Only for a message that `isWellFormed` accepted. */
  isSignedBy({ fields, signature }: SignedSessionMessage<Fields>, publicKey: string | Uint8Array): boolean {
    const key = typeof publicKey === "string" ? base64ToBytes(publicKey) : publicKey;
    return verifyMlDsa65(base64ToBytes(signature), canonicalBytes(this.domain, fields), key, { context: this.context });
  }
}

const isKey: Rule = (value) => isBase64Of(value, ML_DSA65_PUBLIC_KEY_LEN);
const session = { network: isNetwork, sessionId: isHash, facilitator: isAddress };
const OPEN = new MessageKind<SessionOpenFields>("pq402-session-open-v1", "pq402-session-open", {
  network: isNetwork,
  facilitator: isAddress,
  sessionPublicKey: isKey,
  depositTransaction: isHash,
  cap: isAmount,
  expiresAt: isTime,
});
const VOUCHER = new MessageKind<SessionVoucherFields>("pq402-session-voucher-v1", "pq402-session-voucher", {
  ...session,
  nonce: isCount,
  amount: isAmount,
  endpoint: text(/^[a-z0-9][a-z0-9/_-]{0,63}$/),
  requestHash: isHash,
});
const CLOSE = new MessageKind<SessionCloseFields>("pq402-session-close-v1", "pq402-session-close", session);
const STATEMENT = new MessageKind<SessionStatementFields>("pq402-session-statement-v1", "pq402-session-statement", {
  ...session,
  payer: isAddress,
  cap: isAmount,
  calls: isCount,
  spent: isAmount,
  refunded: isAmount,
  depositTransaction: isHash,
  refundTransaction: orNull(isHash),
  finalVoucherHash: orNull(isHash),
  closedAt: isTime,
});

const no = (reason: string): SessionCheck => ({ valid: false, reason });

/** The session's ID is the hash of what its key signed, so nobody can choose one or reuse it for other terms. */
export const sessionIdOf = (fields: SessionOpenFields): string => OPEN.hash(fields);
export const sessionVoucherHash = (fields: SessionVoucherFields): string => VOUCHER.hash(fields);
export const sessionStatementHash = (fields: SessionStatementFields): string => STATEMENT.hash(fields);
/** With a `kemPublicKey`, the voucher also covers the key that the answer is encrypted to, so nobody can swap or remove it. */
export const sessionRequestHash = (endpoint: string, input: unknown = {}, kemPublicKey?: string): string =>
  canonicalHashHex("pq402-session-request-v1", kemPublicKey === undefined ? { endpoint, input } : { endpoint, input, kemPublicKey });

export function signSessionOpen(fields: Omit<SessionOpenFields, "sessionPublicKey">, sessionKey: MlDsaKeypair): SignedSessionOpen {
  return OPEN.sign({ ...fields, sessionPublicKey: bytesToBase64(sessionKey.publicKey) }, sessionKey);
}
export const signSessionVoucher = (fields: SessionVoucherFields, sessionKey: MlDsaKeypair): SignedSessionVoucher =>
  VOUCHER.sign(fields, sessionKey);
export const signSessionClose = (fields: SessionCloseFields, sessionKey: MlDsaKeypair): SignedSessionClose =>
  CLOSE.sign(fields, sessionKey);
export function signSessionStatement(fields: SessionStatementFields, receiptKey: MlDsaKeypair): SignedSessionStatement {
  return { ...STATEMENT.sign(fields, receiptKey), publicKey: bytesToBase64(receiptKey.publicKey) };
}

/** Takes untrusted JSON. Doesn't check the deposit, the cap's range or the clock. */
export function verifySessionOpen(open: unknown, expected: { network?: string; facilitator?: string } = {}): SessionCheck {
  if (!OPEN.isWellFormed(open)) return no("invalid_open");
  const { fields } = open;
  if (expected.network !== undefined && fields.network !== expected.network) return no("network_mismatch");
  if (expected.facilitator !== undefined && fields.facilitator !== expected.facilitator) return no("facilitator_mismatch");
  return OPEN.isSignedBy(open, fields.sessionPublicKey) ? { valid: true } : no("invalid_signature");
}

export interface ExpectedSession {
  /** The session's ML-DSA-65 key from when it was opened, never one that comes with the message. */
  publicKey: string | Uint8Array;
  network: string;
  sessionId: string;
  facilitator: string;
}

function sessionProblem(fields: SessionCloseFields, expected: ExpectedSession): string | null {
  if (fields.network !== expected.network) return "network_mismatch";
  if (fields.sessionId !== expected.sessionId) return "session_mismatch";
  if (fields.facilitator !== expected.facilitator) return "facilitator_mismatch";
  return null;
}

/**
 * Takes untrusted JSON, and checks that this session's key signed the voucher for exactly this call.
 * Whether its nonce and amount are next in line is for `applySessionVoucher`.
 */
export function verifySessionVoucher(
  voucher: unknown,
  expected: ExpectedSession & { endpoint: string; input?: unknown; /** From the request, in base64. */ kemPublicKey?: string },
): SessionCheck {
  if (!VOUCHER.isWellFormed(voucher)) return no("invalid_voucher");
  const { fields } = voucher;
  const problem = sessionProblem(fields, expected);
  if (problem) return no(problem);
  if (fields.endpoint !== expected.endpoint) return no("endpoint_mismatch");
  if (fields.requestHash !== sessionRequestHash(expected.endpoint, expected.input, expected.kemPublicKey)) return no("request_mismatch");
  return VOUCHER.isSignedBy(voucher, expected.publicKey) ? { valid: true } : no("invalid_signature");
}

export function verifySessionClose(close: unknown, expected: ExpectedSession): SessionCheck {
  if (!CLOSE.isWellFormed(close)) return no("invalid_close");
  const problem = sessionProblem(close.fields, expected);
  if (problem) return no(problem);
  return CLOSE.isSignedBy(close, expected.publicKey) ? { valid: true } : no("invalid_signature");
}

/** Without `expectedPublicKey` this shows only that the statement is intact, not whose it is. */
export function verifySessionStatement(statement: unknown, expectedPublicKey?: string | Uint8Array): SessionCheck {
  if (!STATEMENT.isWellFormed(statement, ["publicKey"])) return no("invalid_statement");
  const { publicKey } = statement as SignedSessionStatement;
  if (!isKey(publicKey)) return no("invalid_statement");
  const expected = expectedPublicKey instanceof Uint8Array ? bytesToBase64(expectedPublicKey) : expectedPublicKey;
  if (expected !== undefined && publicKey !== expected) return no("facilitator_key_mismatch");
  return STATEMENT.isSignedBy(statement, publicKey) ? { valid: true } : no("invalid_signature");
}
