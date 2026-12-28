import { createPublicKey, verify } from 'node:crypto';
import {
  ASSET_USDC, base58Encode, base64ToBytes, BRIDGE_NOTICE, bytesToBase64, isMainnetWallet, NETWORK_MAINNET_BRIDGE, orderDigest, USDC_DECIMALS, USDC_MINT, X402_VERSION,
  type CheckoutOrder, type CheckoutReceipt, type EdgenetRpc, type PaymentRequired, type SignedDeliveryReceipt,
} from '@pq402xyz/sdk';
import { checkPriorityFee, MAX_PRIORITY_FEE_LAMPORTS } from './mainnet-fee';
import { MAINNET_TOOLS, TOOLS, type MainnetAsset, type MainnetStatus, type ToolName } from './agent-chat-rules';
import { parseAddress } from './exposure';
import { getFacilitator } from './facilitator';
import { Unavailable } from './paid';
import { audit } from './paid-audit';
import { quantumAudit, solanaSnapshot } from './paid-endpoints';
import { snapshot } from './paid-snapshot';
import { assertRecipients, chainDown, checkAuthorization, checkLanded, checkSigned, isAuthorizationFor, isSignature, lastValidHeight, look, readPayment, requirementsFor, rpcFor, type CheckedPayment, type OfferedPayment } from './pay-chain';
import { signedId, withTrueCharge } from './pay-charged';
import { latestBlockhash, visitorKey } from './pay-checkout';
import { paidResponse, payOrigin, payRoute, readPaidRequest, shareMainnet, sweepLater, termsResponse } from './pay-http';
import { isObject, onlyFields } from './pay-input';
import { plainAmount } from './pay-money';
import { parse, type AttemptRecord, type SentAttempt, type Stored } from './pay-records';
import { invalid, orElse, outcomeUnknown, PayRefusal } from './pay-refusal';
import { drive, FIRST_LOOK_MS, hashText, landedAfterAll, problemMessage, record, usedElsewhere } from './pay-settle';
import { ANY, commit, countUse, mainnetClaim, payKeys, read, type Change } from './pay-store';
import { clientIp, mainnetToolRateLimiter, payReadRateLimiter } from './rate-limit';
import { redisConfig } from './redis';

/**
 * The agent's tools for real SOL or USDC, over Bridge Mode. The buyer signs, and PQ402 sends the transfer, straight to
 * PQ402_AGENT_PAY_TO. Checking, sending, finality, receipts and recovery are the checkout's own code. What differs is that
 * the data is made before the transfer is sent, and written down together with the payment. So nobody pays for a failed lookup,
 * and whoever asks again with the same payment gets the same data.
 */
const NETWORK = NETWORK_MAINNET_BRIDGE;
const ASSETS = ['SOL', 'USDC'] as const satisfies readonly MainnetAsset[];
/** Together they stay under the 60 seconds that a request can take. */
const WAIT_MS = 40_000;
const LOOKUP_MS = 20_000;
const MAX_TRIES = 4;
const KEEP_RESULT = 365 * 86_400;
/** Much longer than a blockhash lives. Afterwards nobody can send the payment anyway. */
const KEEP_REFUSED = 3_600;
/** New payments in a minute, counted in the store, so for all servers together. */
const NEW_PER_VISITOR = 20, NEW_PER_PAYER = 20, NEW_IN_TOTAL = 120;
/** Not the hash of any merchant token, so no dashboard shows these payments as its own. */
const ACCOUNT = hashText('pq402-agent-mainnet');
const resultKey = (transaction: string) => `pq402:agent:mainnet-result:${transaction}`;
/** Apart from the checkout's records, so that nothing said here about a transaction counts there. */
const refusedKey = (transaction: string) => `pq402:agent:mainnet-refused:${transaction}`;

type Sale = { name: ToolName; endpoint: string; address: string | null; resource: string };
const ENDPOINTS: Record<ToolName, string> = { check_wallet: quantumAudit.id, read_solana: solanaSnapshot.id };

/** The whole query has to be the one that the terms name, so that a payment has a single address. */
function saleFor(name: ToolName, request: Request): Sale {
  const url = new URL(request.url);
  let address: string | null = null;
  if (TOOLS[name].input === 'address') {
    const given = url.searchParams.get('address');
    if (!given) throw invalid('address_required', 'Put the wallet to audit in the URL, as ?address=.');
    address = parseAddress(given);
    if (address === null || address !== given) throw invalid('invalid_address', 'address must be a Solana address in base58.');
  }
  const query = address === null ? '' : `?address=${address}`;
  if (url.search !== query) throw invalid('unknown_field', address === null ? 'This URL takes no parameters.' : 'The URL takes only address.');
  return { name, endpoint: ENDPOINTS[name], address, resource: `${payOrigin(request)}${MAINNET_TOOLS[name].path}${query}` };
}

