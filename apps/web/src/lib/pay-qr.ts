import { base58Encode, buildBridgeTransaction, bytesToBase64, isMainnetWallet, randomBytes, type SignedBridgeAuthorization } from '@pq402xyz/sdk';
import { chainDown, checkAuthorization, findByReference, isMainnet, recipientsOf, rpcFor } from './pay-chain';
import { countOrder, latestBlockhash, newId, payable, priceOrder } from './pay-checkout';
import { isObject, type Fields } from './pay-input';
import { parse, type PricedOrder, type QrRecord, type SentAttempt, type Stored } from './pay-records';
import { invalid, orElse, PayRefusal, storeDown } from './pay-refusal';
import { DIGEST, PAY_KEEP } from './pay-rules';
import { currentStatus, holdChanges, loadCheckout, mustLoad, orderUnknown, record, releaseLive } from './pay-settle';
import { freeCheckout, refusalFor } from './pay-state';
import { commit, KEEP_TTL, payKeys, read } from './pay-store';
import { assertOpens } from './pay-vault';

/**
 * Paying with a phone. The checkout page signs the ML-DSA-65 authorization, and the phone's wallet gets a transaction that names
 * it. The wallet sends that transaction to Mainnet itself and tells nobody, so it is found by an address that is only in it.
 *
 * Wallets are told to put the newest blockhash into a transaction that nobody has signed yet. So one that is confirmed late can
 * land after the blockhash given here has expired. The hold on a session lasts longer because of that, and a payment that still
 * arrives after it is settled like any other.
 */
const HOLD_EXTRA_BLOCKS = 300;
/** Getting a transaction costs nothing, so without a limit a stranger with the session's address could keep the buyer out. */
const MAX_HOLDS = 5;
const MIN_AUTHORIZATION_MS = 5 * 60_000;

export async function createQr(id: string, body: Fields, resource: string, origin: string, visitor: string) {
  const { orderDigest: digest, authorization } = body;
  const checkout = await payable(id);
  const { value: checkoutRecord } = checkout;
  const { terms } = checkoutRecord;
  if (!isMainnet(terms.network)) throw invalid('qr_not_available', 'A QR code works only for Mainnet payments.');
  if (terms.requireQavviCapsule) throw invalid('qr_not_available', 'This checkout needs a review, which a phone wallet can’t give.');
  if (typeof digest !== 'string' || !DIGEST.test(digest)) throw invalid('invalid_orderDigest', 'Ask for the terms first, and send their orderDigest.');
  if (!isObject(authorization) || !isObject(authorization.fields)) throw invalid('invalid_authorization', 'authorization is missing or malformed.');

  const [text, paidBy] = await orElse(read([payKeys.order(digest), payKeys.discountPaid(digest)]), storeDown);
  // Its digest is in a public receipt by now, and nobody knows yet which wallet will scan the code.
  if (paidBy) throw orderUnknown();
  const stored = parse<PricedOrder>(text)?.value;
  const base = stored ? null : await priceOrder(checkout, {}, visitor).catch(() => null);
  const priced = stored ?? (base?.digest === digest ? base.priced : null);
  if (!priced || priced.checkoutId !== id || Date.now() - Date.parse(priced.pricedAt) > PAY_KEEP.orderValid * 1000) throw orderUnknown();
  const auth = checkAuthorization(authorization as unknown as SignedBridgeAuthorization, priced.order, digest, false, resource);
  if (auth.fields.transactionDigest !== undefined) throw invalid('invalid_authorization', 'A QR code’s transaction depends on the phone’s wallet, so its authorization can’t name a transactionDigest.');
  const now = Date.now();
  const until = Math.min(Date.parse(auth.fields.expiresAt), now + PAY_KEEP.qr * 1000, checkoutRecord.expiresAt ? Date.parse(checkoutRecord.expiresAt) : Infinity);
  if (Date.parse(auth.fields.expiresAt) - now < MIN_AUTHORIZATION_MS) throw invalid('authorization_expires_soon', 'The authorization must be valid for at least five more minutes.');

  await countOrder(visitor);
  const { fields, signature, publicKey, hash } = auth;
  const qr: QrRecord = {
    v: 1, id: newId('qa'), checkoutId: id, account: checkoutRecord.account, orderId: checkoutRecord.orderId, digest, order: priced.order, customer: priced.customer, ...(priced.fulfillment && { fulfillment: priced.fulfillment }), resource,
    authorization: { fields, signature, publicKey, hash }, reference: base58Encode(randomBytes(32)), createdAt: new Date(now).toISOString(), expiresAt: new Date(until).toISOString(), handed: null, receiptId: null, problem: null,
  };
  if (!(await orElse(commit([{ key: payKeys.qr(qr.id), from: null, to: JSON.stringify(qr), ttl: PAY_KEEP.unusedQr }]), storeDown))) throw storeDown();
  return { ok: true, attemptId: qr.id, url: `solana:${encodeURIComponent(`${origin}/api/v1/pay/qr/${qr.id}`)}`, expiresAt: qr.expiresAt };
}

