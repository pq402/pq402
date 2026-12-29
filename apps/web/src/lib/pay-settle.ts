import {
  bytesToHex, orderDigest, signDeliveryReceipt, verifyCheckoutReceipt, utf8ToBytes, sha256Hash, verifySessionOpen,
  type CheckoutReceipt, type DeliveryReceiptFields, type EdgenetRpc, type EncryptedResponse, type SignedDeliveryReceipt, type SignedSessionOpen, NETWORK_EDGENET_PQ,
} from '@pq402xyz/sdk';
import { getFacilitator } from './facilitator';
import { recordSettlement } from './feed';
import { chainDown, checkAuthorization, checkLanded, checkSigned, envelope, isAuthorizationFor, isAuthorizedOnChain, isMainnet, lastValidHeight, look, readPayment, rpcFor, send, type CheckedPayment, type OfferedPayment } from './pay-chain';
import { mayPass } from './pay-charged';
import { isObject, needsCustomer } from './pay-input';
import { later } from './pay-later';
import { buildOrder } from './pay-order';
import { settleQr, sweepQr } from './pay-qr';
import {
  parse, type AttemptRecord, type CheckoutRecord, type FinishedAttempt, type LiveAttempt, type OrderLock, type PaymentRecord, type PricedOrder, type QrRecord, type SentAttempt, type Stored, type StoredCustomer,
} from './pay-records';
import { invalid, orElse, outcomeUnknown, PayRefusal, storeDown } from './pay-refusal';
import { DIGEST, PAY_KEEP } from './pay-rules';
import { freeCheckout, refusalFor, settleCheckout, statusOf } from './pay-state';
import { ANY, commit, due, KEEP_TTL, mainnetClaim, payKeys, read, type Change, type IndexChange } from './pay-store';
import { assertOpens, deliver, vaultDown, type Delivery } from './pay-vault';
import { deliverWebhook, pendingWebhook } from './pay-webhook';

/** Enough for every request that raced with others for the same checkout. */
const MAX_TRIES = 8;
const WAIT_MS = 30_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const hashText = (value: string) => bytesToHex(sha256Hash(utf8ToBytes(value)));
export const lockKey = ({ account, orderId }: { account: string; orderId: string | null }) => (orderId === null ? null : payKeys.orderLock(account, hashText(orderId)));
/** Milliseconds, and a random fraction so that two servers' entries of one moment have different places. One server's stay in order. */
export function score(): number {
  const next = Date.now() * 1000 + Math.floor(Math.random() * 500);
  lastScore = next <= lastScore && next > lastScore - 1000 ? lastScore + 1 : next;
  return lastScore;
}
let lastScore = 0;
const keepOf = (record: CheckoutRecord) => (record.kind === 'link' ? KEEP_TTL : record.paid ? undefined : PAY_KEEP.unpaidSession);

export interface LoadedCheckout extends Stored<CheckoutRecord> { lock: Stored<OrderLock> | null }
export async function loadCheckout(id: string): Promise<LoadedCheckout | null> {
  const record = parse<CheckoutRecord>((await read([payKeys.checkout(id)]))[0]);
  if (!record) return null;
  const key = lockKey(record.value);
  return { ...record, lock: key ? parse<OrderLock>((await read([key]))[0]) : null };
}
export async function mustLoad(id: string): Promise<LoadedCheckout> {
  const checkout = await orElse(loadCheckout(id), storeDown);
  if (!checkout) throw new PayRefusal(404, 'checkout_not_found', 'There is no such checkout.');
  return checkout;
}
export const currentStatus = ({ value, lock }: LoadedCheckout) => statusOf(value, lock?.value ?? null);

// ---------------------------------------------------------------------------------------------------------------------
// What is paid

