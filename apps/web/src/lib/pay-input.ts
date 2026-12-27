import {
  ASSET_SOL, ASSET_USDC, base58Decode, base58Encode, isMainnetWallet, NETWORK_EDGENET_PQ, NETWORK_MAINNET_BRIDGE, isFulfillmentUrl, splitAmounts,
  type CheckoutLineItem, type CustomerDetails, type CustomerFieldRules, type FulfillmentInput, type PromoCodeInput, type SplitShare,
} from '@pq402xyz/sdk';
import { discountOf } from './pay-order';
import type { CheckoutTerms } from './pay-records';
import { invalid } from './pay-refusal';
import { PAY_LIMITS as MAX } from './pay-rules';
import { checkPublicUrl } from './ssrf';

export type Fields = Record<string, unknown>;
export const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Control, invisible and direction-changing characters can make a text look like another one. The joiner of emoji and of some scripts stays. */
const HIDDEN = /[\u034F\p{Cc}\p{Zl}\p{Zp}\p{Cs}\u00AD\u061C\u115F\u1160\u180E\u200B\u200E\u200F\u202A-\u202E\u2060-\u206F\u2800\u3164\uFEFF\uFFA0\uFFF9-\uFFFB\u{E0000}-\u{E0FFF}]/u;

export function text(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string') throw invalid(`invalid_${field}`, `${field} must be text.`);
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) throw invalid(`invalid_${field}`, `${field} must have 1 to ${max} characters.`);
  if (HIDDEN.test(trimmed) || !/[\p{L}\p{N}\p{P}\p{S}]/u.test(trimmed)) throw invalid(`invalid_${field}`, `${field} has a control, invisible or direction-changing character.`);
  return trimmed;
}
/** Null and undefined both mean that it is absent. */
const given = (value: unknown) => value !== undefined && value !== null;
const optional = <T>(value: unknown, parse: (value: unknown) => T): T | null => (given(value) ? parse(value) : null);

export function onlyFields(value: Fields, allowed: readonly string[], where = 'The body'): void {
  const unknown = Object.keys(value).find((name) => !allowed.includes(name));
  if (unknown !== undefined) throw invalid('unknown_field', `${where} takes only ${allowed.join(', ')}.`);
}

/** Zero is allowed for a free line. */
function amount(value: unknown, field: string, min = 0n): string {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,15})$/.test(value) || BigInt(value) < min || BigInt(value) > MAX.maxSubtotal) {
    throw invalid(`invalid_${field}`, `${field} must be a string of a whole number in the smallest unit, from ${min} to ${MAX.maxSubtotal}.`);
  }
  return value;
}

function wholeNumber(value: unknown, field: string, { min, max }: { min: number; max: number }): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw invalid(`invalid_${field}`, `${field} must be a whole number from ${min} to ${max}.`);
  return value;
}

function address(value: unknown, field: string, mainnet: boolean): string {
  if (mainnet) {
    if (isMainnetWallet(value) && isNormal(value)) return value;
    throw invalid(`invalid_${field}`, `${field} must be an ordinary Mainnet wallet.`);
  }
  if (typeof value === 'string' && value.length >= 32 && value.length <= 44 && isNormal(value) && !/^1+$/.test(value)) return value;
  throw invalid(`invalid_${field}`, `${field} must be a Solana address.`);
}
function isNormal(value: string): boolean {
  try { const bytes = base58Decode(value); return bytes.length === 32 && base58Encode(bytes) === value; } catch { return false; }
}

const URL_MESSAGES = {
  url_malformed: 'is not a URL', url_too_long: 'is too long', url_not_https: 'must use https', url_has_port: 'must use port 443', url_has_credentials: 'must not have a user name or password', url_host_not_public: 'must have a public host name',
} as const;
function url(value: unknown, field: string): string {
  const checked = checkPublicUrl(value);
  if ('url' in checked) return checked.url;
  throw invalid(`invalid_${field}`, `${field} ${URL_MESSAGES[checked.problem]}.`);
}

function lineItems(value: unknown): CheckoutLineItem[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX.lineItems) throw invalid('invalid_lineItems', `lineItems must have 1 to ${MAX.lineItems} lines.`);
  return value.map((item: unknown) => {
    if (!isObject(item)) throw invalid('invalid_lineItems', 'Every line needs description, quantity and unitAmount.');
    onlyFields(item, ['description', 'quantity', 'unitAmount'], 'A line');
    return {
      description: text(item.description, 'description', MAX.lineItem),
      quantity: wholeNumber(item.quantity, 'quantity', { min: 1, max: MAX.maxQuantity }),
      unitAmount: amount(item.unitAmount, 'unitAmount'),
    };
  });
}

