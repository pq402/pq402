import {
  applySessionVoucher, ASSET_SOL, decodeKemPublicKey, encryptPaidResponse, newSessionLedger, sessionIdOf, sessionVoucherHash, signDeliveryReceipt, signSessionStatement, verifySessionClose, verifySessionOpen, verifySessionVoucher,
  type Facilitator, type PaymentPayload, type SessionTerms, type SessionView, type SignedSessionClose, type SignedSessionOpen, type SignedSessionStatement, type SignedSessionVoucher,
} from '@pq402xyz/sdk';
import { getFacilitator } from './facilitator';
import { BadSessionInput, prepareCall } from './session-calls';
import { canPay, checkDeposit, findTransaction, holderAddress, isConfirmed, isLost, isRecent, settleDeposit } from './session-deposit';
import { buildRefund, deliverRefund, RefundBlocked } from './session-refund';
import { SESSION_ENDPOINTS, SESSION_LIMITS, type SessionEndpoint } from './session-rules';
import {
  claimDeposit, createSession, depositClaimedAt, depositHolder, readSession, refuseDeposit, refundableUntil, swapState,
  type SessionState, type SessionTermsRecord, type StoredSession,
} from './session-store';

/**
 * A refusal with its HTTP status. `charged` is false when the request certainly cost nothing, and `unknown` when sending the
 * identical request again is the way to find out.
 */
export class SessionRefusal extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly charged: false | 'unknown' = false, readonly more: object = {}) { super(message); }
}
const storeDown = () => new SessionRefusal(503, 'session_store_unavailable', 'The session store did not answer. Send the identical request again.', 'unknown');
const edgenetDown = () => new SessionRefusal(503, 'edgenet_unavailable', 'The test network did not answer. Send the identical request again.', 'unknown');
const orElse = <T>(work: Promise<T>, failure: () => SessionRefusal): Promise<T> => work.catch(() => { throw failure(); });

/** Enough for every request of one client that raced with others for the same session. */
const MAX_TRIES = 6;

export const sessionTerms = (): SessionTerms => ({
  minCap: String(SESSION_LIMITS.minCap), maxCap: String(SESSION_LIMITS.maxCap),
  maxLifetimeSeconds: SESSION_LIMITS.maxLifetimeSeconds, refundWindowSeconds: SESSION_LIMITS.refundWindowSeconds, minRefund: String(SESSION_LIMITS.minRefund),
  serverTime: new Date().toISOString(),
  endpoints: Object.fromEntries(Object.entries(SESSION_ENDPOINTS).map(([name, { lamports }]) => [name, String(lamports)])),
});

export const isCap = (value: unknown): value is string =>
  typeof value === 'string' && /^[1-9][0-9]{0,11}$/.test(value) && Number(value) >= SESSION_LIMITS.minCap && Number(value) <= SESSION_LIMITS.maxCap;

function view({ terms, state: { ledger } }: Pick<StoredSession, 'terms' | 'state'>): SessionView {
  return {
    id: terms.id, status: ledger.status, payer: terms.payer, facilitator: terms.facilitator,
    cap: terms.cap, spent: ledger.spent, remaining: String(BigInt(terms.cap) - BigInt(ledger.spent)), nonce: ledger.nonce, calls: ledger.calls,
    expiresAt: terms.expiresAt, refundableUntil: terms.refundableUntil, depositTransaction: terms.depositTransaction,
  };
}

/** Signed again from what was stored, so a repeated request gets a receipt with the same hash. */
const receiptFor = (facilitator: Facilitator, terms: SessionTermsRecord) => signDeliveryReceipt({
  mode: terms.network, network: terms.network, transaction: terms.depositTransaction, payer: terms.payer, payTo: terms.facilitator,
  amount: terms.cap, asset: ASSET_SOL, resource: terms.resource, settledAt: terms.settledAt,
}, facilitator.keys.mldsa65);

/**
 * Settles the deposit and stores the session. The deposit is reserved under the session's ID before it is sent, and the ID is the
 * hash of what the session key signed. So a repeat of the same signed request can finish a session whose deposit settled but
 * wasn't stored, and nobody else can claim that deposit.
 */