export async function loadQr(id: string): Promise<Stored<QrRecord>> {
  const qr = parse<QrRecord>((await orElse(read([payKeys.qr(id)]), storeDown))[0]);
  if (!qr) throw new PayRefusal(404, 'qr_not_found', 'There is no such QR code.');
  return qr;
}

/** Gives a phone the transaction to sign. The same wallet gets the same one until it has expired, and no other wallet gets one meanwhile. */
export async function transactionFor(id: string, account: unknown): Promise<{ transaction: string; message: string }> {
  if (!isMainnetWallet(account)) throw invalid('invalid_account', 'account must be a Mainnet wallet.');
  for (let i = 0; i < 6; i += 1) {
    const qr = await loadQr(id);
    const { value } = qr;
    const { order, authorization } = value;
    const paid = payKeys.discountPaid(value.digest);
    const answer = (transaction: string) => ({ transaction, message: `${order.merchantName}: ${order.title}`.slice(0, 140) });
    if (value.receiptId) throw new PayRefusal(409, 'order_already_paid', 'This is already paid.');
    if (Date.parse(value.expiresAt) <= Date.now()) throw new PayRefusal(410, 'qr_expired', 'This QR code has expired. Show a new one.');
    // A second phone would only pay for a duplicate.
    if (order.discount !== '0' && (await orElse(read([paid]), storeDown))[0]) throw new PayRefusal(409, 'order_already_paid', 'This order is already paid. If it wasn’t by you, load the checkout again.');
    if (recipientsOf(order).includes(account)) throw invalid('invalid_account', 'The paying wallet is the one that gets paid.');
    const checkout = await mustLoad(value.checkoutId);
    const rpc = await rpcFor(order.network);
    if (value.handed) {
      const state = await settleQr(id, true);
      if (state === 'paid') continue;
      const height = await orElse(rpc.call<number>('getBlockHeight', [{ commitment: 'finalized' }]), () => chainDown(order.network));
      const same = value.handed.account === account;
      if (same && state === 'waiting' && height <= value.handed.lastValidHeight) return answer(value.handed.transaction);
      // Another wallet has to wait until the first one's transaction can't be expected any more.
      const free = state === 'failed' || (same ? state !== 'processing' : height > value.handed.lastValidHeight + HOLD_EXTRA_BLOCKS);
      if (!free) throw new PayRefusal(409, 'qr_in_use', 'A wallet is paying with this QR code. If it doesn’t, try again in a few minutes.');
    }
    const status = currentStatus(checkout);
    const ours = checkout.value.live?.kind === 'qr' && checkout.value.live.id === id;
    const refusal = ours && status === 'processing' ? null : refusalFor(status);
    if (refusal) {
      if (refusal.code === 'payment_processing' && (await releaseLive(checkout.value))) continue;
      throw refusal;
    }
    if (value.fulfillment) assertOpens(value.checkoutId, value.fulfillment.sealed);
    const holds = (checkout.value.qrHolds ?? 0) + 1;
    if (checkout.value.kind === 'session' && holds > MAX_HOLDS) throw new PayRefusal(409, 'qr_limit', 'Phones got a transaction for this checkout too often without paying. Pay with a wallet in the browser, or ask the seller for a new checkout.');
    const { blockhash, lastValidBlockHeight } = await latestBlockhash(order.network);
    const transaction = bytesToBase64(buildBridgeTransaction({
      payer: account, payTo: order.payTo, asset: order.asset, amount: BigInt(order.total), authorizationHash: authorization.hash, recentBlockhash: blockhash, reference: value.reference, ...(order.splits && { splits: order.splits }),
    }));
    const next: QrRecord = { ...value, handed: { account, transaction, lastValidHeight: lastValidBlockHeight, at: new Date().toISOString() } };
    const done = await orElse(commit([
      { key: payKeys.qr(id), from: qr.text, to: JSON.stringify(next), ttl: PAY_KEEP.qrRecord },
      ...(order.discount !== '0' ? [{ key: paid, from: null, to: null }] : []),
      ...holdChanges({ ...checkout, value: checkout.value.kind === 'session' ? { ...checkout.value, qrHolds: holds } : checkout.value }, { kind: 'qr', id }),
    ], [{ key: payKeys.unsettled, member: `qr:${id}`, score: Date.now() + 60_000 }]), storeDown);
    if (done) return answer(transaction);
  }
  throw new PayRefusal(503, 'checkout_busy', 'Too many requests arrived for this QR code at once. Try again.');
}