/** The order that a payment is for. The stored one decides, so a promo code that has changed since has no effect. */
async function orderFor(record: CheckoutRecord, digest: unknown, credit: unknown): Promise<{ order: PricedOrder; digest: string; isBase: boolean; late: boolean; /** The wallet that has paid this discounted order. */ paidBy?: string | null }> {
  if (digest !== undefined && (typeof digest !== 'string' || !DIGEST.test(digest))) throw invalid('invalid_orderDigest', 'orderDigest must be 64 lowercase hex characters.');
  if (record.terms.mode === 'agent-credits' && credit !== undefined && !record.fulfillment) {
    // Everything that the order depends on is in the request.
    const signed = signedCredit(record, credit);
    const order: PricedOrder = { checkoutId: record.id, order: buildOrder(record, { credit: signed }), customer: null, credit: signed, pricedAt: new Date().toISOString() };
    const own = orderDigest(order.order);
    if (!needsCustomer(record.terms.customerFields) && (digest === undefined || digest === own)) return { order, digest: own, isBase: false, late: false };
  }
  const base = basePrice(record);
  const baseDigest = orderDigest(base.order);
  if (digest === undefined || digest === baseDigest) {
    if (record.terms.mode === 'agent-credits') throw new PayRefusal(400, 'credit_required', 'Send the signed session open as credit, so that the seller can honor it.');
    if (needsCustomer(record.terms.customerFields)) throw new PayRefusal(400, 'customer_required', 'The seller asks for customer details. Send them as customer first, and pay the order in that answer.');
    // Its order has to name a key. Without one there would be nobody to deliver to.
    if (record.fulfillment) throw keyRequired();
    return { order: base, digest: baseDigest, isBase: true, late: false };
  }
  const [text, paidBy] = await orElse(read([payKeys.order(digest), payKeys.discountPaid(digest)]), storeDown);
  const stored = parse<PricedOrder>(text);
  if (!stored || stored.value.checkoutId !== record.id) throw orderUnknown();
  return { order: stored.value, digest, isBase: false, late: Date.now() - Date.parse(stored.value.pricedAt) > PAY_KEEP.orderValid * 1000, paidBy };
}
export const orderUnknown = () => new PayRefusal(410, 'order_expired', 'This order isn’t known any more. Ask for the terms again.');
/** In place of a wallet, so no wallet can name the order again. */
const BY_QR = 'qr';
/** A discount belongs to whoever priced the order, and another wallet can read its digest in the receipt. */
const isTaken = (paidBy: string | null | undefined, payer: string) => Boolean(paidBy) && paidBy !== payer;
export const basePrice = (record: CheckoutRecord): PricedOrder => ({ checkoutId: record.id, order: buildOrder(record), customer: null, credit: null, pricedAt: new Date().toISOString() });

export const keyRequired = () => new PayRefusal(400, 'fulfillment_key_required', 'This checkout includes instant access. Make an ML-KEM-768 key, send its public key as kemPublicKey without a payment, and pay the order in that answer. payCheckout in @pq402xyz/sdk 0.8.0 or later does this.');

const CLOCK_TOLERANCE_MS = 15 * 60_000;
/** The buyer's session key signs who honors the credit, how much it is and which payment bought it. */
export function signedCredit({ terms }: CheckoutRecord, value: unknown): SignedSessionOpen {
  if (terms.mode !== 'agent-credits') throw invalid('invalid_credit', 'This checkout doesn’t sell credits.');
  if (!isObject(value) || !isObject(value.fields)) throw invalid('invalid_credit', 'credit must be a signed session open.');
  const checked = verifySessionOpen(value, { network: NETWORK_EDGENET_PQ, facilitator: terms.payTo });
  if (!checked.valid) throw invalid('invalid_credit', `The signed session open was refused: ${checked.reason}. Its facilitator must be the seller’s payTo.`);
  const open = value as unknown as SignedSessionOpen;
  if (open.fields.cap !== terms.subtotal) throw invalid('invalid_credit', 'The cap must be the total.');
  const off = Date.parse(open.fields.expiresAt) - Date.now() - terms.creditLifetimeSeconds! * 1000;
  if (Math.abs(off) > CLOCK_TOLERANCE_MS) throw invalid('invalid_credit', `expiresAt must be ${terms.creditLifetimeSeconds} seconds from now.`);
  return open;
}

// ---------------------------------------------------------------------------------------------------------------------
// The payment

export interface PaidAnswer { ok: true; id: string; order: CheckoutReceipt['order']; receipt: SignedDeliveryReceipt; customerSalt?: string; redirectUrl?: string; /** Only the key that the order names can open it. */ fulfillment?: EncryptedResponse; repeated: boolean }

/**
 * Settles one payment for a checkout. The payment is written down before anything is sent, and the write is refused if the
 * checkout, the transaction or the seller's order has changed in between. From then on, any request can finish it.
 * `onSendable` is called once every signature is right, so before the payment can be sent.
 */