/** The same input always gives the same order, so it needn't be stored before it is paid. */
function orderFor({ name, endpoint, address }: Sale, asset: MainnetAsset, payTo: string): CheckoutOrder {
  const price = String(MAINNET_TOOLS[name].price[asset]);
  const { label } = TOOLS[name];
  return {
    v: 1, checkoutId: `paid-${endpoint}`, mode: 'product', merchantName: 'PQ402', title: label, invoiceNumber: null,
    lineItems: [{ description: address === null ? label : `${label} of ${address}`, quantity: 1, unitAmount: price }],
    subtotal: price, discount: '0', total: price, network: NETWORK, asset, payTo, splits: null, customerCommitment: null, creditSessionId: null,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Whether real payments can be taken

const AVAILABLE_MS = 5_000;
let recent: { until: number; setting: string; assets: Promise<MainnetAsset[]> } | null = null;
export const forgetAvailability = () => { recent = null; };
const setting = () => process.env.PQ402_AGENT_PAY_TO?.trim() ?? '';

/** The recipient, or null where real payments aren't set up at all. There is no default for real money. */
function recipient(): string | null {
  const payTo = setting();
  const { mainnetRpc, keys } = getFacilitator();
  // After a restart, nobody could check a receipt that was signed with a temporary key.
  return isMainnetWallet(payTo) && redisConfig() && mainnetRpc && !keys.ephemeral ? payTo : null;
}

/** What the recipient can take now. Each asset is checked by itself, and one that can't be checked isn't offered. */
function assetsNow(): Promise<MainnetAsset[]> {
  if (!recent || recent.until <= Date.now() || recent.setting !== setting()) {
    recent = { until: Date.now() + AVAILABLE_MS, setting: setting(), assets: checkAssets().catch(() => []) };
  }
  return recent.assets;
}
async function checkAssets(): Promise<MainnetAsset[]> {
  const payTo = recipient();
  if (payTo === null || !(await getFacilitator().mainnetRpc!.isReady())) return [];
  await read([payKeys.unsettled]);
  const able = await Promise.all(ASSETS.map((asset) => assertRecipients(NETWORK, asset, [{ payTo, amount: smallestPrice(asset) }]).then(() => true, () => false)));
  return ASSETS.filter((_, i) => able[i]);
}
const smallestPrice = (asset: MainnetAsset) => BigInt(Math.min(...Object.values(MAINNET_TOOLS).map(({ price }) => price[asset])));
const unavailable = () => new PayRefusal(503, 'mainnet_payments_unavailable', 'Mainnet payments aren’t available here right now.');

// ---------------------------------------------------------------------------------------------------------------------
// Terms

async function termsFor(sale: Sale): Promise<PaymentRequired> {
  const payTo = recipient();
  const assets = await assetsNow();
  if (payTo === null || assets.length === 0) throw unavailable();
  const { blockhash, lastValidBlockHeight } = await latestBlockhash(NETWORK);
  const receiptPublicKey = bytesToBase64(getFacilitator().keys.mldsa65.publicKey);
  return {
    x402Version: X402_VERSION, error: 'PAYMENT-SIGNATURE header is required', resource: { url: sale.resource, description: TOOLS[sale.name].label, mimeType: 'application/json' },
    accepts: assets.map((asset) => {
      const order = orderFor(sale, asset, payTo);
      return requirementsFor(order, orderDigest(order), {
        notice: BRIDGE_NOTICE, ...(asset === ASSET_USDC && { mint: USDC_MINT, decimals: USDC_DECIMALS }), authorizationScheme: 'ml-dsa-65', transferScheme: 'ed25519', commitment: 'finalized', submit: 'server',
        receiptPublicKey, recentBlockhash: blockhash, lastValidBlockHeight, checkoutId: order.checkoutId, order,
      });
    }),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The payment

export interface ToolAnswer { ok: true; endpoint: string; result: unknown; transaction: string; network: string; order: CheckoutOrder; receipt: SignedDeliveryReceipt; repeated: boolean }

async function buy(sale: Sale, offered: unknown, digestGiven: unknown, visitor: string): Promise<ToolAnswer> {
  const payment = readPayment(offered, NETWORK);
  const deadline = Date.now() + WAIT_MS;
  for (let i = 0; i < MAX_TRIES; i += 1) {
    const [text, refused] = await orElse(read([payKeys.attempt(payment.transaction), refusedKey(payment.transaction)]), outcomeUnknown);
    const known = parse<AttemptRecord>(text);
    // Before anything about new payments, so that what was paid for is still there when nothing is for sale.
    if (known) assertSame(known.value, sale, payment, digestGiven);
    if (known?.value.state === 'sent' && getFacilitator().keys.ephemeral) throw outcomeUnknown('service_unavailable');
    if (known && !(await landedAfterAll(known.value, NETWORK))) {
      return answer(sale, known.value.state === 'sent' ? await drive(known as Stored<SentAttempt>, deadline) : known.value, true);
    }

    const payTo = recipient();
    if (payTo === null) throw unavailable();
    const asset = ASSETS.find((one) => one === payment.authorization!.fields.asset);
    if (!asset) throw wrongAsset();
    const order = orderFor(sale, asset, payTo);
    const digest = orderDigest(order);
    if (digestGiven !== undefined && digestGiven !== digest) throw new PayRefusal(402, 'order_mismatch', 'The payment is for another order. Ask for the terms again.');

    if (payment.wire !== null) {
      // Costs nobody anything but a moment, so junk never counts towards a limit that others share.
      // All but the expiry, which can't be judged before the chain says whether the transfer has landed.
      const checked = await checkSigned(order, digest, true, sale.resource, payment, 0);
      if (i === 0) await countVisitor(visitor);
      const rpc = await rpcFor(NETWORK);
      const already = await orElse(look(rpc, NETWORK, payment.transaction, Infinity), () => chainDown(NETWORK));
      if (already === 'failed') throw new PayRefusal(402, 'transaction_failed', problemMessage('transaction_failed'));
      if (already === 'absent') {
        checkAuthorization(payment.authorization!, order, digest, true, sale.resource);
        if (refused) throw refusedBefore(refused);
        // Only here: a transfer that has landed counts in either asset, whatever is offered now.
        const assets = await assetsNow();
        if (assets.length === 0) throw unavailable();
        if (!assets.includes(asset)) throw wrongAsset();
        assertFairFee(payment.wire);
        await assertWouldPay(rpc, payment.wire);
        // Only payments that can really go through count here, so filling this up costs real money.
        await countOnce(payment.transaction, checked.payer);
        const result = await lookUp(sale);
        const started = await begin(attemptOf(sale, order, digest, payment, checked), result, rpc);
        if (!started) continue;
        return answer(sale, await drive(started, deadline, true), false);
      }
    }
    // The buyer sent it without waiting for PQ402, or it was given up here and landed all the same. The money has moved, so it counts.
    if (i === 0 && payment.wire === null) await countVisitor(visitor);
    const checked = await checkLanded(order, digest, true, sale.resource, payment);
    await assertUnclaimed(sale, payment.transaction);
    const result = await landedResult(sale, payment.transaction);
    return answer(sale, await record(attemptOf(sale, order, digest, { ...payment, wire: '' }, checked), checked.amount, null, [result]), false);
  }
  throw outcomeUnknown('checkout_busy', 'Too many requests arrived for this payment at once. Send the identical request again.');
}

const wrongAsset = () => new PayRefusal(402, 'asset_mismatch', 'This asset isn’t accepted here now. Pay in one that the terms offer.');

/** Checking a payment costs RPC calls and a lookup before anyone has paid. Over a limit, nothing is said about the money. */
const countVisitor = (visitor: string) => count(`agent-mainnet:${visitorKey(visitor)}`, NEW_PER_VISITOR);
/**
 * Copies of one payment count once, so nobody fills the total with a payment that goes out once or never. Copies that arrive while
 * the first is being counted wait for it. If a limit refuses the first one, the mark goes, and the next request counts again.
 */
async function countOnce(transaction: string, payer: string): Promise<void> {
  const key = payKeys.rate(`agent-mainnet:counted:${transaction}`);
  for (let i = 0; i < 20; i += 1) {
    if (await orElse(commit([{ key, from: null, to: 'counting', ttl: 60 }]), outcomeUnknown)) {
      try {
        await count(`agent-mainnet:payer:${payer}`, NEW_PER_PAYER);
        await count('agent-mainnet:all', NEW_IN_TOTAL);
      } catch (error) {
        await commit([{ key, from: ANY, to: null }]).catch(() => undefined);
        throw error;
      }
      await orElse(commit([{ key, from: ANY, to: 'counted', ttl: 60 }]), outcomeUnknown);
      return;
    }
    if ((await orElse(read([key]), outcomeUnknown))[0] === 'counted') return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw outcomeUnknown('payment_processing', 'Another request is handling this payment. Send the identical request again. It can’t be paid twice.', { transaction });
}
async function count(name: string, limit: number): Promise<void> {
  if (await orElse(countUse(name, limit, 60), outcomeUnknown)) return;
  const retryAfterSeconds = 60 - (Math.floor(Date.now() / 1000) % 60);
  throw new PayRefusal(429, 'rate_limited', `Too many payments at once. Send the identical request again in ${retryAfterSeconds} seconds.`, 'unknown', { retryAfterSeconds });
}

/** A wallet may set the priority fee, and what it sets is gone. */
function assertFairFee(wire: string): void {
  const fee = checkPriorityFee(base64ToBytes(wire), base58Encode);
  if (fee === 'ok') return;
  throw new PayRefusal(402, 'priority_fee_too_high', fee === 'invalid' ? 'The transaction’s priority fee can’t be read, so it wasn’t sent. Nothing was paid.' : `The priority fee is above ${plainAmount(String(MAX_PRIORITY_FEE_LAMPORTS), 'SOL')} SOL, so the payment wasn’t sent. Nothing was paid.`);
}

/**
 * A refusal may say that nothing was paid only once nothing can be. The same payment may be in another request that is still
 * making its data. So the refusal is written down first, in a step that counts only while the payment isn't being sent, and
 * `begin` counts only without a refusal. Whichever is first wins, and the other one knows.
 *
 * Only a transaction that its payer has really signed is written down and named. Anyone can make up the others, or copy an ID.
 */
async function finalRefusal(error: unknown, offered: unknown): Promise<unknown> {
  const told = await withTrueCharge(error, NETWORK, offered);
  if (offered === undefined || !(told instanceof PayRefusal) || told.charged !== false) return told;
  const named = namedTransactions(offered), signed = signedTransactionId(offered);
  for (const transaction of named) {
    const attempt = payKeys.attempt(transaction);
    try {
      if (transaction !== signed ? (await read([attempt]))[0] === null : await commit([{ key: attempt, from: null, to: null }, { key: refusedKey(transaction), from: ANY, to: told.code, ttl: KEEP_REFUSED }])) continue;
      if (parse<AttemptRecord>((await read([attempt]))[0])?.value.state === 'dead') continue;
    } catch { return outcomeUnknown(); }
    return outcomeUnknown('payment_processing', 'Another request is handling this payment. Send the identical request again. It can’t be paid twice.', { transaction });
  }
  // Naming the transaction tells the buyer that this very payment is over, not only this request.
  const transaction = signed ?? (told.code === 'transaction_failed' ? [...named][0] : undefined);
  return transaction === undefined ? told : new PayRefusal(told.status, told.code, told.message, false, { ...told.more, transaction });
}
const refusedBefore = (code: string) => (hasMessage(code) ? new PayRefusal(402, code, problemMessage(code)) : new PayRefusal(402, 'payment_refused', 'This payment was refused before it was sent, so nothing was paid. Sign a new one.'));
/** If any other route here has taken the transfer already, it has bought something else. Saves the lookup: `record` decides. */
async function assertUnclaimed({ endpoint }: Sale, transaction: string): Promise<void> {
  const [claim] = await orElse(read([payKeys.claim(`mainnet:${transaction}`)]), outcomeUnknown);
  if (!mainnetClaim(transaction, claim!, `paid-${endpoint}`)) throw usedElsewhere(transaction);
}
/** What the payment calls its transaction, and what the signed bytes say. Another request may have either. */
function namedTransactions(offered: unknown): Set<string> {
  const { transaction, signedTransaction } = isObject(offered) && isObject(offered.payload) ? offered.payload : {};
  return new Set([transaction, signedId(signedTransaction)].filter((id): id is string => typeof id === 'string' && isSignature(id)));
}
/** The ID of the signed transaction, if its one signer, who pays, has really signed these bytes. */
function signedTransactionId(offered: unknown): string | null {
  const wire = isObject(offered) && isObject(offered.payload) ? offered.payload.signedTransaction : null;
  const id = signedId(wire);
  if (id === null) return null;
  const bytes = base64ToBytes(wire as string), message = bytes.subarray(65);
  // One signature, and a message with a three-byte header, a one-byte count and then the payer's key.
  if (bytes[0] !== 1 || message.length < 36 || message[0] !== 1) return null;
  try {
    const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(message.subarray(4, 36)).toString('base64url') }, format: 'jwk' });
    return verify(null, message, key, bytes.subarray(1, 65)) ? id : null;
  } catch { return null; }
}
const hasMessage = (problem: string) => problem === 'transaction_refused' || problemMessage(problem) !== problemMessage('transaction_refused');

/** A Mainnet transaction is public. The authorization, which only the payer has, is what the data is given for, and only at its own URL. */
function assertSame(known: AttemptRecord, sale: Sale, { authorization }: OfferedPayment, digest: unknown): void {
  if (known.authorizationHash === null || !isAuthorizationFor(authorization!, known.authorizationHash)) throw new PayRefusal(402, 'authorization_not_in_transaction', 'This authorization is for another payment.');
  if (authorization!.fields.resource !== sale.resource) throw new PayRefusal(402, 'resource_mismatch', 'This payment is for another URL.');
  if (known.checkoutId !== `paid-${sale.endpoint}` || (digest !== undefined && digest !== known.digest)) throw new PayRefusal(409, 'payment_already_used', 'This payment has already been used for something else.');
}

/** Runs the exact transaction without sending it. So a wallet that can't pay costs no lookup. */
async function assertWouldPay(rpc: EdgenetRpc, wire: string): Promise<void> {
  const err = await orElse((async () => {
    const answer = await rpc.call<{ value?: { err?: unknown } } | null>('simulateTransaction', [wire, { encoding: 'base64', commitment: 'confirmed', sigVerify: true }]);
    if (answer?.value?.err === undefined) throw new Error('Unexpected answer');
    return answer.value.err;
  })(), () => chainDown(NETWORK));
  if (err === null) return;
  const text = JSON.stringify(err);
  if (text.includes('AlreadyProcessed')) throw outcomeUnknown('payment_processing', 'The payment is on its way already. Send the identical request again. It can’t be paid twice.');
  // 1 is what both the System program and the Token program answer when the balance is too small.
  const problem = text.includes('BlockhashNotFound') ? 'blockhash_not_found' : /AccountNotFound|InsufficientFunds|"Custom":1\}/.test(text) ? 'insufficient_funds' : 'transaction_refused';
  throw new PayRefusal(402, problem, problemMessage(problem));
}

const LOOKUP_PROBLEMS = ['mainnet_unavailable', 'edgenet_unavailable', 'lookup_busy'];
async function lookUp({ address }: Sale): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Unavailable('mainnet_unavailable')), LOOKUP_MS); });
    return JSON.stringify(await Promise.race([address === null ? snapshot({ edgenetOptional: true }) : audit(address), late]));
  } catch (error) {
    // The cause may name an RPC server.
    const known = error instanceof Unavailable && LOOKUP_PROBLEMS.includes(error.code);
    throw new PayRefusal(503, known ? error.code : 'service_unavailable', 'The data can’t be read right now, so the payment wasn’t sent. Nothing was paid. Try again with a new payment.', false, { retryAfterSeconds: known ? error.retryAfterSeconds : 15 });
  } finally { clearTimeout(timer); }
}

