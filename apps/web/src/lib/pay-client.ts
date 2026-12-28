import type { CheckoutAsset, CheckoutLineItem, CheckoutMode, CheckoutNetwork, CustomerFieldRules, FulfillmentInput, FulfillmentKind, PaymentLinkInput, PromoCodeInput, PublicCheckout, SplitShare } from '@pq402xyz/sdk';
import { PAY_LIMITS } from './pay-rules';

/**
 * What the link builder and the checkout page share, without loading the SDK. Every amount is a string of whole numbers in the
 * asset's smallest unit, and nothing here goes through a floating-point number.
 */
export const MAINNET: CheckoutNetwork = 'solana-mainnet-bridge';
export const EDGENET: CheckoutNetwork = 'solana-edgenet-pq';
export const EDGENET_LABEL = 'Solana test network · Test SOL';
export const MAINNET_LABEL = 'Solana Mainnet';
/** The exact words that go with every Mainnet payment. A test compares them with the SDK's. */
export const MAINNET_NOTICE = 'Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.';
export const NOT_VERIFIED = 'PQ402 hasn’t verified this seller';

/** Why a webhook didn't arrive, for the seller. */
export const WEBHOOK_PROBLEMS: Record<string, string> = {
  http_status: 'Your server has to answer with a status from 200 to 299.', redirect_not_followed: 'PQ402 doesn’t follow redirects. Use the final address.', timeout: 'Your server took more than 5 seconds. Answer first, then do the work.',
  certificate_invalid: 'Your server’s HTTPS certificate isn’t valid. Renew or replace it.', connection_failed: 'PQ402 couldn’t connect to your server. Check that it is running.', host_not_found: 'No server was found at this address. Check the URL.', host_not_public: 'This address points to a private network. Use a public one.',
};

const DECIMALS: Record<CheckoutAsset, number> = { SOL: 9, USDC: 6 };
const U64_MAX = 0xffff_ffff_ffff_ffffn;

/** A typed number such as "0.5" as a whole number of its smallest parts. Null if it is anything else, or too precise. */
export function parseDecimal(text: string, decimals: number): bigint | null {
  const match = /^(\d{1,20})(?:\.(\d{1,20}))?$/.exec(text.trim());
  if (!match) return null;
  const fraction = match[2] ?? '';
  if (fraction.length > decimals) return null;
  return BigInt(match[1]! + fraction.padEnd(decimals, '0'));
}
/** A price. Null if it isn't a number above zero that the asset can express. */
export function parseAmount(text: string, asset: CheckoutAsset): string | null {
  const value = parseDecimal(text, DECIMALS[asset]);
  return value !== null && value > 0n && value <= U64_MAX ? String(value) : null;
}
const TOO_LARGE = 'That total is too large for one payment. Lower the price.';
/** What to change about a price that `parseAmount` refused. */
function priceProblem(text: string, asset: CheckoutAsset): string {
  const typed = text.trim();
  const number = /^\d+(?:\.(\d+))?$/.exec(typed);
  if (typed && !typed.startsWith('-') && !number) return 'Use only digits and a decimal point, such as 0.5 or 1000.';
  if (number && /[1-9]/.test(typed) && (number[1] ?? '').length <= DECIMALS[asset]) return TOO_LARGE;
  return `Enter a price above 0, with up to ${DECIMALS[asset]} decimals.`;
}
/** A share in percent, with up to two decimals, as basis points. */
export function parsePercent(text: string): number | null {
  const value = parseDecimal(text, 2);
  return value !== null && value > 0n && value <= 10_000n ? Number(value) : null;
}
export function formatDecimal(units: string | bigint, decimals: number, atLeast = 0): string {
  const digits = String(units).padStart(decimals + 1, '0');
  const whole = digits.slice(0, digits.length - decimals).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fraction = digits.slice(digits.length - decimals).replace(/0+$/, '').padEnd(atLeast, '0');
  return fraction ? `${whole}.${fraction}` : whole;
}
export const formatPercent = (bps: number) => `${formatDecimal(String(bps), 2)}%`;
/** With its unit. Edgenet's SOL is always called test SOL, so nobody takes it for money. */
export function formatAmount(units: string | bigint, asset: CheckoutAsset, network: CheckoutNetwork): string {
  if (asset === 'USDC') return `${formatDecimal(units, DECIMALS.USDC, 2)} USDC`;
  return `${formatDecimal(units, DECIMALS.SOL)} ${network === EDGENET ? 'Test SOL' : 'SOL'}`;
}

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
/** Whether this is 32 bytes in base58. The server decides whether it is a wallet that can be paid. */
export function isAddress(text: string): boolean {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(text)) return false;
  let value = 0n;
  for (const char of text) value = value * 58n + BigInt(ALPHABET.indexOf(char));
  const zeros = /^1*/.exec(text)![0].length;
  return zeros + Math.ceil((value === 0n ? '' : value.toString(16)).length / 2) === 32;
}
export const shorten = (text: string, n = 6) => (text.length > n * 2 + 1 ? `${text.slice(0, n)}…${text.slice(-n)}` : text);