export async function settlePayment(id: string, body: { paymentPayload: unknown; orderDigest?: unknown; credit?: unknown; fulfillmentClaim?: unknown }, resource: string, onSendable: (transaction: string) => void = () => undefined): Promise<PaidAnswer> {
  let checkout = await mustLoad(id);
  const { terms } = checkout.value;
  const payment: OfferedPayment = { ...readPayment(body.paymentPayload, terms.network), claim: body.fulfillmentClaim };
  const deadline = Date.now() + WAIT_MS;
  /** A refusal from before this request that no longer has to hold. */
  let passed: string | null = null;

  for (let i = 0; i < MAX_TRIES; i += 1) {
    if (i > 0) checkout = await mustLoad(id);
    const [text, refused] = await orElse(read([payKeys.attempt(payment.transaction), payKeys.refused(payment.transaction)]), outcomeUnknown);
    if (i === 0 && mayPass(refused!)) passed = refused!;
    const known = parse<AttemptRecord>(text);
    if (known && !(await landedAfterAll(known.value, terms.network))) return answerKnown(checkout.value, known, payment, body.orderDigest, deadline);
    const priced = await orderFor(checkout.value, body.orderDigest, body.credit);
    const { order } = priced.order;
    if (priced.order.credit && priced.order.credit.fields.depositTransaction !== payment.transaction) throw new PayRefusal(403, 'credit_mismatch', 'The session key signed for another payment.');

    if (payment.wire !== null) {
      // All but the expiry, which can't be judged before the chain says whether the transfer has landed.
      const checked = await checkSigned(order, priced.digest, priced.isBase, resource, payment, 0);
      onSendable(payment.transaction);
      const rpc = await rpcFor(terms.network);
      const already = await orElse(look(rpc, terms.network, payment.transaction, Infinity), () => chainDown(terms.network));
      if (already === 'absent') {
        if (isMainnet(terms.network)) checkAuthorization(payment.authorization!, order, priced.digest, priced.isBase, resource);
        const started = await begin(checkout, priced, payment, checked, resource, rpc, passed);
        // `begin` writes nothing down after a refusal. If the reason for it still holds, `begin` has just said so again.
        if (!started && refused && refused !== passed) throw new PayRefusal(402, 'payment_refused', 'This payment was refused before it was sent, so nothing was paid. Sign a new one.');
        if (!started) continue;
        return answer(checkout.value, await drive(started, deadline, true), false, priced.order.customer);
      }
      // Edgenet payments need PQ402's signature, so one that is on-chain without a record here has paid for something else.
      if (!isMainnet(terms.network)) throw usedElsewhere();
      if (already === 'failed') throw new PayRefusal(402, 'transaction_failed', 'The transfer failed on Mainnet, so the seller got nothing.');
    }
    if (terms.requireQavviCapsule && payment.authorization!.fields.qavviCapsuleReview === undefined) throw reviewRequired('unknown');
    if (terms.requireQavviCapsule && payment.authorization!.fields.transactionDigest === undefined) throw digestRequired('unknown');
    const checked = await checkLanded(order, priced.digest, priced.isBase, resource, payment);
    return answer(checkout.value, await record(landedAttempt(checkout.value, priced, payment, checked, resource), checked.amount), false, priced.order.customer);
  }
  throw outcomeUnknown('checkout_busy', 'Too many requests arrived for this checkout at once. Send the identical request again.');
}
export const usedElsewhere = (landed?: string) =>
  new PayRefusal(409, 'payment_already_used', 'This payment has already been used for something else.', landed === undefined ? false : 'unknown', landed === undefined ? undefined : { transaction: landed });
const reviewRequired = (charged: false | 'unknown' = false) =>
  new PayRefusal(403, 'qavvi_review_required', 'The seller asks for a review by the optional @qavvi/capsules. The authorization names none.', charged);
/** Without it, the review's challenge would cover only the terms. SDKs before 0.8.0 don't send one. */
const digestRequired = (charged: false | 'unknown' = false) =>
  new PayRefusal(403, 'transaction_digest_required', 'With the review that the seller asks for, the authorization has to name the digest of the exact transaction. Update @pq402xyz/sdk to 0.8.0 or later.', charged);

/** A request for a payment that is already written down. It can be the same request again, or someone else with the same transaction. */
async function answerKnown(record: CheckoutRecord, known: Stored<AttemptRecord>, payment: OfferedPayment, digest: unknown, deadline: number): Promise<PaidAnswer> {
  const { value } = known;
  if (value.checkoutId !== record.id || (digest !== undefined && digest !== value.digest)) throw usedElsewhere();
  // On Mainnet the transaction is public, and the authorization is what only the payer has.
  if (value.authorizationHash !== null) {
    if (!isAuthorizationFor(payment.authorization!, value.authorizationHash)) throw new PayRefusal(402, 'authorization_not_in_transaction', 'This authorization is for another payment.');
  }
  return answer(record, value.state === 'sent' ? await drive(known as Stored<SentAttempt>, deadline) : value, true, null);
}

