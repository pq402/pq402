import {
  ASSET_USDC, base58Encode, BRIDGE_NOTICE, bytesToBase64, bytesToHex, canonicalJson, decodeKemPublicKey, fulfillmentKeyHash, generateMerchantToken, randomBytes, USDC_DECIMALS, USDC_MINT, X402_VERSION,
  type FulfillmentInput, type PaymentRequired, type PublicCheckout,
} from '@pq402xyz/sdk';
import { getFacilitator } from './facilitator';
import { assertRecipients, chainDown, isMainnet, requirementsFor, rpcFor } from './pay-chain';
import { checkoutTerms, customerDetails, fulfillmentInput, isPromoCode, needsCustomer, normalCode, sessionOrderId, sessionSeconds, smallestShares, type Fields } from './pay-input';
import { buildOrder, orderDigest, type OrderKeys } from './pay-order';
import { parse, type CheckoutRecord, type IdempotencyRecord, type OrderLock, type PricedOrder, type StoredCustomer } from './pay-records';
import { invalid, orElse, PayRefusal, storeDown } from './pay-refusal';
import { MERCHANT_TOKEN, PAY_CREATE_LIMITS, PAY_KEEP, PAY_LIMITS, PAY_ORDERS_PER_VISITOR, PAY_WRONG_CODES } from './pay-rules';
import { ACCOUNT, basePrice, currentStatus, hashText, keyRequired, loadCheckout, lockKey, mustLoad, releaseLive, score, signedCredit, type LoadedCheckout } from './pay-settle';
import { receiptOf, refusalFor } from './pay-state';
import { ANY, commit, countUse, KEEP_TTL, payKeys, read, sizes, touch, trimIndex, type Change, type IndexChange } from './pay-store';
import { assertOpens, assertVault, reseal, seal, type OrderedFulfillment } from './pay-vault';
import { networkOf } from './rate-limit';

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
/** Sixteen random base58 characters, each equally likely: 93 bits. */
export function newId(prefix: 'pl' | 'cs' | 'qa'): string {
  let id = '';
  while (id.length < 16) for (const byte of randomBytes(24)) if (byte < 232 && id.length < 16) id += ALPHABET[byte % 58];
  return `${prefix}_${id}`;
}