/** An HTTPS address without credentials or a port of its own. Everything else, such as `javascript:`, is null. */
export function safeUrl(text: string | null | undefined): URL | null {
  try {
    const url = new URL(text ?? '');
    return url.protocol === 'https:' && !url.username && !url.password && !url.port && url.hostname.includes('.') ? url : null;
  } catch { return null; }
}

/** What the page keeps while someone fills in the form. Text stays text until it is sent. */
export interface BuilderForm {
  mode: CheckoutMode;
  network: CheckoutNetwork;
  asset: CheckoutAsset;
  merchantName: string;
  title: string;
  description: string;
  payTo: string;
  /** For `product` and `agent-credits`. */
  price: string;
  invoiceNumber: string;
  items: { description: string; quantity: string; price: string }[];
  /** Empty, or two or three. The first is the seller, so its address is `payTo`. */
  splits: { payTo: string; percent: string }[];
  promoCodes: { code: string; kind: 'percent' | 'amount'; value: string }[];
  email: '' | 'optional' | 'required';
  reference: '' | 'optional' | 'required';
  redirectUrl: string;
  webhookUrl: string;
  requireQavviCapsule: boolean;
  creditDays: '1' | '7' | '30' | '90';
  /** What the buyer gets after paying. The value is a secret. */
  unlockKind: '' | FulfillmentKind;
  unlockValue: string;
  unlockLabel: string;
}

export const EMPTY_FORM: BuilderForm = {
  mode: 'product', network: MAINNET, asset: 'USDC', merchantName: '', title: '', description: '', payTo: '', price: '', invoiceNumber: '',
  items: [{ description: '', quantity: '1', price: '' }], splits: [], promoCodes: [], email: '', reference: '',
  redirectUrl: '', webhookUrl: '', requireQavviCapsule: false, creditDays: '30', unlockKind: '', unlockValue: '', unlockLabel: '',
};
const preset = (changes: Partial<BuilderForm>): BuilderForm => ({ ...EMPTY_FORM, ...changes });

/** Starting points. None has a wallet or a business name: those are the seller's to fill in. */
export const PRESETS: { id: string; label: string; detail: string; form: BuilderForm }[] = [
  { id: 'saas', label: 'SaaS Pro Plan', detail: '$29 USDC', form: preset({ title: 'Pro Plan', description: 'One month of the Pro plan.', price: '29', email: 'required' }) },
  { id: 'invoice', label: 'Agency Invoice #104', detail: '0.5 SOL', form: preset({ mode: 'invoice', asset: 'SOL', title: 'Website design', invoiceNumber: '104', items: [{ description: 'Landing page design', quantity: '1', price: '0.35' }, { description: 'Design revisions', quantity: '3', price: '0.05' }] }) },
  { id: 'credits', label: 'AI Agent Credit Pack', detail: '0.005 Test SOL', form: preset({ mode: 'agent-credits', network: EDGENET, asset: 'SOL', title: 'API credit pack', description: 'Prepaid credit for API calls.', price: '0.005' }) },
  { id: 'split', label: 'Marketplace 90/10 Split', detail: '$50 USDC', form: preset({ title: 'Marketplace order', description: 'The seller gets 90% and the marketplace 10%, in one transaction.', price: '50', splits: [{ payTo: '', percent: '90' }, { payTo: '', percent: '10' }] }) },
];