const attemptOf = ({ endpoint, resource }: Sale, order: CheckoutOrder, digest: string, { transaction, wire }: Pick<OfferedPayment, 'transaction' | 'wire'>, checked: CheckedPayment): SentAttempt & { blockhash: string } => ({
  v: 1, state: 'sent', transaction, checkoutId: `paid-${endpoint}`, account: ACCOUNT, orderId: null, digest, order, customer: null, credit: null, resource,
  payer: checked.payer, wire: wire!, authorizationHash: checked.authorizationHash, review: checked.review, ...(checked.verdict && { verdict: checked.verdict }), ...(checked.bound && { bound: checked.bound }),
  blockhash: checked.blockhash, lastValidHeight: 0, startedAt: new Date().toISOString(), tries: wire ? 1 : 0,
});

/** Writes the payment and its data down in one step, before anything is sent. Null if another request was first. */
async function begin({ blockhash, ...attempt }: ReturnType<typeof attemptOf>, result: string, rpc: EdgenetRpc): Promise<Stored<SentAttempt> | null> {
  // Asked after the lookup, which takes a while.
  const lastValid = await orElse(lastValidHeight(rpc, blockhash), () => chainDown(NETWORK));
  if (lastValid === null) throw new PayRefusal(409, 'payment_expired', 'The payment’s blockhash has expired, so it can’t be sent. Nothing was paid. Sign a new one.');
  const value: SentAttempt = { ...attempt, lastValidHeight: lastValid };
  const text = JSON.stringify(value);
  const { transaction } = value;
  // The record that every other route here checks, as for a checkout.
  const taken = mainnetClaim(transaction, (await orElse(read([payKeys.claim(`mainnet:${transaction}`)]), outcomeUnknown))[0]!, value.checkoutId);
  if (!taken) throw usedElsewhere(transaction);
  const done = await orElse(commit([
    { key: payKeys.attempt(transaction), from: null, to: text },
    { key: refusedKey(transaction), from: null, to: null },
    { key: resultKey(transaction), from: ANY, to: result, ttl: KEEP_RESULT },
    taken,
  ], [{ key: payKeys.unsettled, member: `transaction:${transaction}`, score: Date.now() + FIRST_LOOK_MS }]), outcomeUnknown);
  return done ? { value, text } : null;
}