export const normalCode = (code: string) => code.toUpperCase();
export const isPromoCode = (value: unknown): value is string => typeof value === 'string' && value.length <= MAX.promoCode && /^[A-Za-z0-9][A-Za-z0-9_-]{2,}$/.test(value);

function promoCodes(value: unknown, subtotal: bigint): PromoCodeInput[] {
  if (!Array.isArray(value) || value.length > MAX.promoCodes) throw invalid('invalid_promoCodes', `promoCodes can have up to ${MAX.promoCodes} codes.`);
  const codes = value.map((item: unknown): PromoCodeInput => {
    if (!isObject(item)) throw invalid('invalid_promoCodes', 'Every promo code needs a code and percentBps or amountOff.');
    onlyFields(item, ['code', 'percentBps', 'amountOff'], 'A promo code');
    if (!isPromoCode(item.code)) throw invalid('invalid_promoCodes', `A code has 3 to ${MAX.promoCode} letters, digits, hyphens or underscores.`);
    if (given(item.percentBps) === given(item.amountOff)) throw invalid('invalid_promoCodes', 'A promo code needs exactly one of percentBps and amountOff.');
    const code = normalCode(item.code);
    if (given(item.percentBps)) return { code, percentBps: wholeNumber(item.percentBps, 'percentBps', { min: 1, max: 9_999 }) };
    const amountOff = amount(item.amountOff, 'amountOff', 1n);
    if (BigInt(amountOff) >= subtotal) throw invalid('invalid_amountOff', 'amountOff must be less than the subtotal. A checkout can’t be free.');
    return { code, amountOff };
  });
  if (new Set(codes.map(({ code }) => code)).size !== codes.length) throw invalid('invalid_promoCodes', 'A promo code appears twice.');
  return codes;
}

function customerFields(value: unknown): CustomerFieldRules {
  if (!isObject(value)) throw invalid('invalid_customerFields', 'customerFields takes email and reference.');
  onlyFields(value, ['email', 'reference'], 'customerFields');
  const rules: CustomerFieldRules = {};
  for (const name of ['email', 'reference'] as const) {
    const rule = value[name];
    if (!given(rule)) continue;
    if (rule !== 'optional' && rule !== 'required') throw invalid('invalid_customerFields', `${name} must be "optional" or "required".`);
    rules[name] = rule;
  }
  return rules;
}

function splitShares(value: unknown, payTo: string, mainnet: boolean): SplitShare[] {
  if (!Array.isArray(value) || value.length < 2 || value.length > 3) throw invalid('invalid_splits', 'splits needs two or three recipients.');
  const shares = value.map((item: unknown) => {
    if (!isObject(item)) throw invalid('invalid_splits', 'Every split needs payTo and bps.');
    onlyFields(item, ['payTo', 'bps'], 'A split');
    return { payTo: address(item.payTo, 'splits', mainnet), bps: wholeNumber(item.bps, 'splits', { min: 1, max: 9_999 }) };
  });
  if (new Set(shares.map((share) => share.payTo)).size !== shares.length) throw invalid('invalid_splits', 'Every recipient must be a different address.');
  if (shares[0]!.payTo !== payTo) throw invalid('invalid_splits', 'The first recipient must be payTo.');
  if (shares.reduce((sum, { bps }) => sum + bps, 0) !== 10_000) throw invalid('invalid_splits', 'The shares must add up to 10,000 basis points.');
  return shares;
}

const COMMON = [
  'mode', 'merchantName', 'title', 'description', 'network', 'asset', 'payTo', 'lineItems', 'splits', 'invoiceNumber', 'promoCodes', 'customerFields', 'webhookUrl', 'requireQavviCapsule', 'creditLifetimeSeconds', 'fulfillment',
];
const ONLY = { link: ['redirectUrl'], session: ['orderId', 'expiresInSeconds', 'successUrl', 'cancelUrl'] };