export type QrState = 'waiting' | 'processing' | 'paid' | 'expired' | 'failed';

/**
 * Looks for the payment and settles it with the authorization that the checkout page signed. Frees the session once the
 * transaction can't be expected any more. With `keep`, it is left held, for a wallet that gets a new transaction.
 */
export async function settleQr(id: string, keep = false, lookForSecond = false): Promise<QrState> {
  const qr = await loadQr(id);
  const { value } = qr;
  const over = Date.parse(value.expiresAt) <= Date.now();
  if (value.receiptId && !lookForSecond) return 'paid';
  // Nobody has got a transaction yet, or ever got one.
  if (!value.handed) return over ? 'expired' : 'waiting';
  const { order, authorization, reference, handed } = value;
  const rpc = await rpcFor(order.network, 'unknown');
  const down = () => chainDown(order.network, 'unknown');
  // In this order: what isn't there after the last possible block doesn't come any more.
  const height = await orElse(rpc.call<number>('getBlockHeight', [{ commitment: 'finalized' }]), down);
  const found = await orElse(findByReference(rpc, reference, order, authorization.hash, { account: handed.account, since: Date.parse(handed.at) - 5_000 }, value.settled), down);
  if (found === 'seen') return value.receiptId ? 'paid' : 'processing';
  if (typeof found === 'object') {
    const attempt: SentAttempt = {
      v: 1, state: 'sent', transaction: found.transaction, checkoutId: value.checkoutId, account: value.account, orderId: value.orderId, digest: value.digest, order, customer: value.customer, credit: null, ...(value.fulfillment && { fulfillment: value.fulfillment }), resource: value.resource,
      payer: found.payer, wire: '', authorizationHash: authorization.hash, review: authorization.fields.qavviCapsuleReview ?? null, lastValidHeight: 0, startedAt: value.createdAt, tries: 0,
    };
    try { await record(attempt, order.total, qr); } catch (error) {
      if (!(error instanceof PayRefusal) || error.code !== 'payment_already_used') throw error;
      // It has paid for something else, so it isn't this code's payment. From now on it is left out, and the next one is looked for.
      const next: QrRecord = { ...value, settled: [...(value.settled ?? []), found.transaction] };
      await orElse(commit([{ key: payKeys.qr(id), from: qr.text, to: JSON.stringify(next), ttl: KEEP_TTL }]), storeDown);
      return settleQr(id, keep, lookForSecond);
    }
    return 'paid';
  }
  if (value.receiptId) return 'paid';
  if (found === 'none' && height <= handed.lastValidHeight + HOLD_EXTRA_BLOCKS) return 'waiting';
  if (!keep) {
    const live = { kind: 'qr', id } as const;
    const checkout = await orElse(loadCheckout(value.checkoutId), storeDown);
    const freed = checkout && freeCheckout(checkout.value, live);
    if (checkout && freed !== checkout.value) {
      await orElse(commit([{ key: payKeys.checkout(value.checkoutId), from: checkout.text, to: JSON.stringify(freed), ttl: freed!.paid ? undefined : PAY_KEEP.unpaidSession }]), storeDown);
    }
  }
  return found === 'failed' ? 'failed' : over ? 'expired' : 'waiting';
}

export async function qrStatus(id: string) {
  const state = await settleQr(id);
  const { value } = await loadQr(id);
  return { ok: true, state, ...(value.receiptId !== null && { receiptId: value.receiptId }) };
}

/** Looks less and less often, for as long as the record is kept: the payer may have confirmed late and closed the page, or
 * confirmed two transactions. The second is recorded as a duplicate, so that the seller can return it. */
export async function sweepQr(id: string, again: (delayMs: number | null) => Promise<void>): Promise<void> {
  const text = (await read([payKeys.qr(id)]))[0];
  const qr = parse<QrRecord>(text)?.value;
  if (!qr?.handed) { await again(null); return; }
  const age = Date.now() - Date.parse(qr.handed.at);
  await again(age > 2 * 86_400_000 ? null : Math.max(60_000, Math.floor(age / 2)));
  await settleQr(id, false, true).catch(() => undefined);
}