export async function openSession(open: SignedSessionOpen, paymentPayload: PaymentPayload, resource: string) {
  const started = Date.now();
  const facilitator = getFacilitator();
  const checked = verifySessionOpen(open, { network: facilitator.network, facilitator: holderAddress(facilitator) });
  if (!checked.valid) throw new SessionRefusal(checked.reason === 'invalid_open' ? 400 : 403, checked.reason!, 'The signed open request is not valid for this facilitator.');
  const { fields } = open;
  if (!isCap(fields.cap)) throw new SessionRefusal(400, 'invalid_cap', `The cap must be from ${SESSION_LIMITS.minCap} to ${SESSION_LIMITS.maxCap} lamports.`);

  const deposit = await checkDeposit(paymentPayload, fields.cap);
  if ('problem' in deposit) throw new SessionRefusal(402, 'invalid_deposit', `The facilitator refused the deposit: ${deposit.problem}.`, false, { reason: deposit.problem });
  if (deposit.transaction !== fields.depositTransaction) throw new SessionRefusal(403, 'deposit_mismatch', 'The session key signed for another deposit.');
  if (deposit.lamports !== BigInt(fields.cap)) throw new SessionRefusal(403, 'deposit_mismatch', 'The deposit must be exactly the cap.');

  const id = sessionIdOf(fields);
  const answer = (session: Pick<StoredSession, 'terms' | 'state'>, repeated: boolean) => ({ ok: true, session: view(session), receipt: receiptFor(facilitator, session.terms), repeated });
  const existing = await orElse(readSession(id), storeDown);
  if (existing) return answer(existing, true);

  const more = { transaction: deposit.transaction };
  const used = (charged: false | 'unknown' = false) => new SessionRefusal(409, 'deposit_already_used', 'This deposit has already been used.', charged);
  const expired = () => new SessionRefusal(409, 'deposit_expired', 'The deposit’s blockhash has expired. Nothing was paid. Sign a new one.');
  const unconfirmed = () => new SessionRefusal(503, 'deposit_unconfirmed', 'The deposit isn’t confirmed yet. Send the identical request again. It can’t be paid twice.', 'unknown', more);
  const readHolder = () => orElse(depositHolder(deposit.transaction, id), storeDown);
  const seen = await readHolder();
  /**
   * For a refusal that says nothing was paid. An identical request may have reserved the deposit since this one looked, or be
   * about to. This finds out about the first and stops the second, in one step. `refuseDeposit` says which requests it can't stop.
   */
  const forFree = async (refusal: SessionRefusal) => {
    if (await orElse(refuseDeposit(deposit.transaction, seen), storeDown)) return refusal;
    return (await readHolder()).who === 'other' ? used() : unconfirmed();
  };

  const holder = seen.who;
  if (holder === 'other') throw used();
  // A repeat overtook this request and was told that nothing was paid, so this one doesn't pay.
  if (seen.refusedAt !== null && seen.refusedAt > started) throw unconfirmed();
  const { rpc } = facilitator;
  const landed = await orElse(findTransaction(rpc, deposit.transaction), edgenetDown);

  // On the chain, and reserved by nobody. If no request reserved it just now, only an expired claim could say who used it.
  if (holder === 'none' && landed) throw (await readHolder()).who === 'ours' ? unconfirmed() : used('unknown');
  if (holder === 'none') {
    // Nothing was sent for this session yet, so everything can still be refused for free.
    const lifetime = Date.parse(fields.expiresAt) - Date.now();
    // A minute of tolerance for the client's clock and the time the request took.
    if (lifetime < SESSION_LIMITS.minLifetimeSeconds * 1000 || lifetime > (SESSION_LIMITS.maxLifetimeSeconds + 60) * 1000) {
      throw await forFree(new SessionRefusal(400, 'invalid_expiry', `A session lasts from ${SESSION_LIMITS.minLifetimeSeconds} to ${SESSION_LIMITS.maxLifetimeSeconds} seconds.`));
    }
    // Reservations outlast a blockhash by a day. So a recent deposit that nobody has reserved was never sent by any route here.
    if (!(await orElse(isRecent(rpc, deposit.blockhash), edgenetDown))) throw await forFree(expired());
    // Asked before the deposit is reserved, because afterwards a failure can't be told from an identical request that did send it.
    if (!(await orElse(canPay(rpc, deposit), edgenetDown))) {
      throw await forFree(new SessionRefusal(402, 'deposit_not_settled', 'The wallet doesn’t have enough test SOL for the deposit, so nothing was paid.', false, more));
    }
  } else if (!landed && (await isLost(rpc, deposit, await orElse(depositClaimedAt(deposit.transaction), storeDown)))) throw expired();
  if (landed && isConfirmed(landed) && landed.err) throw new SessionRefusal(409, 'deposit_failed', 'The deposit failed on the test network, so nothing was paid.');

  if (!landed || !isConfirmed(landed)) {
    const { result, claim } = await settleDeposit(paymentPayload, fields.cap, id, seen);
    if (!result.success) {
      if (result.errorReason === 'payment_store_unavailable') throw storeDown();
      if (claim === 'other' && holder === 'none') throw used();
      // Even if this request sent nothing, an identical one may have. A repeat finds out, at the latest when the blockhash has expired.
      throw unconfirmed();
    }
  }

  // The deposit has to be this session's still. A server of an earlier version may have given the claim back meanwhile.
  const current = await readHolder();
  if (current.who !== 'ours' && (await orElse(claimDeposit(deposit.transaction, id, current), storeDown)) !== 'claimed') throw unconfirmed();

  const now = Date.now();
  const terms: SessionTermsRecord = {
    id, network: fields.network, facilitator: fields.facilitator, payer: deposit.payer, publicKey: fields.sessionPublicKey, cap: fields.cap, expiresAt: fields.expiresAt,
    depositTransaction: deposit.transaction, resource, settledAt: new Date(now).toISOString(), refundableUntil: refundableUntil(fields.expiresAt, now),
  };
  const state: SessionState = { ledger: newSessionLedger(fields.cap, fields.expiresAt), lastResult: null, closedAt: null, refund: null, statement: null };
  if (await orElse(createSession(terms, state), storeDown)) return answer({ terms, state }, false);
  const other = await orElse(readSession(id), storeDown);
  if (!other) throw storeDown();
  return answer(other, true);
}