/** A payer who has the signed transaction can still send it to Mainnet after it was given up here. Then the money has moved, and that counts. */
export async function landedAfterAll(attempt: AttemptRecord, network: CheckoutRecord['terms']['network']): Promise<boolean> {
  if (attempt.state !== 'dead' || attempt.problem === 'transaction_failed' || !isMainnet(network)) return false;
  const rpc = await rpcFor(network, 'unknown');
  return (await orElse(look(rpc, network, attempt.transaction, Infinity), () => chainDown(network, 'unknown'))) === 'landed';
}

/** Null if something has changed since the checkout was read. */
async function begin(checkout: LoadedCheckout, { order: priced, digest, late, paidBy }: Awaited<ReturnType<typeof orderFor>>, payment: OfferedPayment, checked: CheckedPayment, resource: string, rpc: EdgenetRpc, passed: string | null): Promise<Stored<SentAttempt> | null> {
  const { value: record } = checkout;
  const { terms } = record;
  if (terms.requireQavviCapsule && checked.review === null) throw reviewRequired();
  if (terms.requireQavviCapsule && !checked.bound) throw digestRequired();
  if (isTaken(paidBy, checked.payer)) throw orderUnknown();
  if (late) throw new PayRefusal(410, 'order_expired', 'This order was priced too long ago. Ask for the terms again.');
  const refusal = refusalFor(currentStatus(checkout));
  if (refusal) {
    // Someone else's payment may have failed in the meantime. Then there is room for this one.
    if (refusal.code === 'payment_processing' && (await releaseLive(record))) return null;
    throw refusal;
  }
  if (priced.fulfillment) assertOpens(record.id, priced.fulfillment.sealed);
  const validUntil = await orElse(lastValidHeight(rpc, checked.blockhash), () => chainDown(terms.network));
  if (validUntil === null) throw new PayRefusal(409, 'payment_expired', 'The payment’s blockhash has expired, so it can’t be sent. Nothing was paid. Sign a new one.');

  const attempt: SentAttempt = {
    v: 1, state: 'sent', transaction: payment.transaction, checkoutId: record.id, account: record.account, orderId: record.orderId, digest, order: priced.order, customer: priced.customer, credit: priced.credit, resource, ...(priced.fulfillment && { fulfillment: priced.fulfillment }),
    payer: checked.payer, wire: payment.wire!, authorizationHash: checked.authorizationHash, review: checked.review, ...(checked.verdict && { verdict: checked.verdict }), ...(checked.bound && { bound: checked.bound }), lastValidHeight: validUntil, startedAt: new Date().toISOString(), tries: 1,
  };
  const text = JSON.stringify(attempt);
  const claim = payKeys.claim(isMainnet(terms.network) ? `mainnet:${payment.transaction}` : payment.transaction);
  // The same record that every other route here checks, so one payment can't also buy something else.
  const taken: Change | null = isMainnet(terms.network)
    ? mainnetClaim(payment.transaction, (await orElse(read([claim]), outcomeUnknown))[0]!, record.id)
    : { key: claim, from: null, to: `pay:${record.id}`, ttl: PAY_KEEP.paymentClaim };
  if (!taken) throw usedElsewhere(payment.transaction);
  const done = await orElse(commit([
    { key: payKeys.attempt(payment.transaction), from: null, to: text },
    // Another request may have been told that this payment is free. Then it is never sent.
    { key: payKeys.refused(payment.transaction), from: passed, to: null },
    ...holdChanges(checkout, { kind: 'transaction', id: payment.transaction }),
    taken,
  ], [{ key: payKeys.unsettled, member: `transaction:${payment.transaction}`, score: Date.now() + FIRST_LOOK_MS }]), outcomeUnknown);
  if (done) return { value: attempt, text };
  const [holder, mine] = await orElse(read([claim, payKeys.attempt(payment.transaction)]), outcomeUnknown);
  if (!mine && holder && !isMainnet(terms.network)) throw usedElsewhere();
  return null;
}
/** A single-use session waits for one payment at a time. A link only has to be what it was. */
export function holdChanges({ value, text, lock }: LoadedCheckout, live: LiveAttempt): Change[] {
  const next = value.kind === 'link' ? value : { ...value, live };
  return [
    { key: payKeys.checkout(value.id), from: text, to: value.kind === 'link' ? text : JSON.stringify(next), ttl: keepOf(value) },
    ...(lock ? [{ key: lockKey(value)!, from: lock.text, to: lock.text, ttl: KEEP_TTL }] : []),
  ];
}