/** Checks everything that the request itself says. Whether the wallets can be paid is asked from the chain afterwards. */
export function checkoutTerms(body: Fields, kind: 'link' | 'session'): CheckoutTerms {
  onlyFields(body, [...COMMON, ...ONLY[kind]]);
  const { mode, network, asset } = body;
  if (mode !== 'product' && mode !== 'invoice' && mode !== 'agent-credits') throw invalid('invalid_mode', 'mode must be product, invoice or agent-credits.');
  if (network !== NETWORK_MAINNET_BRIDGE && network !== NETWORK_EDGENET_PQ) throw invalid('invalid_network', `network must be ${NETWORK_MAINNET_BRIDGE} or ${NETWORK_EDGENET_PQ}.`);
  if (asset !== ASSET_SOL && asset !== ASSET_USDC) throw invalid('invalid_asset', 'asset must be SOL or USDC.');
  const mainnet = network === NETWORK_MAINNET_BRIDGE;
  if (!mainnet && asset !== ASSET_SOL) throw invalid('invalid_asset', 'Edgenet takes only SOL.');
  const credits = mode === 'agent-credits';
  if (credits && mainnet) throw invalid('invalid_network', `agent-credits works only on ${NETWORK_EDGENET_PQ}.`);

  const items = lineItems(body.lineItems);
  const subtotal = items.reduce((sum, item) => sum + BigInt(item.unitAmount) * BigInt(item.quantity), 0n);
  if (subtotal < 1n || subtotal > MAX.maxSubtotal) throw invalid('invalid_lineItems', `The subtotal must be from 1 to ${MAX.maxSubtotal}.`);
  const payTo = address(body.payTo, 'payTo', mainnet);
  const splits = optional(body.splits, (value) => splitShares(value, payTo, mainnet));
  const codes = optional(body.promoCodes, (value) => promoCodes(value, subtotal)) ?? [];
  if (credits && splits) throw invalid('invalid_splits', 'agent-credits can’t be split.');
  if (credits && codes.length > 0) throw invalid('invalid_promoCodes', 'agent-credits can’t have promo codes.');

  const invoiceNumber = optional(body.invoiceNumber, (value) => text(value, 'invoiceNumber', MAX.invoiceNumber));
  if (mode === 'invoice' && invoiceNumber === null) throw invalid('invalid_invoiceNumber', 'An invoice needs an invoiceNumber.');
  if (mode !== 'invoice' && invoiceNumber !== null) throw invalid('invalid_invoiceNumber', 'Only an invoice has an invoiceNumber.');
  if (given(body.requireQavviCapsule) && typeof body.requireQavviCapsule !== 'boolean') throw invalid('invalid_requireQavviCapsule', 'requireQavviCapsule must be true or false.');
  const requireQavviCapsule = body.requireQavviCapsule === true;
  if (requireQavviCapsule && !mainnet) throw invalid('invalid_requireQavviCapsule', `requireQavviCapsule works only on ${NETWORK_MAINNET_BRIDGE}.`);
  // A review covers one transfer, so nobody could pay such a checkout.
  if (requireQavviCapsule && splits) throw invalid('invalid_requireQavviCapsule', 'requireQavviCapsule can’t be combined with splits.');
  if (!credits && given(body.creditLifetimeSeconds)) throw invalid('invalid_creditLifetimeSeconds', 'Only agent-credits has creditLifetimeSeconds.');

  const terms: CheckoutTerms = {
    mode, network, asset, payTo, splits, invoiceNumber, requireQavviCapsule,
    merchantName: text(body.merchantName, 'merchantName', MAX.merchantName),
    title: text(body.title, 'title', MAX.title),
    description: optional(body.description, (value) => text(value, 'description', MAX.description)),
    lineItems: items, subtotal: String(subtotal), promoCodes: codes,
    customerFields: optional(body.customerFields, customerFields) ?? {},
    webhookUrl: optional(body.webhookUrl, (value) => url(value, 'webhookUrl')),
    creditLifetimeSeconds: credits ? wholeNumber(body.creditLifetimeSeconds ?? MAX.creditSeconds.default, 'creditLifetimeSeconds', MAX.creditSeconds) : null,
    redirectUrl: optional(body.redirectUrl, (value) => url(value, 'redirectUrl')),
    successUrl: optional(body.successUrl, (value) => url(value, 'successUrl')),
    cancelUrl: optional(body.cancelUrl, (value) => url(value, 'cancelUrl')),
  };
  smallestShares(terms);
  return terms;
}