export function publicCheckout({ value: record, lock }: Pick<LoadedCheckout, 'value' | 'lock'>, origin: string): PublicCheckout {
  const { id, kind, terms, createdAt, expiresAt } = record;
  return {
    id, kind, status: currentStatus({ value: record, lock, text: '' }), mode: terms.mode, merchantName: terms.merchantName, title: terms.title, description: terms.description, network: terms.network, asset: terms.asset, payTo: terms.payTo,
    lineItems: terms.lineItems, subtotal: terms.subtotal, splits: terms.splits, invoiceNumber: terms.invoiceNumber, acceptsPromoCodes: terms.promoCodes.length > 0, customerFields: terms.customerFields,
    requireQavviCapsule: terms.requireQavviCapsule, creditLifetimeSeconds: terms.creditLifetimeSeconds, fulfillment: record.fulfillment ? { kind: record.fulfillment.kind, label: record.fulfillment.label } : null, redirectUrl: terms.redirectUrl, successUrl: terms.successUrl, cancelUrl: terms.cancelUrl,
    createdAt, expiresAt, url: `${origin}/pay/${id}`, endpoint: `${origin}/api/v1/pay/${id}`, receiptId: kind === 'session' ? receiptOf(record, lock?.value ?? null) : null,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Merchants

/** The token is a secret that is stored nowhere. Its hash names the account. */
export const accountOf = (token: string) => hashText(token);
export async function knownAccount(token: string | null): Promise<string> {
  if (token === null) throw new PayRefusal(401, 'merchant_token_required', 'Send the merchant token as Authorization: Bearer.');
  const account = accountOf(token);
  if ((await orElse(read([payKeys.account(account)]), storeDown))[0] === null) throw new PayRefusal(401, 'invalid_merchant_token', 'No account has this merchant token.');
  return account;
}
/** Null without the header. A malformed token is refused, so that nobody creates something in another account than they think. */
export function bearerToken(request: Request): string | null {
  const header = request.headers.get('authorization');
  if (header === null) return null;
  const token = /^Bearer +(\S+)$/i.exec(header.trim())?.[1] ?? '';
  if (!MERCHANT_TOKEN.test(token)) throw new PayRefusal(401, 'invalid_merchant_token', 'The merchant token is malformed.');
  return token;
}
export async function ownCheckout(token: string | null, id: string): Promise<LoadedCheckout> {
  const account = await knownAccount(token);
  const checkout = await orElse(loadCheckout(id), storeDown);
  if (!checkout || checkout.value.account !== account) throw new PayRefusal(404, 'checkout_not_found', 'This account has no such checkout.');
  return checkout;
}

/** Only a hash is stored, for an hour. */
export const visitorKey = (ip: string) => hashText(`pq402-pay-visitor:${networkOf(ip)}`).slice(0, 32);

/** Counted in the store, so the limits hold for all servers together. */
async function creator(token: string | null, visitor: string): Promise<{ account: string; isNew: boolean; token: string }> {
  const secret = token ?? generateMerchantToken();
  const account = accountOf(secret);
  const hour = 3_600;
  return orElse((async () => {
    const isNew = (await read([payKeys.account(account)]))[0] === null;
    const who = visitorKey(visitor);
    const allowed =
      (await countUse(`visitor:${who}`, PAY_CREATE_LIMITS.perVisitor, hour)) &&
      (!isNew || (await countUse(`new:${who}`, PAY_CREATE_LIMITS.newAccountsPerVisitor, hour))) &&
      (await countUse(`account:${account}`, PAY_CREATE_LIMITS.perAccount, hour)) &&
      (await countUse('all', PAY_CREATE_LIMITS.total, hour));
    if (!allowed) throw new PayRefusal(429, 'creation_limit', 'Too many checkouts were created in this hour. Try again later.', false, { retryAfterSeconds: hour - (Math.floor(Date.now() / 1000) % hour) });
    return { account, isNew, token: secret };
  })(), storeDown);
}
const accountChange = (account: string, isNew: boolean): Change[] => (isNew ? [{ key: payKeys.account(account), from: ANY, to: ACCOUNT, ttl: PAY_KEEP.unpaidLink }] : []);

/** Runs after the checkout exists. A failure only leaves the lists longer than they need to be. */
export async function tidy(account: string, wallet: string | null): Promise<void> {
  await touch(payKeys.account(account), PAY_KEEP.unpaidLink);
  await trimIndex(payKeys.accountIndex(account, 'links'), PAY_LIMITS.linksPerAccount, PAY_KEEP.unpaidLink);
  await trimIndex(payKeys.accountIndex(account, 'sessions'), 10_000, PAY_KEEP.unpaidLink);
  if (wallet) await trimIndex(payKeys.walletIndex(wallet, 'links'), 500, PAY_KEEP.unpaidLink);
}

// ---------------------------------------------------------------------------------------------------------------------
// Links and sessions

const blank = { v: 1, paused: false, orderId: null, salt: null, live: null, paid: null, replacedBy: null } as const;
/** Asked first, so that nothing is made or counted that this server couldn't store. */
function givenFulfillment({ fulfillment }: Fields): FulfillmentInput | null {
  if (fulfillment === undefined || fulfillment === null) return null;
  const input = fulfillmentInput(fulfillment);
  assertVault();
  return input;
}
export interface Created { checkout: LoadedCheckout; merchantToken?: string }

export async function createLink(body: Fields, token: string | null, visitor: string): Promise<Created> {
  const terms = checkoutTerms(body, 'link');
  const fulfillment = givenFulfillment(body);
  const { account, isNew, token: secret } = await creator(token, visitor);
  await assertRecipients(terms.network, terms.asset, smallestShares(terms));
  const [count] = await orElse(sizes([payKeys.accountIndex(account, 'links')]), storeDown);
  if (count! >= PAY_LIMITS.linksPerAccount) throw new PayRefusal(409, 'too_many_links', `An account can have ${PAY_LIMITS.linksPerAccount} links. Use checkout sessions for single orders.`);

  const now = Date.now();
  const id = newId('pl');
  const record: CheckoutRecord = { ...blank, id, kind: 'link', account, createdAt: new Date(now).toISOString(), expiresAt: null, terms, ...(fulfillment && { fulfillment: seal(id, fulfillment) }) };
  const text = JSON.stringify(record);
  const at = score();
  // Invoices aren't listed by wallet, because that list is public.
  const indexes: IndexChange[] = [{ key: payKeys.accountIndex(account, 'links'), member: record.id, score: at }, ...(terms.mode === 'invoice' ? [] : [{ key: payKeys.walletIndex(terms.payTo, 'links'), member: record.id, score: at }])];
  if (!(await orElse(commit([{ key: payKeys.checkout(record.id), from: null, to: text, ttl: PAY_KEEP.unpaidLink }, ...accountChange(account, isNew)], indexes), storeDown))) throw storeDown();
  return { checkout: { value: record, text, lock: null }, ...(isNew && token === null && { merchantToken: secret }) };
}

/**
 * What a seller can change: whether a link takes payments, and what a purchase unlocks. Orders that were priced before keep the
 * value they name. Instant access can't be added later, because the orders without it name no key to deliver to.
 */
export async function changeCheckout(token: string | null, id: string, { status, fulfillment }: Fields): Promise<LoadedCheckout> {
  if (status !== undefined && status !== 'active' && status !== 'paused') throw invalid('invalid_status', 'status must be active or paused.');
  if (status === undefined && fulfillment === undefined) throw invalid('invalid_json', 'Send what to change.');
  const input = givenFulfillment({ fulfillment });
  for (let i = 0; i < 5; i += 1) {
    const link = await ownCheckout(token, id);
    const { fulfillment: current, ...rest } = link.value;
    if (fulfillment !== undefined && !current) throw new PayRefusal(409, 'fulfillment_not_configured', 'This checkout was made without instant access, or it was removed. Create a new one.');
    const next = fulfillment === undefined ? current : input ? seal(id, input) : undefined;
    const value: CheckoutRecord = { ...rest, ...(status !== undefined && { paused: status === 'paused' }), ...(next && { fulfillment: next }) };
    const text = JSON.stringify(value);
    if (await orElse(commit([{ key: payKeys.checkout(id), from: link.text, to: text, ttl: KEEP_TTL }]), storeDown)) return { ...link, value, text };
  }
  throw storeDown();
}

const isKey = (value: string) => value.length <= PAY_LIMITS.idempotencyKey && /^[\x21-\x7E]+$/.test(value);

/**
 * One session for one order. The seller's order ID, if there is one, has a record of its own, which says which session is the
 * current one and whether the order is paid. Both change in one step, so two sessions for an order can't be open at once.
 */
export async function createSession(body: Fields, token: string | null, visitor: string, idempotencyKey: string | null): Promise<Created> {
  if (idempotencyKey !== null) {
    if (!isKey(idempotencyKey)) throw invalid('invalid_idempotency_key', `Idempotency-Key must have 1 to ${PAY_LIMITS.idempotencyKey} visible ASCII characters.`);
    if (token === null) throw invalid('merchant_token_required', 'Idempotency-Key needs a merchant token, because the first answer is given again.');
  }
  const terms = checkoutTerms(body, 'session');
  const fulfillment = givenFulfillment(body);
  const orderId = sessionOrderId(body.orderId);
  const seconds = sessionSeconds(body.expiresInSeconds);
  // A short license key could be guessed from a plain hash in the store. With the token, which isn't stored, it can't.
  const request = hashText(`${fulfillment ? token : ''}${canonicalJson(body)}`);
  const repeatKey = idempotencyKey === null ? null : payKeys.idempotency(accountOf(token!), hashText(idempotencyKey));
  const repeat = async (): Promise<Created | null> => {
    const earlier = repeatKey && parse<IdempotencyRecord>((await orElse(read([repeatKey]), storeDown))[0])?.value;
    if (!earlier) return null;
    if (earlier.request !== request) throw new PayRefusal(409, 'idempotency_key_reused', 'This Idempotency-Key was used for another request.');
    return { checkout: await mustLoad(earlier.checkoutId) };
  };
  const earlier = await repeat();
  if (earlier) return earlier;

  const { account, isNew, token: secret } = await creator(token, visitor);
  await assertRecipients(terms.network, terms.asset, smallestShares(terms));
  const orderKey = lockKey({ account, orderId });
  for (let i = 0; i < 6; i += 1) {
    if (i > 0) { const other = await repeat(); if (other) return other; }
    const lock = orderKey ? parse<OrderLock>((await orElse(read([orderKey]), storeDown))[0]) : null;
    const previous = lock && (await orElse(loadCheckout(lock.value.session), storeDown));
    if (lock?.value.paid || previous?.value.paid) throw new PayRefusal(409, 'order_already_paid', 'This order is already paid.');
    if (previous?.value.live) {
      if (await releaseLive(previous.value)) continue;
      throw new PayRefusal(409, 'order_processing', 'A payment for this order is on its way. If it doesn’t land, try again in a minute or two.');
    }
    const now = Date.now();
    const id = newId('cs');
    const record: CheckoutRecord = {
      ...blank, id, kind: 'session', account, createdAt: new Date(now).toISOString(), expiresAt: new Date(now + seconds * 1000).toISOString(), terms, orderId,
      salt: orderId === null ? null : bytesToHex(randomBytes(32)), ...(fulfillment && { fulfillment: seal(id, fulfillment) }),
    };
    const text = JSON.stringify(record);
    const newLock: OrderLock | null = orderKey ? { session: record.id, paid: null } : null;
    const done = await orElse(commit([
      { key: payKeys.checkout(record.id), from: null, to: text, ttl: PAY_KEEP.unpaidSession },
      ...accountChange(account, isNew),
      ...(orderKey ? [{ key: orderKey, from: lock?.text ?? null, to: JSON.stringify(newLock), ttl: PAY_KEEP.unpaidSession }] : []),
      ...(previous ? [{ key: payKeys.checkout(previous.value.id), from: previous.text, to: JSON.stringify({ ...previous.value, replacedBy: record.id }), ttl: PAY_KEEP.unpaidSession }] : []),
      ...(repeatKey ? [{ key: repeatKey, from: null, to: JSON.stringify({ request, checkoutId: record.id } satisfies IdempotencyRecord), ttl: PAY_KEEP.idempotency }] : []),
    ], [{ key: payKeys.accountIndex(account, 'sessions'), member: record.id, score: score() }]), storeDown);
    if (done) return { checkout: { value: record, text, lock: newLock && { value: newLock, text: JSON.stringify(newLock) } }, ...(isNew && token === null && { merchantToken: secret }) };
  }
  throw new PayRefusal(503, 'checkout_busy', 'Too many requests arrived for this order at once. Try again.');
}

// ---------------------------------------------------------------------------------------------------------------------
// Terms

/** Refuses a checkout that can't be paid now. A payment that is over no longer stands in the way. */
export async function payable(id: string): Promise<LoadedCheckout> {
  let checkout = await mustLoad(id);
  if (currentStatus(checkout) === 'processing' && (await releaseLive(checkout.value))) checkout = await mustLoad(id);
  const refusal = refusalFor(currentStatus(checkout));
  if (refusal) throw refusal;
  return checkout;
}

/** Strangers can have these stored without paying, so they are counted. */
export async function countOrder(visitor: string): Promise<void> {
  if (await orElse(countUse(`orders:${visitorKey(visitor)}`, PAY_ORDERS_PER_VISITOR, 3_600), storeDown)) return;
  throw new PayRefusal(429, 'order_limit', 'Too many orders were priced from here in this hour. Try again later.', false, { retryAfterSeconds: 3_600 - (Math.floor(Date.now() / 1000) % 3_600) });
}

/**
 * The discount for a code. Each wrong try is counted before the answer, so that many at once can't pass the limit. A right one adds 0 with
 * the same command, so it uses up nothing, not even for a moment. Past the limit it is refused too, or it could still be told apart.
 */
async function promoFor({ id, terms }: CheckoutRecord, promoCode: unknown, visitor: string) {
  const wrong = invalid('promo_code_invalid', 'This promo code isn’t valid here.');
  if (!isPromoCode(promoCode) || terms.promoCodes.length === 0) throw wrong;
  const promo = terms.promoCodes.find(({ code }) => code === normalCode(promoCode));
  if (!(await orElse(countUse(`promo:${id}:${visitorKey(visitor)}`, PAY_WRONG_CODES, 3_600, promo ? 0 : 1), storeDown)))
    throw new PayRefusal(429, 'rate_limited', 'Too many promo codes were tried from here. Try again later, or pay without a code.', false, { retryAfterSeconds: 3_600 - (Math.floor(Date.now() / 1000) % 3_600) });
  if (!promo) throw wrong;
  return promo;
}

/** Prices an order and, unless anyone could compute it again, keeps it by its digest. */
export async function priceOrder({ value: record, text }: LoadedCheckout, { promoCode, customer: details, credit, kemPublicKey }: Fields, visitor: string): Promise<{ priced: PricedOrder; digest: string; customer: StoredCustomer | null }> {
  const { terms } = record;
  const promo = promoCode === undefined || promoCode === null || promoCode === '' ? undefined : await promoFor(record, promoCode, visitor);
  const known = customerDetails(details, terms.customerFields);
  // With a discount there is always a salt, so that the order can't be written down from the public terms.
  const customer = known || promo ? { details: known ?? {}, salt: bytesToHex(randomBytes(32)) } : null;
  const signed = credit === undefined || credit === null ? null : signedCredit(record, credit);
  const fulfillment = record.fulfillment ? await orderedFulfillment(record, text, kemPublicKey) : undefined;
  if (!promo && !customer && !signed && !fulfillment) { const priced = basePrice(record); return { priced, digest: orderDigest(priced.order), customer: null }; }
  await countOrder(visitor);
  const priced: PricedOrder = { checkoutId: record.id, order: buildOrder(record, { promo, customer, credit: signed, keys: fulfillment?.keys }), customer, credit: signed, ...(fulfillment && { fulfillment: fulfillment.ordered }), pricedAt: new Date().toISOString() };
  const digest = orderDigest(priced.order);
  await orElse(commit([{ key: payKeys.order(digest), from: ANY, to: JSON.stringify(priced), ttl: PAY_KEEP.order }]), storeDown);
  return { priced, digest, customer };
}

/** The value as it is now, tied to the buyer's key. Refused before anything is paid if there is no key, or if this server couldn't deliver. */
async function orderedFulfillment(record: CheckoutRecord, text: string, kemPublicKey: unknown): Promise<{ ordered: OrderedFulfillment; keys: OrderKeys }> {
  let sealed = record.fulfillment!;
  if (kemPublicKey === undefined || kemPublicKey === null) throw keyRequired();
  let publicKey: Uint8Array;
  try { publicKey = decodeKemPublicKey(kemPublicKey as string); } catch { throw invalid('invalid_kem_public_key', 'kemPublicKey must be an ML-KEM-768 public key: 1,184 bytes in base64.'); }
  assertOpens(record.id, sealed);
  const renewed = reseal(record.id, sealed);
  if (renewed) {
    sealed = renewed;
    // If the record has changed in between, the next order does it.
    await orElse(commit([{ key: payKeys.checkout(record.id), from: text, to: JSON.stringify({ ...record, fulfillment: renewed }), ttl: KEEP_TTL }]), storeDown);
  }
  return { ordered: { sealed, kemPublicKey: kemPublicKey as string }, keys: { fulfillmentKey: fulfillmentKeyHash(publicKey), fulfillmentCommitment: sealed.commitment } };
}

type LatestBlockhash = { blockhash: string; lastValidBlockHeight: number };
let recentMainnet: { at: number; answer: Promise<LatestBlockhash> } | null = null;
export const forgetBlockhash = () => { recentMainnet = null; };
/** On Edgenet every request gets a new one, because two payments that are alike need different blockhashes. On Mainnet the authorization's nonce does that. */
export async function latestBlockhash(network: CheckoutRecord['terms']['network']): Promise<LatestBlockhash> {
  const rpc = await rpcFor(network);
  if (!isMainnet(network)) return orElse(rpc.getLatestBlockhash(), () => chainDown(network));
  if (!recentMainnet || Date.now() - recentMainnet.at > 2_000) recentMainnet = { at: Date.now(), answer: rpc.getLatestBlockhash() };
  return orElse(recentMainnet.answer, () => { recentMainnet = null; return chainDown(network); });
}

/**
 * The 402 answer. `plain` is a request without a JSON body, as older clients send it. On Mainnet they would send the money by
 * themselves, so they aren't shown terms that they can't meet: `accepts` is empty, which makes them stop before they sign.
 */
export async function termsFor(id: string, body: Fields | null, resource: string, visitor: string): Promise<PaymentRequired> {
  const checkout = await payable(id);
  const { terms, fulfillment } = checkout.value;
  const mainnet = isMainnet(terms.network);
  const required = (accepts: PaymentRequired['accepts'], error = 'PAYMENT-SIGNATURE header is required'): PaymentRequired =>
    ({ x402Version: X402_VERSION, error, resource: { url: resource, description: terms.title, mimeType: 'application/json' }, accepts });
  const missing = needsCustomer(terms.customerFields) ? 'customer_required' : fulfillment ? 'fulfillment_key_required' : terms.requireQavviCapsule ? 'qavvi_review_required' : null;
  if (body === null && mainnet && (!terms.splits || fulfillment) && missing) return required([], missing);

  const facilitator = getFacilitator();
  const { keys } = facilitator;
  // Without details that the seller requires, or a key to deliver to, there is no order to pay yet. For a request with a body that is an error.
  const askFirst = body === null && (needsCustomer(terms.customerFields) || fulfillment !== undefined);
  const { priced, digest, customer } = askFirst ? { priced: basePrice(checkout.value), digest: undefined, customer: null } : await priceOrder(checkout, body ?? {}, visitor);
  // The session key can only sign for a payment that exists, so the first terms are for building it.
  const withoutCredit = terms.mode === 'agent-credits' && priced.credit === null;
  const isFinal = !askFirst && !withoutCredit;
  const { blockhash, lastValidBlockHeight } = await latestBlockhash(terms.network);
  await orElse(touch(payKeys.checkout(id), checkout.value.kind === 'link' ? PAY_KEEP.unpaidLink : PAY_KEEP.unpaidSession), storeDown);

  const extra = {
    ...(mainnet
      ? {
          notice: BRIDGE_NOTICE, ...(terms.asset === ASSET_USDC && { mint: USDC_MINT, decimals: USDC_DECIMALS }), authorizationScheme: 'ml-dsa-65', transferScheme: 'ed25519', commitment: 'finalized',
          submit: 'server', ...(terms.requireQavviCapsule && { requireQavviCapsule: true }),
        }
      : {
          asset: terms.asset, feePayer: base58Encode(keys.mldsa44.address), feePayerPublicKey: bytesToBase64(keys.mldsa44.publicKey), feePayerBump: keys.mldsa44.bump, transactionVersion: 2, signatureScheme: 'ml-dsa-44',
          ...(terms.mode === 'agent-credits' && { credit: { facilitator: terms.payTo, cap: priced.order.total, lifetimeSeconds: terms.creditLifetimeSeconds } }),
        }),
    ...(fulfillment && { fulfillment: { kind: fulfillment.kind, label: fulfillment.label, requires: 'kemPublicKey' } }),
    receiptPublicKey: bytesToBase64(keys.mldsa65.publicKey), recentBlockhash: blockhash, lastValidBlockHeight, checkoutId: id,
    ...(isFinal && { order: priced.order, orderExpiresAt: new Date(Date.parse(priced.pricedAt) + PAY_KEEP.orderValid * 1000).toISOString() }),
    // The commitment then also covers the seller's private order ID, which the salt would let anyone guess.
    ...(customer && checkout.value.orderId === null && { customerSalt: customer.salt }),
  };
  return required([requirementsFor(priced.order, isFinal ? digest : undefined, extra)], askFirst ? missing! : withoutCredit ? 'credit_required' : undefined);
}