const landedAttempt = (record: CheckoutRecord, { order, digest }: { order: PricedOrder; digest: string }, payment: { transaction: string }, checked: CheckedPayment, resource: string): SentAttempt => ({
  v: 1, state: 'sent', transaction: payment.transaction, checkoutId: record.id, account: record.account, orderId: record.orderId, digest, order: order.order, customer: order.customer, credit: order.credit, resource, ...(order.fulfillment && { fulfillment: order.fulfillment }),
  payer: checked.payer, wire: '', authorizationHash: checked.authorizationHash, review: checked.review, ...(checked.verdict && { verdict: checked.verdict }), ...(checked.bound && { bound: checked.bound }), lastValidHeight: 0, startedAt: new Date().toISOString(), tries: 0,
});

export const FIRST_LOOK_MS = 45_000;
const PROBLEMS: Record<string, string> = {
  payment_expired: 'The payment didn’t land in time and no longer can. Nothing was paid. Sign a new one.',
  transaction_failed: 'The transfer failed on-chain, so the seller got nothing.',
  insufficient_funds: 'The paying wallet doesn’t hold enough, so nothing was sent.',
  blockhash_not_found: 'The network didn’t accept the payment’s blockhash, so nothing was sent. Sign a new one.',
  transaction_digest_mismatch: 'The transfer that landed isn’t the exact transaction that was authorized. Don’t pay again. Look it up on Mainnet and ask the seller.',
  transaction_refused: 'The network refused the transfer, so nothing was sent.',
};
export const problemMessage = (problem: string) => PROBLEMS[problem] ?? PROBLEMS.transaction_refused!;

/** Everything goes back to the payer from the stored receipt, so a repeated request gets exactly the same one. */
async function answer({ terms, orderId }: CheckoutRecord, result: AttemptRecord, repeated: boolean, customer: StoredCustomer | null): Promise<PaidAnswer> {
  if (result.state === 'sent') throw outcomeUnknown('payment_processing', 'The payment is sent, but not final yet. Send the identical request again. It can’t be paid twice.', { transaction: result.transaction });
  if (result.state === 'dead') throw new PayRefusal(402, result.problem ?? 'payment_expired', problemMessage(result.problem ?? 'payment_expired'), result.problem === 'transaction_digest_mismatch' ? 'unknown' : false, { transaction: result.transaction });
  const [text, delivery] = await orElse(read([payKeys.receipt(result.receiptId!), payKeys.fulfillment(result.receiptId!)]), outcomeUnknown);
  const receipt = parse<CheckoutReceipt>(text);
  if (!receipt) throw outcomeUnknown();
  const { id, order, receipt: signed } = receipt.value;
  const redirectUrl = terms.redirectUrl ?? terms.successUrl;
  const delivered = parse<Delivery>(delivery)?.value;
  // An Edgenet payment is public once it lands, so only the first answer has the salt. The payer also got it with the terms.
  return { ok: true, id, order, receipt: signed, ...(customer && orderId === null && { customerSalt: customer.salt }), ...(redirectUrl !== null && { redirectUrl }), ...(delivered && 'envelope' in delivered && { fulfillment: delivered.envelope }), repeated };
}

// ---------------------------------------------------------------------------------------------------------------------
// From sent to settled

const attemptText = async (transaction: string) => parse<AttemptRecord>((await read([payKeys.attempt(transaction)]))[0]);

/**
 * Finds out how a payment ended, and sends it again if it isn't on-chain yet. Safe to run any number of times and at the same
 * time. `created` is for the request that wrote the payment down: it sends without looking first.
 */