async function load(id: string): Promise<StoredSession> {
  const session = await orElse(readSession(id), storeDown);
  if (!session) throw new SessionRefusal(404, 'session_not_found', 'There is no such session.');
  return session;
}
const expected = ({ terms }: StoredSession) => ({ publicKey: terms.publicKey, network: terms.network, sessionId: terms.id, facilitator: terms.facilitator });

const REFUSALS = {
  session_closed: [410, 'The session is closed.'],
  session_expired: [410, 'The session has expired. Close it to get the unspent balance back.'],
  voucher_replayed: [409, 'This voucher was already used, and a later one has been accepted.'],
  nonce_not_increasing: [409, 'The nonce must be higher than that of the last accepted voucher.'],
  cap_exceeded: [403, 'The voucher claims more than the session’s cap.'],
  amount_not_increasing: [409, 'The amount must be higher than that of the last accepted voucher.'],
  amount_mismatch: [409, 'The amount must be the last accepted amount plus the price of this call.'],
} as const;

/**
 * One paid call. The voucher is checked, then the result is prepared, and only then is the voucher accepted, in one atomic step.
 * So a failed lookup costs nothing, and calls that arrive together can't share a balance.
 * With a `kemPublicKey`, which the voucher has to cover, the result leaves only encrypted, bound to the voucher's hash.
 */
export async function callSession(endpoint: SessionEndpoint, input: Record<string, unknown>, voucher: SignedSessionVoucher, kemPublicKey?: string) {
  let publicKey: Uint8Array | null = null;
  try { if (kemPublicKey !== undefined) publicKey = decodeKemPublicKey(kemPublicKey); } catch {
    throw new SessionRefusal(400, 'invalid_kem_public_key', 'kemPublicKey must be an ML-KEM-768 public key in base64.');
  }
  const answer = async (body: string) => (publicKey ? { encrypted: await encryptPaidResponse({ publicKey, receiptId: sessionVoucherHash(voucher.fields), body }) } : { result: JSON.parse(body) as object });
  let work: ReturnType<typeof prepareCall>;
  try { work = prepareCall(endpoint, input); } catch (error) {
    if (error instanceof BadSessionInput) throw new SessionRefusal(400, 'invalid_input', error.message);
    throw error;
  }
  let session = await load(voucher.fields.sessionId);
  const checked = verifySessionVoucher(voucher, { ...expected(session), endpoint, input, kemPublicKey });
  if (!checked.valid) throw new SessionRefusal(checked.reason === 'invalid_voucher' ? 400 : 403, checked.reason!, 'This voucher was not signed by the session’s key for this call.');

  const price = SESSION_ENDPOINTS[endpoint].lamports;
  let result: object | null = null;
  for (let i = 0; i < MAX_TRIES; i += 1) {
    const decision = applySessionVoucher(session.state.ledger, voucher.fields, price);
    if (decision.outcome === 'refuse') {
      const [status, message] = REFUSALS[decision.code];
      throw new SessionRefusal(status, decision.code, message, false, { session: view(session) });
    }
    if (decision.outcome === 'repeat') {
      return { ok: true, endpoint, ...(await answer(session.state.lastResult!)), charged: String(price), repeated: true, session: view(session) };
    }
    try { result ??= await work(getFacilitator().rpc); } catch {
      throw new SessionRefusal(503, 'resource_unavailable', 'The lookup failed, so the voucher was not used.');
    }
    const state = { ...session.state, ledger: decision.ledger, lastResult: JSON.stringify(result) } satisfies SessionState;
    if (await orElse(swapState(session, state), storeDown)) {
      return { ok: true, endpoint, ...(await answer(state.lastResult)), charged: String(price), repeated: false, session: view({ ...session, state }) };
    }
    session = await load(voucher.fields.sessionId);
  }
  throw new SessionRefusal(503, 'session_busy', 'Too many calls arrived for this session at once. Send the identical request again.', 'unknown');
}