/**
 * For a transfer that has landed already: its data is made now, unless it is there from before. It is written together with the
 * payment, so whoever loses the transfer to another request leaves nothing behind.
 */
async function landedResult(sale: Sale, transaction: string): Promise<Change> {
  const key = resultKey(transaction);
  const [before] = await orElse(read([key]), outcomeUnknown);
  if (before) return { key, from: before, to: before, ttl: KEEP_RESULT };
  try { return { key, from: null, to: await lookUp(sale), ttl: KEEP_RESULT }; } catch (error) {
    const { code, more } = error as PayRefusal;
    throw outcomeUnknown(code, 'The transfer is on Mainnet, but the data can’t be read right now. Send the identical request again. It can’t be paid twice.', { ...more, transaction });
  }
}

/** Only from what is stored, so that a repeated request gets exactly the same. */
async function answer({ endpoint }: Sale, attempt: AttemptRecord, repeated: boolean): Promise<ToolAnswer> {
  const { transaction } = attempt;
  if (attempt.state === 'sent') throw outcomeUnknown('payment_processing', 'The payment is sent, but not final yet. Send the identical request again. It can’t be paid twice.', { transaction });
  if (attempt.state === 'dead') {
    const problem = attempt.problem ?? 'payment_expired';
    throw new PayRefusal(402, problem, problemMessage(problem), problem === 'transaction_digest_mismatch' ? 'unknown' : false, { transaction });
  }
  const [receiptText, result] = await orElse(read([payKeys.receipt(attempt.receiptId!), resultKey(transaction)]), outcomeUnknown);
  const stored = parse<CheckoutReceipt>(receiptText);
  if (!stored) throw outcomeUnknown(undefined, undefined, { transaction });
  const { order, receipt } = stored.value;
  if (!result) throw new PayRefusal(410, 'result_expired', 'This was paid and delivered more than a year ago. The receipt is still good, but the data isn’t kept any more.', 'unknown', { transaction, receipt });
  return { ok: true, endpoint, result: JSON.parse(result) as unknown, transaction, network: order.network, order, receipt, repeated };
}

// ---------------------------------------------------------------------------------------------------------------------
// The routes

export function mainnetToolRoute(name: ToolName) {
  return async (request: Request): Promise<Response> => {
    if (request.method === 'GET' && new URL(request.url).searchParams.has('status')) {
      return payRoute(request, payReadRateLimiter, async () => {
        const assets = await assetsNow();
        return (assets.length > 0 ? { available: true, assets } : { available: false }) satisfies MainnetStatus;
      });
    }
    return payRoute(request, mainnetToolRateLimiter, async () => {
      const { offered, ...input } = await readPaidRequest(request);
      try {
        shareMainnet();
        if ('problem' in input) throw input.problem;
        onlyFields(input.fields, ['orderDigest']);
        const sale = saleFor(name, request);
        if (offered !== undefined) return paidResponse(request, await buy(sale, offered, input.fields.orderDigest, clientIp(request)));
        const terms = await termsFor(sale);
        await sweepLater();
        return termsResponse(request, terms);
      } catch (error) {
        throw await finalRefusal(error, offered);
      }
    }, { paid: true });
  };
}