export async function drive(from: Stored<SentAttempt>, deadline: number, created = false): Promise<AttemptRecord> {
  let current = from;
  const { transaction, order, digest, resource, wire, payer, lastValidHeight: validUntil } = from.value;
  const { network } = order;
  try {
    const rpc = await rpcFor(network, 'unknown');
    let sent = false;
    for (let round = 0; ; round += 1) {
      const state = created && round === 0 ? 'absent' : await look(rpc, network, transaction, validUntil);
      if (state === 'landed') {
        const same = await isAuthorizedOnChain(current.value);
        if (same) return await record(current.value, order.total);
        if (same === false) return await bury(current, 'transaction_digest_mismatch');
      }
      if (state === 'failed') return await bury(current, 'transaction_failed');
      if (state === 'gone') return await bury(current, 'payment_expired');
      if (state === 'absent' && (!sent || round % 5 === 0)) {
        if (!(created && round === 0)) {
          // Counted before it is sent, so that nobody who sent earlier can still take it for never sent.
          const next = { ...current.value, tries: current.value.tries + 1 };
          const text = JSON.stringify(next);
          if (!(await commit([{ key: payKeys.attempt(transaction), from: current.text, to: text }]))) {
            const other = await attemptText(transaction);
            if (!other || other.value.state !== 'sent') return other?.value ?? current.value;
            current = other as Stored<SentAttempt>;
            if (Date.now() >= deadline) return current.value;
            await sleep(pause(network));
            continue;
          }
          current = { value: next, text };
        }
        const result = await send(network, order, digest, resource, wire, payer, rpc);
        sent = true;
        // Refused, never sent by anyone else, and not on-chain: this payment didn't happen.
        if (result.outcome === 'refused' && current.value.tries === 1 && (await look(rpc, network, transaction, Infinity)) === 'absent') {
          const buried = await bury(current, result.problem);
          if (buried.state !== 'sent') return buried;
        }
      }
      if (Date.now() >= deadline) return current.value;
      await sleep(pause(network));
    }
  } catch (error) {
    if (error instanceof PayRefusal) throw error;
    // The chain or the store didn't answer. The payment is written down, so the next request goes on from here.
    return current.value;
  }
}
const pause = (network: string) => (network === NETWORK_EDGENET_PQ ? 500 : 2_000);

/** The payment can't land any more. Its customer details go, and a session it held is free again. */
async function bury(attempt: Stored<SentAttempt>, problem: string): Promise<AttemptRecord> {
  const { transaction, checkoutId, digest, authorizationHash } = attempt.value;
  const dead: FinishedAttempt = { v: 1, state: 'dead', transaction, checkoutId, digest, authorizationHash, receiptId: null, problem };
  for (let i = 0; i < MAX_TRIES; i += 1) {
    const checkout = await loadCheckout(checkoutId);
    const freed = checkout && freeCheckout(checkout.value, { kind: 'transaction', id: transaction });
    const done = await commit([
      { key: payKeys.attempt(transaction), from: attempt.text, to: JSON.stringify(dead), ttl: PAY_KEEP.deadAttempt },
      ...(checkout && freed !== checkout.value ? [{ key: payKeys.checkout(checkoutId), from: checkout.text, to: JSON.stringify(freed), ttl: keepOf(freed!) }] : []),
    ], [{ key: payKeys.unsettled, member: `transaction:${transaction}`, score: null }]);
    if (done) return dead;
    const now = await attemptText(transaction);
    if (!now || now.text !== attempt.text) return now?.value ?? attempt.value;
  }
  return attempt.value;
}

export const eventIdOf = (receiptId: string) => `evt_${receiptId.slice(0, 40)}`;

/**
 * The one place where a payment becomes settled. The receipt, the private record, the state of the checkout and of the seller's
 * order, and the lists are written in one step. So either all of it is there, or the payment is still `sent` and is settled by
 * whoever asks next. Only the request whose write counted goes on to the feed and the webhook. A Mainnet transfer that has paid
 * for anything else is refused in that same step. `also` is written with it.
 */