/** What each recipient gets with the largest discount. No share may be zero. */
export function smallestShares({ subtotal, promoCodes, splits, payTo }: CheckoutTerms): Array<{ payTo: string; amount: bigint }> {
  const largest = promoCodes.reduce((most, promo) => { const off = discountOf(BigInt(subtotal), promo); return off > most ? off : most; }, 0n);
  const total = BigInt(subtotal) - largest;
  if (!splits) return [{ payTo, amount: total }];
  try { return splitAmounts(total, splits).map((share) => ({ payTo: share.payTo, amount: BigInt(share.amount) })); } catch {
    throw invalid('share_too_small', 'With the largest discount, a share of the split would be zero.');
  }
}

const notFulfillment = (message: string) => invalid('invalid_fulfillment', message);
/** What a purchase unlocks. The value is a secret, so no message repeats any of it. */
export function fulfillmentInput(value: unknown): FulfillmentInput {
  if (!isObject(value)) throw notFulfillment('fulfillment needs a kind and a value.');
  onlyFields(value, ['kind', 'value', 'label'], 'fulfillment');
  const { kind } = value;
  if (kind !== 'url' && kind !== 'invite' && kind !== 'license' && kind !== 'text') throw notFulfillment('fulfillment.kind must be url, invite, license or text.');
  const label = optional(value.label, (one) => plain(one, 'fulfillment.label', MAX.fulfillmentLabel));
  const isLink = kind === 'url' || kind === 'invite';
  let secret = plain(value.value, 'fulfillment.value', isLink ? MAX.fulfillmentUrl : MAX.fulfillmentText, kind === 'text');
  if (isLink) {
    if (!isFulfillmentUrl(secret) || !new URL(secret).hostname.includes('.')) throw notFulfillment('fulfillment.value must be an https address without a user name or password.');
    // As a browser would open it, so that a name in other letters is shown for what it is.
    secret = new URL(secret).href;
    if (secret.length > MAX.fulfillmentUrl) throw notFulfillment(`fulfillment.value must have at most ${MAX.fulfillmentUrl} characters.`);
  }
  return { kind, value: secret, ...(label !== null && { label }) };
}
function plain(value: unknown, field: string, max: number, lines = false): string {
  if (typeof value !== 'string') throw notFulfillment(`${field} must be text.`);
  const trimmed = (lines ? value.replaceAll('\r\n', '\n') : value).trim();
  if (!trimmed || trimmed.length > max) throw notFulfillment(`${field} must have 1 to ${max} characters.`);
  if (HIDDEN.test(lines ? trimmed.replaceAll('\n', '') : trimmed) || !/[\p{L}\p{N}\p{P}\p{S}]/u.test(trimmed)) throw notFulfillment(`${field} has a control, invisible or direction-changing character.`);
  return trimmed;
}

export const sessionOrderId = (value: unknown) => optional(value, (id) => text(id, 'orderId', MAX.orderId));
export const sessionSeconds = (value: unknown) => wholeNumber(value ?? MAX.sessionSeconds.default, 'expiresInSeconds', MAX.sessionSeconds);

const EMAIL = /^[^\s@"(),:;<>[\\\]]+@[^\s@"(),:;<>[\\\]]+\.[^\s@"(),:;<>[\\\].]+$/;
/** Only what the seller asks for is taken, and nothing that it requires may be missing. Null if there is nothing. */
export function customerDetails(value: unknown, rules: CustomerFieldRules): CustomerDetails | null {
  if (given(value) && !isObject(value)) throw invalid('invalid_customer', 'customer takes email and reference.');
  const from = (value ?? {}) as Fields;
  onlyFields(from, ['email', 'reference'], 'customer');
  const details: CustomerDetails = {};
  for (const name of ['email', 'reference'] as const) {
    const item = from[name];
    if (!given(item) || item === '') {
      if (rules[name] === 'required') throw invalid('customer_required', `The seller asks for ${name === 'email' ? 'an email address' : 'a reference'}. Send it as customer.${name}.`);
      continue;
    }
    if (!rules[name]) throw invalid('invalid_customer', `This checkout doesn’t ask for ${name}.`);
    details[name] = text(item, name, MAX[name]);
    if (name === 'email' && !EMAIL.test(details.email!)) throw invalid('invalid_email', 'This is not an email address.');
  }
  return Object.keys(details).length > 0 ? details : null;
}
export const needsCustomer = (rules: CustomerFieldRules) => Object.values(rules).includes('required');