/** The server refuses these too: control, invisible and direction-changing characters can make text look like another one. */
const HIDDEN = /[\u034F\p{Cc}\p{Zl}\p{Zp}\p{Cs}\u00AD\u061C\u115F\u1160\u180E\u200B\u200E\u200F\u202A-\u202E\u2060-\u206F\u2800\u3164\uFEFF\uFFA0\uFFF9-\uFFFB\u{E0000}-\u{E0FFF}]/u;

export type FormErrors = Record<string, string>;

/** Changes that the choice of a mode or a network forces, so the form can never hold a combination the server refuses. */
export function settle(form: BuilderForm): BuilderForm {
  const credits = form.mode === 'agent-credits';
  const network = credits ? EDGENET : form.network;
  return {
    ...form,
    network,
    asset: network === EDGENET ? 'SOL' : form.asset,
    splits: credits ? [] : form.splits,
    promoCodes: credits ? [] : form.promoCodes,
    requireQavviCapsule: network === MAINNET && form.requireQavviCapsule,
  };
}

/**
 * The item and the price that the homepage passes on as `#title=…&price=…`. Whatever isn't valid is left out, and nothing else is
 * ever read: a link that could fill in a wallet or a business name would let someone else choose who gets paid.
 */
export function readItemHash(hash: string): Partial<Pick<BuilderForm, 'title' | 'price'>> {
  const given = new URLSearchParams(hash.replace(/^#/, ''));
  const title = given.get('title')?.trim() ?? '', price = given.get('price') ?? '';
  const units = /^\d+(\.\d{1,6})?$/.test(price) ? parseAmount(price, 'USDC') : null;
  return {
    ...(title && title.length <= PAY_LIMITS.title && !HIDDEN.test(title) && { title }),
    ...(units && BigInt(units) <= PAY_LIMITS.maxSubtotal && { price }),
  };
}

function lineItems(form: BuilderForm): { description: string; quantity: number; unitAmount: string | null }[] {
  if (form.mode !== 'invoice') return [{ description: form.title.trim(), quantity: 1, unitAmount: parseAmount(form.price, form.asset) }];
  return form.items.map((item) => ({
    description: item.description.trim(),
    quantity: /^[1-9]\d{0,6}$/.test(item.quantity.trim()) ? Number(item.quantity) : 0,
    unitAmount: parseAmount(item.price, form.asset),
  }));
}
export const UNLOCK_KINDS: Record<FulfillmentKind, string> = { url: 'Private link', invite: 'Invite link', license: 'License key', text: 'Private text' };
/** What the server takes, or what is wrong with it. The dashboard uses it too. */
export function unlockInput(kind: FulfillmentKind, raw: string, rawLabel: string): { input: FulfillmentInput; errors: null } | { input: null; errors: { unlockValue?: string; unlockLabel?: string } } {
  const errors: { unlockValue?: string; unlockLabel?: string } = {};
  const value = raw.trim(), label = rawLabel.trim();
  const link = kind === 'url' || kind === 'invite';
  const max = link ? PAY_LIMITS.fulfillmentUrl : PAY_LIMITS.fulfillmentText;
  if (!value) errors.unlockValue = 'Enter what the buyer gets.';
  else if (value.length > max) errors.unlockValue = `Use at most ${max.toLocaleString('en-US')} characters.`;
  else if (HIDDEN.test(kind === 'text' ? value.replace(/\r?\n/g, '') : value)) errors.unlockValue = kind === 'text' ? 'Remove tabs and invisible characters.' : 'Remove line breaks and invisible characters.';
  else if (link && !isPrivateLink(value)) errors.unlockValue = 'Enter an https:// address without a user name or password.';
  if (label.length > PAY_LIMITS.fulfillmentLabel) errors.unlockLabel = `Use at most ${PAY_LIMITS.fulfillmentLabel} characters.`;
  else if (HIDDEN.test(label)) errors.unlockLabel = 'Remove line breaks and invisible characters.';
  return errors.unlockValue || errors.unlockLabel ? { input: null, errors } : { input: { kind, value, ...(label && { label }) }, errors: null };
}
function isPrivateLink(text: string): boolean {
  try { const url = new URL(text); return url.protocol === 'https:' && !url.username && !url.password && url.hostname.includes('.'); } catch { return false; }
}
const customerRules = (form: BuilderForm): CustomerFieldRules => ({ ...(form.email && { email: form.email }), ...(form.reference && { reference: form.reference }) });

/** The request for `POST /api/v1/pay/links`, or what is still wrong, by field. The server checks everything again. */
export function toLinkInput(raw: BuilderForm): { input: PaymentLinkInput; errors: null } | { input: null; errors: FormErrors } {
  const form = settle(raw);
  const errors: FormErrors = {};
  const text = (field: string, value: string, max: number, missing?: string) => {
    if (!value.trim()) { if (missing) errors[field] = missing; }
    else if (value.trim().length > max) errors[field] = `Use at most ${max} characters.`;
    else if (HIDDEN.test(value.trim())) errors[field] = 'Remove line breaks and invisible characters.';
  };
  const wallet = (field: string, value: string, missing: string) => {
    if (!value.trim()) errors[field] = missing;
    else if (!isAddress(value.trim())) errors[field] = 'That isn’t a Solana address. Paste all 32 to 44 characters.';
  };

  text('merchantName', form.merchantName, PAY_LIMITS.merchantName, 'Enter your business name.');
  text('title', form.title, PAY_LIMITS.title, 'Enter a name for what you’re selling.');
  text('description', form.description, PAY_LIMITS.description);
  wallet('payTo', form.payTo, 'Enter your wallet address.');
  const items = lineItems(form);
  if (form.mode === 'invoice') {
    text('invoiceNumber', form.invoiceNumber, PAY_LIMITS.invoiceNumber, 'Enter the invoice number.');
    items.forEach((item, i) => {
      text(`items.${i}.description`, item.description, PAY_LIMITS.lineItem, 'Describe this line.');
      if (item.quantity < 1 || item.quantity > PAY_LIMITS.maxQuantity) errors[`items.${i}.quantity`] = 'Enter a whole number, 1 or more.';
      if (!item.unitAmount) errors[`items.${i}.price`] = priceProblem(form.items[i]!.price, form.asset);
    });
  } else if (!items[0]!.unitAmount) errors.price = priceProblem(form.price, form.asset);
  const total = items.reduce((sum, item) => sum + BigInt(item.unitAmount ?? 0) * BigInt(item.quantity), 0n);
  if (total > PAY_LIMITS.maxSubtotal) errors[form.mode === 'invoice' ? 'items.0.price' : 'price'] = TOO_LARGE;

  let splits: SplitShare[] | undefined;
  if (form.splits.length) {
    splits = form.splits.map((share, i) => {
      const bps = parsePercent(share.percent);
      if (!bps || bps >= 10_000) errors[`splits.${i}.percent`] = 'Enter a share above 0% and below 100%.';
      if (i > 0) wallet(`splits.${i}.payTo`, share.payTo, 'Enter this recipient’s wallet.');
      return { payTo: i === 0 ? form.payTo.trim() : share.payTo.trim(), bps: bps ?? 0 };
    });
    const sum = splits.reduce((all, share) => all + share.bps, 0);
    if (sum !== 10_000 && !Object.keys(errors).some((key) => key.endsWith('.percent'))) errors['splits.0.percent'] = `The shares add up to ${formatPercent(sum)} and must be 100%. Change one of them.`;
    splits.forEach((share, i) => { if (share.payTo && splits!.findIndex((other) => other.payTo === share.payTo) !== i) errors[`splits.${i}.payTo`] = 'Each recipient needs a different wallet.'; });
  }

  const promoCodes = form.promoCodes.map((promo, i): PromoCodeInput => {
    const code = promo.code.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{2,31}$/.test(code)) errors[`promoCodes.${i}.code`] = 'Use 3 to 32 letters, digits, - or _, starting with a letter or digit.';
    else if (form.promoCodes.findIndex((other) => other.code.trim().toUpperCase() === code.toUpperCase()) !== i) errors[`promoCodes.${i}.code`] = 'This code is already in the list.';
    if (promo.kind === 'percent') {
      const percentBps = parsePercent(promo.value);
      if (!percentBps || percentBps >= 10_000) errors[`promoCodes.${i}.value`] = 'Enter more than 0% and less than 100%.';
      return { code, percentBps: percentBps ?? 0 };
    }
    const amountOff = parseAmount(promo.value, form.asset);
    if (!amountOff || BigInt(amountOff) >= total) errors[`promoCodes.${i}.value`] = 'Enter an amount below the total.';
    return { code, amountOff: amountOff ?? '0' };
  });
  for (const field of ['redirectUrl', 'webhookUrl'] as const) {
    if (form[field].trim() && !safeUrl(form[field].trim())) errors[field] = 'Enter a public https:// address.';
  }
  const fulfillment = form.unlockKind ? unlockInput(form.unlockKind, form.unlockValue, form.unlockLabel) : null;
  Object.assign(errors, fulfillment?.errors);
  if (Object.keys(errors).length) return { input: null, errors };

  const customerFields = customerRules(form);
  return {
    errors: null,
    input: {
      mode: form.mode, merchantName: form.merchantName.trim(), title: form.title.trim(),
      ...(form.description.trim() && { description: form.description.trim() }),
      network: form.network, asset: form.asset, payTo: form.payTo.trim(), lineItems: items as CheckoutLineItem[],
      ...(splits && { splits }),
      ...(form.mode === 'invoice' && { invoiceNumber: form.invoiceNumber.trim() }),
      ...(promoCodes.length && { promoCodes }),
      ...(Object.keys(customerFields).length && { customerFields }),
      ...(form.redirectUrl.trim() && { redirectUrl: form.redirectUrl.trim() }),
      ...(form.webhookUrl.trim() && { webhookUrl: form.webhookUrl.trim() }),
      ...(form.requireQavviCapsule && { requireQavviCapsule: true }),
      ...(form.mode === 'agent-credits' && { creditLifetimeSeconds: Number(form.creditDays) * 86_400 }),
      ...(fulfillment?.input && { fulfillment: fulfillment.input }),
    },
  };
}

/** The unfinished form as the checkout would show it. Whatever is missing stays empty, and the checkout says so. */
export function previewOf(raw: BuilderForm): PublicCheckout {
  const form = settle(raw);
  const items = lineItems(form).map((item) => ({ ...item, unitAmount: item.unitAmount ?? '0' }));
  const shares = form.splits.map((share, i) => ({ payTo: (i === 0 ? form.payTo : share.payTo).trim(), bps: parsePercent(share.percent) ?? 0 }));
  return {
    id: 'preview', kind: 'link', status: 'active', mode: form.mode, merchantName: form.merchantName.trim(), title: form.title.trim(),
    description: form.description.trim() || null, network: form.network, asset: form.asset, payTo: form.payTo.trim(), lineItems: items,
    subtotal: String(items.reduce((sum, item) => sum + BigInt(item.unitAmount) * BigInt(item.quantity), 0n)),
    splits: shares.length ? shares : null, invoiceNumber: form.mode === 'invoice' ? form.invoiceNumber.trim() || null : null,
    acceptsPromoCodes: form.promoCodes.length > 0, customerFields: customerRules(form), requireQavviCapsule: form.requireQavviCapsule,
    creditLifetimeSeconds: form.mode === 'agent-credits' ? Number(form.creditDays) * 86_400 : null,
    fulfillment: form.unlockKind ? { kind: form.unlockKind, label: form.unlockLabel.trim() || null } : null,
    redirectUrl: null, successUrl: null, cancelUrl: null, createdAt: '', expiresAt: null, url: '', endpoint: '', receiptId: null,
  };
}
/** What a split pays each recipient, rounded the way the server does it. Null while the shares don't add up. */
export function shareAmounts(total: string, shares: SplitShare[]): string[] | null {
  if (shares.reduce((sum, share) => sum + share.bps, 0) !== 10_000) return null;
  const amounts = shares.map((share) => (BigInt(total) * BigInt(share.bps)) / 10_000n);
  amounts[0]! += BigInt(total) - amounts.reduce((sum, amount) => sum + amount, 0n);
  return amounts.map(String);
}