export async function record(attempt: SentAttempt, amount: string, qr: Stored<QrRecord> | null = null, also: Change[] = []): Promise<FinishedAttempt> {
  const facilitator = getFacilitator();
  const { transaction, checkoutId, digest, order, account, orderId } = attempt;
  const settledAt = new Date().toISOString();
  const fields: DeliveryReceiptFields = {
    mode: order.network, network: order.network, transaction, payer: attempt.payer, payTo: order.payTo, amount, asset: order.asset, resource: attempt.resource, settledAt,
    ...(attempt.authorizationHash !== null && { authorizationHash: attempt.authorizationHash }), ...(attempt.review !== null && { qavviCapsuleReview: attempt.review }), ...(attempt.verdict && { qavviVerdict: attempt.verdict }),
    ...(order.splits && { splits: order.splits }), order: digest, ...attempt.bound,
  };
  const receipt = signDeliveryReceipt(fields, facilitator.keys.mldsa65);
  const id = receipt.hash;
  const settled: FinishedAttempt = { v: 1, state: 'settled', transaction, checkoutId, digest, authorizationHash: attempt.authorizationHash, receiptId: id, problem: null };
  const attempts: LiveAttempt[] = [{ kind: 'transaction', id: transaction }, ...(qr ? [{ kind: 'qr' as const, id: qr.value.id }] : [])];
  const unknown = () => outcomeUnknown(undefined, undefined, { transaction });
  // The payment has landed, or this wouldn't be called. The value goes to the key in the order that was paid, whoever asks.
  const delivery = attempt.fulfillment ? await deliver(attempt.fulfillment, order, id) : null;

  const claim = payKeys.claim(isMainnet(order.network) ? `mainnet:${transaction}` : transaction);
  const discount = order.discount === '0' ? null : payKeys.discountPaid(digest);
  for (let i = 0; i < MAX_TRIES; i += 1) {
    const [checkout, before, [holder, paidBy = null]] = await orElse(Promise.all([loadCheckout(checkoutId), attemptText(transaction), read([claim, ...(discount ? [discount] : [])])]), unknown);
    // The attempt is kept for good, so this also holds after the claim has expired.
    if (before && (before.value.checkoutId !== checkoutId || before.value.authorizationHash !== attempt.authorizationHash)) throw usedElsewhere(transaction);
    if (before?.value.state === 'settled') return before.value;
    const taken: Change | null = isMainnet(order.network) ? mainnetClaim(transaction, holder!, checkoutId) : { key: claim, from: ANY, to: `pay:${checkoutId}`, ttl: PAY_KEEP.paymentClaim };
    if (!taken) {
      // Another request for this same payment may have finished since `before` was read.
      if ((await orElse(attemptText(transaction), unknown))?.text !== before?.text) continue;
      throw usedElsewhere(transaction);
    }
    // Without the checkout, which is only possible long after it expired, the payment is still recorded.
    const next = checkout && settleCheckout(checkout.value, checkout.lock?.value ?? null, attempts, id);
    const webhook = checkout?.value.terms.webhookUrl ? pendingWebhook(eventIdOf(id)) : null;
    const payment: PaymentRecord = { v: 1, id, account, checkoutId, orderId, duplicate: Boolean(next?.duplicate || qr?.value.receiptId || isTaken(paidBy, attempt.payer)), settledAt, credit: attempt.credit, webhook };
    const checkoutReceipt: CheckoutReceipt = { id, order, receipt };
    const at = score();
    const changes: Change[] = [
      { key: payKeys.attempt(transaction), from: before?.text ?? null, to: JSON.stringify(settled) },
      { key: payKeys.receipt(id), from: ANY, to: JSON.stringify(checkoutReceipt) },
      { key: payKeys.payment(id), from: ANY, to: JSON.stringify(payment) },
      ...(delivery ? [{ key: payKeys.fulfillment(id), from: ANY, to: JSON.stringify(delivery) }] : []),
      // Whoever was paid once can always look at it again, so nothing that this needs expires any more.
      { key: payKeys.account(account), from: ANY, to: ACCOUNT },
      taken,
      // The first one stays. A QR code's transaction can be copied from the chain, so its payer hasn't shown that they priced the order.
      ...(discount ? [{ key: discount, from: paidBy, to: paidBy ?? (qr ? BY_QR : attempt.payer), ttl: PAY_KEEP.order }] : []),
      ...also,
      ...(attempt.customer || orderId !== null ? [{ key: payKeys.customer(id), from: ANY, to: JSON.stringify(attempt.customer ?? { details: {}, salt: checkout?.value.salt }), ttl: PAY_KEEP.customer }] : []),
      ...(checkout && next ? [{ key: payKeys.checkout(checkoutId), from: checkout.text, to: next.record === checkout.value ? checkout.text : JSON.stringify(next.record), ttl: undefined }] : []),
      ...(checkout?.lock && next?.lock ? [{ key: lockKey(checkout.value)!, from: checkout.lock.text, to: JSON.stringify(next.lock), ttl: next.lock.paid ? undefined : KEEP_TTL }] : []),
      ...(qr ? [{ key: payKeys.qr(qr.value.id), from: qr.text, to: JSON.stringify({ ...qr.value, receiptId: qr.value.receiptId ?? id, settled: [...(qr.value.settled ?? []), transaction], customer: null } satisfies QrRecord), ttl: PAY_KEEP.qrRecord }] : []),
    ];
    const indexes: IndexChange[] = [
      { key: payKeys.accountIndex(account, 'payments'), member: id, score: at },
      { key: payKeys.walletIndex(order.payTo, 'payments'), member: id, score: at },
      { key: payKeys.paidIndex(checkoutId), member: id, score: at },
      ...attempts.map((one) => ({ key: payKeys.unsettled, member: `${one.kind}:${one.id}`, score: one.kind === 'qr' ? Date.now() + SECOND_LOOK_MS : null })),
    ];
    if (await orElse(commit(changes, indexes), unknown)) {
      await announce(attempt, receipt, webhook !== null);
      return settled;
    }
    if (qr) qr = parse<QrRecord>((await orElse(read([payKeys.qr(qr.value.id)]), unknown))[0]);
  }
  throw unknown();
}