/**
 * Stops new calls, sends back what is left and signs the final account. Every step is stored before the next one starts, so a
 * close that was cut short goes on where it stopped.
 */
export async function closeSession(close: SignedSessionClose) {
  let session = await load(close.fields.sessionId);
  const checked = verifySessionClose(close, expected(session));
  if (!checked.valid) throw new SessionRefusal(checked.reason === 'invalid_close' ? 400 : 403, checked.reason!, 'This session’s key did not sign the request.');

  const facilitator = getFacilitator();
  let replaced = false;
  for (let i = 0; i < 2 * MAX_TRIES; i += 1) {
    const { terms, state } = session;
    const save = async (next: SessionState) => {
      session = (await orElse(swapState(session, next), storeDown)) ? { ...session, state: next, text: JSON.stringify(next) } : await load(terms.id);
    };
    const left = BigInt(terms.cap) - BigInt(state.ledger.spent);
    const refundIsDue = left >= BigInt(SESSION_LIMITS.minRefund);
    const pending = (code: string, message: string, status = 503, more = {}) => new SessionRefusal(status, code, message, status === 503 ? 'unknown' : false, { session: view(session), refund: { transaction: state.refund?.transaction ?? null, lamports: left.toString() }, ...more });

    if (state.ledger.status === 'open') {
      await save({ ...state, lastResult: null, closedAt: new Date().toISOString(), ledger: { ...state.ledger, status: 'closing' } });
    } else if (state.ledger.status === 'closed') {
      return { ok: true, session: view(session), statement: state.statement! };
    } else if (!refundIsDue) {
      await save(finished(facilitator, session, null));
    } else if (!state.refund) {
      try {
        const refund = await buildRefund(facilitator, terms.id, terms.payer, left);
        // Stored before it is sent. If another request stored one first, that one is sent instead.
        await save({ ...state, refund });
      } catch (error) {
        if (error instanceof SessionRefusal) throw error;
        if (error instanceof RefundBlocked) {
          throw pending('refund_blocked', `The payer’s account would hold less than Solana allows. Add ${error.missingLamports} lamports to it, then close again.`, 409, { missingLamports: String(error.missingLamports) });
        }
        throw pending('refund_pending', 'The session is closed, but the test network did not answer. Send the identical request again for the refund.');
      }
    } else {
      const outcome = await deliverRefund(facilitator.rpc, state.refund);
      if (outcome === 'landed') await save(finished(facilitator, session, state.refund.transaction));
      else if (outcome === 'lost' && !replaced) {
        replaced = true;
        await save({ ...state, refund: null });
      } else throw pending('refund_pending', 'The session is closed and its refund is sent, but not confirmed yet. Send the identical request again. It can’t be paid twice.');
    }
  }
  throw new SessionRefusal(503, 'session_busy', 'Too many requests arrived for this session at once. Send the identical request again.', 'unknown');
}

function finished(facilitator: Facilitator, { terms, state }: StoredSession, refundTransaction: string | null): SessionState {
  const { ledger, closedAt } = state;
  const statement: SignedSessionStatement = signSessionStatement({
    network: terms.network, sessionId: terms.id, facilitator: terms.facilitator, payer: terms.payer, cap: terms.cap, calls: ledger.calls, spent: ledger.spent,
    refunded: refundTransaction ? String(BigInt(terms.cap) - BigInt(ledger.spent)) : '0', depositTransaction: terms.depositTransaction, refundTransaction,
    finalVoucherHash: ledger.lastVoucherHash, closedAt: closedAt!,
  }, facilitator.keys.mldsa65);
  return { ...state, ledger: { ...ledger, status: 'closed' }, refund: null, statement };
}