/** What a payment unlocked, encrypted to the key in its order. Public like the receipt, because it is of no use without that key. */
export async function fulfillmentOf(receiptId: string): Promise<EncryptedResponse> {
  const found = parse<Delivery>((await orElse(read([payKeys.fulfillment(receiptId)]), storeDown))[0]);
  if (!found) throw new PayRefusal(404, 'fulfillment_not_found', 'There is no payment with this receipt ID that unlocked anything.');
  if ('envelope' in found.value) return found.value.envelope;
  const receipt = parse<CheckoutReceipt>((await orElse(read([payKeys.receipt(receiptId)]), storeDown))[0]);
  // Only a receipt that this server signed. Otherwise whoever can write to the store could have any value opened for a key of their own.
  const paid = receipt?.value.receipt?.hash === receiptId && verifyCheckoutReceipt(receipt.value, getFacilitator().keys.mldsa65.publicKey).valid;
  const next = paid && (await deliver(found.value.held, receipt.value.order, receiptId));
  if (!next || !('envelope' in next)) throw vaultDown();
  // Someone else may have opened it at the same moment. Both answers are good.
  await orElse(commit([{ key: payKeys.fulfillment(receiptId), from: found.text, to: JSON.stringify(next) }]), storeDown);
  return next.envelope;
}

/** A wallet that was given a second transaction may have confirmed both. */
const SECOND_LOOK_MS = 10 * 60_000;
export const ACCOUNT = '{"v":1}';

async function announce(attempt: SentAttempt, receipt: SignedDeliveryReceipt, hasWebhook: boolean): Promise<void> {
  const { order, digest, resource, transaction, payer, wire } = attempt;
  // Public facts only, as for every other payment.
  await recordSettlement(
    envelope(order, digest, resource, { mode: NETWORK_EDGENET_PQ, transaction: wire, payer, feePayer: '' }),
    { success: true, transaction, network: order.network, payer, amount: receipt.fields.amount, receipt },
  );
  if (hasWebhook) await later(() => deliverWebhook(receipt.hash, 0), 'A webhook');
}

// ---------------------------------------------------------------------------------------------------------------------
// Payments that nobody asks about any more

/** Whether the payment that a session waits for is over, so that the session has changed. Asks the chain once and doesn't wait. */
export async function releaseLive(record: CheckoutRecord): Promise<boolean> {
  const { live } = record;
  if (!live) return true;
  if (live.kind === 'qr') {
    return orElse(settleQr(live.id), storeDown).then(async () => (await orElse(loadCheckout(record.id), storeDown))?.value.live?.id !== live.id);
  }
  const attempt = await orElse(attemptText(live.id), storeDown);
  if (!attempt) return false;
  if (attempt.value.state !== 'sent') return true;
  return (await drive(attempt as Stored<SentAttempt>, 0)).state !== 'sent';
}

/**
 * Finishes payments whose payer never came back, a few at a time, after requests that have to do with PQ402 Pay. Each one is put
 * off before it is looked at, so two servers rarely look at the same one, and it doesn't matter if they do.
 */
export async function sweep(count = 3): Promise<void> {
  const now = Date.now();
  for (const { member } of await due(payKeys.unsettled, now, count)) {
    const [kind, id] = member.split(':') as ['transaction' | 'qr', string];
    const again = async (delayMs: number | null) => { await commit([], [{ key: payKeys.unsettled, member, score: delayMs === null ? null : now + delayMs }]); };
    if (kind === 'qr') {
      await sweepQr(id, again);
      continue;
    }
    const attempt = await attemptText(id);
    if (attempt?.value.state !== 'sent') { await again(null); continue; }
    await again(FIRST_LOOK_MS);
    await drive(attempt as Stored<SentAttempt>, 0).catch(() => undefined);
  }
}
