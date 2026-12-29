import { createPublicKey, verify } from 'node:crypto';
import {
  ASSET_USDC, base58Decode, base58Encode, base64ToBytes, canonicalJson, checkSignedBridgeTransaction, computeTransactionId, createFacilitator, NETWORK_EDGENET_PQ,
  NETWORK_MAINNET_BRIDGE, parseTransactionV2, PAY_TO_SPLITS, RpcError, SCHEME_EXACT, SCHEME_EXACT_SPLIT, transactionIndexKey, USDC_MINT, usdcAccount, verifyBridgeAuthorization, verifyFulfillmentClaim, X402_VERSION,
  type BridgeTransactionDigests, type CheckoutNetwork, type CheckoutOrder, type EdgenetRpc, type FacilitatorRequest, type PaymentPayload, type PaymentRequirements, type SignatureStatus, type QavviVerdict, type SignedBridgeAuthorization,
} from '@pq402xyz/sdk';
import { getFacilitator } from './facilitator';
import { isObject, type Fields } from './pay-input';
import { plainAmount } from './pay-money';
import type { SentAttempt } from './pay-records';
import { outcomeUnknown, PayRefusal } from './pay-refusal';

const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
/** Mainnet's limit for a transaction is 1,232 bytes. */
export const MAX_WIRE_BASE64 = 1_644;
/** A blockhash is good for 150 blocks. The rest is for RPC servers that lag. */
const BLOCKHASH_LIFE = 150 + 10;
const PREFLIGHT_FAILURE = -32002;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const isMainnet = (network: CheckoutNetwork) => network === NETWORK_MAINNET_BRIDGE;
export const chainDown = (network: CheckoutNetwork, charged: false | 'unknown' = false) =>
  new PayRefusal(503, isMainnet(network) ? 'mainnet_unavailable' : 'edgenet_unavailable', `${isMainnet(network) ? 'Mainnet' : 'The test network'} isn’t answering. ${charged ? 'Send the identical request again. It can’t be paid twice.' : 'Try again later.'}`, charged);

/** The RPC server for a network. Throws a refusal when Mainnet isn't set up here, or is another network. */
export async function rpcFor(network: CheckoutNetwork, charged: false | 'unknown' = false): Promise<EdgenetRpc> {
  const facilitator = getFacilitator();
  if (!isMainnet(network)) return facilitator.rpc;
  if (!facilitator.mainnetRpc) throw chainDown(network, charged);
  try { await facilitator.mainnetRpc.assertMainnet(); } catch { throw chainDown(network, charged); }
  return facilitator.mainnetRpc;
}

export interface Share { payTo: string; amount: bigint }
type Account = { lamports: number; owner: string; data?: { parsed?: { type?: string; info?: { mint?: string; owner?: string; state?: string } } } } | null;
const checkedRecipients = new Map<string, number>();
const RECIPIENTS_CACHE_MS = 10 * 60_000;

/** Whether every recipient can be paid its smallest share, so that a checkout nobody can pay is refused when it is made. */
export async function assertRecipients(network: CheckoutNetwork, asset: string, shares: Share[]): Promise<void> {
  const facilitator = getFacilitator();
  // PQ402 never holds the money, so its own address can't be a seller's.
  if (shares.some(({ payTo }) => payTo === base58Encode(facilitator.keys.mldsa44.address) || payTo === facilitator.payTo)) {
    throw new PayRefusal(400, 'invalid_payTo', 'This is PQ402’s own address. Use the seller’s wallet.');
  }
  const cacheKey = (share: Share) => `${network}:${asset}:${share.payTo}`;
  const now = Date.now();
  for (const [key, until] of checkedRecipients) if (until <= now) checkedRecipients.delete(key);
  const unchecked = shares.filter((share) => !checkedRecipients.has(cacheKey(share)));
  if (unchecked.length === 0) return;

  const usdc = asset === ASSET_USDC;
  const rpc = await rpcFor(network);
  let accounts: Account[], rentMinimum: bigint;
  try {
    const [found, rent] = await Promise.all([
      rpc.call<{ value: Account[] }>('getMultipleAccounts', [unchecked.map(({ payTo }) => (usdc ? usdcAccount(payTo) : payTo)), { encoding: 'jsonParsed', commitment: 'confirmed' }]),
      rpc.call<number>('getMinimumBalanceForRentExemption', [0]),
    ]);
    accounts = found.value;
    rentMinimum = BigInt(rent);
    if (accounts.length !== unchecked.length) throw new Error('Unexpected answer');
  } catch { throw chainDown(network); }
  for (const [i, share] of unchecked.entries()) {
    const account = accounts[i];
    if (usdc) {
      const { type, info } = account?.data?.parsed ?? {};
      if (account?.owner !== TOKEN_PROGRAM || type !== 'account' || info?.mint !== USDC_MINT || info.owner !== share.payTo || info.state !== 'initialized') {
        throw new PayRefusal(400, 'usdc_account_missing', `${share.payTo} has no USDC account that can receive money. Send it any amount of USDC first.`);
      }
    } else if (!account) {
      if (share.amount < rentMinimum) throw new PayRefusal(400, 'share_too_small', `${share.payTo} doesn’t exist on-chain yet, so its first payment must be at least ${plainAmount(String(rentMinimum), 'SOL')} SOL.`);
      continue;
    }
    checkedRecipients.set(cacheKey(share), now + RECIPIENTS_CACHE_MS);
    if (checkedRecipients.size > 5_000) checkedRecipients.delete(checkedRecipients.keys().next().value!);
  }
}
export const forgetRecipients = () => checkedRecipients.clear();

/** The terms for exactly this order. */
export function requirementsFor(order: CheckoutOrder, digest: string | undefined, extra: Fields = {}): PaymentRequirements {
  return {
    scheme: order.splits ? SCHEME_EXACT_SPLIT : SCHEME_EXACT, network: order.network, amount: order.total, asset: order.asset, payTo: order.splits ? PAY_TO_SPLITS : order.payTo,
    maxTimeoutSeconds: isMainnet(order.network) ? 300 : 60,
    extra: { ...extra, ...(order.splits && { splits: order.splits }), ...(digest !== undefined && { orderDigest: digest }) },
  };
}
/** What the payer wrote around the signed parts isn't signed, so the server's own terms take its place. */
export function envelope(order: CheckoutOrder, digest: string | undefined, resource: string, payload: PaymentPayload['payload']): FacilitatorRequest {
  const paymentRequirements = requirementsFor(order, digest);
  return { x402Version: X402_VERSION, paymentRequirements, paymentPayload: { x402Version: X402_VERSION, resource: { url: resource }, accepted: paymentRequirements, payload } };
}

export interface OfferedPayment { payload: PaymentPayload['payload']; transaction: string; authorization: SignedBridgeAuthorization | null; /** Null when the payer sent the transaction to Mainnet itself. */ wire: string | null; /** Edgenet, with instant access: untrusted until `checkSigned`. */ claim?: unknown }

/** Reads the shape of an untrusted payment and names its transaction. Nothing about it is checked yet. */
export function readPayment(value: unknown, network: CheckoutNetwork): OfferedPayment {
  const refuse = (message: string, code = 'invalid_payment') => new PayRefusal(400, code, message);
  if (!isObject(value) || !isObject(value.payload)) throw refuse('paymentPayload is missing or malformed.');
  const { mode, transaction, authorization, signedTransaction } = value.payload;
  const payload = value.payload as unknown as PaymentPayload['payload'];
  if (mode !== network) throw refuse(`This checkout is paid on ${network}.`, 'network_mismatch');
  if (!isMainnet(network)) {
    if (typeof transaction !== 'string' || transaction.length > 12_000) throw refuse('The payment has no transaction.');
    try { return { payload, transaction: computeTransactionId(base64ToBytes(transaction)), authorization: null, wire: transaction }; } catch { throw refuse('The transaction can’t be read.'); }
  }
  if (!isObject(authorization) || !isObject(authorization.fields) || typeof authorization.hash !== 'string') throw refuse('The payment has no signed authorization.');
  if (signedTransaction !== undefined && (typeof signedTransaction !== 'string' || signedTransaction.length > MAX_WIRE_BASE64)) throw refuse('signedTransaction can’t be read.');
  const id = typeof transaction === 'string' ? transaction : '';
  if (!isSignature(id)) throw refuse('The payment has no Mainnet transaction.');
  return { payload, transaction: id, authorization: authorization as unknown as SignedBridgeAuthorization, wire: signedTransaction ?? null };
}
/** 64 bytes, in the only spelling that base58 allows, so that one payment can't have two names. */
export function isSignature(value: string): boolean {
  try { return value.length <= 88 && base58Decode(value).length === 64 && base58Encode(base58Decode(value)) === value; } catch { return false; }
}

export interface CheckedPayment { payer: string; /** What moved, which can be more than the price if the payer sent it by themselves. */ amount: string; blockhash: string; authorizationHash: string | null; review: string | null; /** What the review said, in a few public fields. Checked against the payment, and not in payments of SDK 0.8.0 or older. */ verdict?: QavviVerdict; /** Only if the authorization names the exact transaction, which was then compared. */ bound?: BridgeTransactionDigests }
const mismatch = (reason: string, charged: false | 'unknown' = false) => new PayRefusal(402, reason, `The payment was refused: ${reason}.`, charged);

/**
 * Everything that the signed bytes themselves say, before anything is written down or sent. With `at` 0, a Mainnet authorization may have
 * expired: the transfer may have landed in time. Whoever sends it has to call `checkAuthorization` first, without `at`.
 */
export async function checkSigned(order: CheckoutOrder, digest: string, isBase: boolean, resource: string, { payload, transaction, authorization, wire, claim }: OfferedPayment, at?: number): Promise<CheckedPayment> {
  if (!isMainnet(order.network)) {
    const verified = await getFacilitator().verify(envelope(order, digest, resource, payload));
    if (!verified.isValid) throw mismatch(verified.invalidReason ?? 'invalid_payload');
    const parsed = parseTransactionV2(base64ToBytes(wire!));
    const { instructions } = parsed;
    // More than the price isn't accepted either: the receipt says exactly what was ordered.
    const moved = instructions.reduce((sum, { data }) => sum + new DataView(data.buffer, data.byteOffset).getBigUint64(4, true), 0n);
    if (moved !== BigInt(order.total)) throw mismatch('amount_mismatch');
    // The transaction doesn't name the order. So the wallet that pays also has to sign which order it pays, and with it whose key gets the value.
    if (order.fulfillmentKey !== undefined && !verifyFulfillmentClaim(claim, { orderDigest: digest, transaction }, parsed.signatures[1]!.publicKey!)) {
      throw new PayRefusal(403, 'invalid_fulfillment_claim', 'This checkout includes instant access, so the paying wallet has to sign which order the payment is for. Nothing was paid.');
    }
    return { payer: verified.payer!, amount: order.total, blockhash: base58Encode(parsed.lifetimeSpecifier), authorizationHash: null, review: null };
  }
  const auth = checkAuthorization(authorization!, order, digest, isBase, resource, at);
  const checked = checkSignedBridgeTransaction(base64ToBytes(wire!), {
    payTo: order.payTo, asset: order.asset, authorizationHash: auth.hash, amount: BigInt(order.total), ...(order.splits && { splits: order.splits }), transactionDigest: auth.fields.transactionDigest,
    qavviCapsuleReview: auth.fields.qavviCapsuleReview, qavviVerdict: auth.fields.qavviVerdict,
  });
  if ('reason' in checked) throw mismatch(checked.reason);
  if (checked.transaction !== transaction) throw mismatch('transaction_mismatch');
  if (recipientsOf(order).includes(checked.payer)) throw mismatch('payer_is_recipient');
  return { payer: checked.payer, amount: order.total, blockhash: checked.recentBlockhash, authorizationHash: auth.hash, review: auth.fields.qavviCapsuleReview ?? null, ...(auth.fields.qavviVerdict && { verdict: auth.fields.qavviVerdict }), ...(checked.digests && { bound: checked.digests }) };
}
export const recipientsOf = (order: CheckoutOrder) => (order.splits ?? [order]).map(({ payTo }) => payTo);

/** The payer's ML-DSA-65 signature, over exactly this order. Older clients don't name the order, which is fine if it is the one without extras. */
export function checkAuthorization(auth: SignedBridgeAuthorization, order: CheckoutOrder, digest: string, isBase: boolean, resource: string, at?: number): SignedBridgeAuthorization {
  const checked = verifyBridgeAuthorization(auth, at === undefined ? {} : { at });
  if (!checked.valid) throw mismatch(checked.reason ?? 'invalid_authorization');
  const { fields } = auth;
  if (fields.resource !== resource) throw mismatch('resource_mismatch');
  if (fields.order === undefined ? !isBase : fields.order !== digest) throw mismatch('order_mismatch');
  if (fields.payTo !== order.payTo) throw mismatch('pay_to_mismatch');
  if (fields.asset !== order.asset) throw mismatch('asset_mismatch');
  if (fields.amount !== order.total) throw mismatch('amount_mismatch');
  if (canonicalJson(fields.splits ?? null) !== canonicalJson(order.splits)) throw mismatch('split_mismatch');
  return auth;
}

/** Whether this is the signed authorization with that hash, whenever it expires. */
export const isAuthorizationFor = (auth: SignedBridgeAuthorization, hash: string) => auth.hash === hash && verifyBridgeAuthorization(auth, { at: 0 }).valid;

/** Waits for a transaction that the payer sent to Mainnet itself, and checks what it really moved. */
export async function checkLanded(order: CheckoutOrder, digest: string, isBase: boolean, resource: string, { payload, authorization }: OfferedPayment): Promise<CheckedPayment> {
  const auth = checkAuthorization(authorization!, order, digest, isBase, resource, 0);
  await rpcFor(order.network, 'unknown');
  const { mode, transaction } = payload as unknown as Fields;
  const verified = await getFacilitator().verify(envelope(order, auth.fields.order, resource, { mode, transaction, authorization: auth } as unknown as PaymentPayload['payload']));
  if (!verified.isValid) {
    const reason = verified.invalidReason ?? 'invalid_payload';
    if (reason === 'mainnet_unavailable') throw chainDown(order.network, 'unknown');
    if (reason === 'transaction_not_finalized') throw outcomeUnknown(reason, 'The transfer isn’t final on Mainnet yet. Send the identical request again.');
    throw mismatch(reason, reason === 'transaction_failed' ? false : 'unknown');
  }
  const { amount, transactionDigest, messageSha256, messageBlake3 } = verified.extra as Record<string, string>;
  return {
    payer: verified.payer!, amount: String(amount), blockhash: '', authorizationHash: auth.hash, review: auth.fields.qavviCapsuleReview ?? null, ...(auth.fields.qavviVerdict && { verdict: auth.fields.qavviVerdict }),
    ...(transactionDigest !== undefined && { bound: { transactionDigest, messageSha256: messageSha256!, messageBlake3: messageBlake3! } }),
  };
}

/** Whether the finalized bytes are still the exact transaction that was authorized. Null if the server doesn't have them yet. */
export async function isAuthorizedOnChain({ order, transaction, authorizationHash, payer, bound }: Pick<SentAttempt, 'order' | 'transaction' | 'authorizationHash' | 'payer' | 'bound'>): Promise<boolean | null> {
  if (!bound) return true;
  const wire = await getFacilitator().mainnetRpc!.getFinalizedBytes(transaction);
  if (!wire) return null;
  const checked = checkSignedBridgeTransaction(wire, {
    payTo: order.payTo, asset: order.asset, authorizationHash: authorizationHash!, amount: BigInt(order.total), payer, transactionDigest: bound.transactionDigest, ...(order.splits && { splits: order.splits }),
  });
  return !('reason' in checked) && checked.transaction === transaction;
}

/** The last block that could include a transaction with this blockhash, or null if there is none any more. */
export async function lastValidHeight(rpc: EdgenetRpc, blockhash: string): Promise<number | null> {
  const { value } = await rpc.call<{ value: unknown }>('isBlockhashValid', [blockhash, { commitment: 'confirmed' }]);
  if (typeof value !== 'boolean') throw new Error('Unexpected answer');
  if (!value) return null;
  // Asked for afterwards, so it can't be below the block that the answer above was about.
  const height = await rpc.call<unknown>('getBlockHeight', [{ commitment: 'confirmed' }]);
  if (!Number.isSafeInteger(height)) throw new Error('Unexpected answer');
  return (height as number) + BLOCKHASH_LIFE;
}

/** `seen` may still be undone, and `gone` never lands: it isn't on-chain, and its blockhash has expired. */
export type Look = 'landed' | 'failed' | 'seen' | 'absent' | 'gone';

/** Throws when the chain can't be asked, so that every answer is one. With `Infinity`, a payment that isn't there is only ever `absent`. */
export async function look(rpc: EdgenetRpc, network: CheckoutNetwork, transaction: string, validUntil: number): Promise<Look> {
  const final = (status: SignatureStatus) => status.confirmationStatus === 'finalized' || (!isMainnet(network) && status.confirmationStatus === 'confirmed');
  const judge = (status: SignatureStatus): Look => (!final(status) ? 'seen' : status.err ? 'failed' : 'landed');
  const before = await statusOf(rpc, network, transaction);
  if (before.status) return judge(before.status);
  if (validUntil === Infinity) return 'absent';
  const { absoluteSlot, blockHeight } = await rpc.call<{ absoluteSlot: number; blockHeight: number }>('getEpochInfo', [{ commitment: 'finalized' }]);
  if (!Number.isSafeInteger(absoluteSlot) || !Number.isSafeInteger(blockHeight)) throw new Error('Unexpected answer');
  if (blockHeight <= validUntil) return 'absent';
  // Nothing can add it any more. So whoever has seen this finalized block and doesn't know it now never will.
  const after = await statusOf(rpc, network, transaction);
  if (after.status) return judge(after.status);
  return after.slot >= absoluteSlot ? 'gone' : 'absent';
}

const CLOCK = 'SysvarC1ock11111111111111111111111111111111';
const CLOCK_CACHE_MS = 5_000;
/** How old the newest finalized block may be. Usually it is a few seconds old. */
const MAX_BEHIND_MS = 45_000;
/** Two servers behind one address are rarely in the same place. About ten seconds. */
const SLOT_TOLERANCE = 25;
const clocks = new WeakMap<EdgenetRpc, { until: number; clock: Promise<{ slot: number; time: number }> }>();

/**
 * The slot that a server has to have reached before it can say that Mainnet doesn't have a transaction, or null if nobody can say.
 * Any server may answer this one, because a slot has the same time on all of them. All visitors share the answer for a few seconds.
 */
export async function currentSlot(rpc: EdgenetRpc): Promise<number | null> {
  let known = clocks.get(rpc);
  if (!known || known.until <= Date.now()) clocks.set(rpc, known = { until: Date.now() + CLOCK_CACHE_MS, clock: readClock(rpc) });
  try {
    const { slot, time } = await known.clock;
    return Date.now() - time <= MAX_BEHIND_MS ? slot - SLOT_TOLERANCE : null;
  } catch { return null; }
}
/** The chain's own clock, which has the slot and its time in one answer. */
async function readClock(rpc: EdgenetRpc): Promise<{ slot: number; time: number }> {
  const answer = await rpc.call<{ value: { data: [string, string] } | null }>('getAccountInfo', [CLOCK, { encoding: 'base64', commitment: 'finalized' }]);
  const bytes = base64ToBytes(answer.value!.data[0]);
  if (bytes.length !== 40) throw new Error('Unexpected answer');
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  return { slot: Number(view.getBigUint64(0, true)), time: Number(view.getBigInt64(32, true)) * 1000 };
}

/** An Edgenet transaction is listed under one of two forms of its ID. `slot` is how far the server that answered was. */
export async function statusOf(rpc: EdgenetRpc, network: CheckoutNetwork, transaction: string): Promise<{ status: SignatureStatus | null; slot: number }> {
  const ids = isMainnet(network) ? [transaction] : [transaction, transactionIndexKey(transaction)];
  const answers = await Promise.all(ids.map((id) => rpc.call<{ context: { slot: number }; value: Array<SignatureStatus | null> }>('getSignatureStatuses', [[id], { searchTransactionHistory: true }])));
  if (answers.some((answer) => !Array.isArray(answer?.value) || answer.value.length !== 1 || !Number.isSafeInteger(answer.context?.slot))) throw new Error('Unexpected answer');
  return { status: answers.map(({ value }) => value[0]!).find(Boolean) ?? null, slot: Math.min(...answers.map(({ context }) => context.slot)) };
}

export type Sent = { outcome: 'sent' } | { outcome: 'refused'; problem: string } | { outcome: 'unknown' };

/** Sends a transaction that is already written down. `refused` means that this call certainly put nothing on the chain. */
export async function send(network: CheckoutNetwork, order: CheckoutOrder, digest: string, resource: string, wire: string, payer: string, rpc: EdgenetRpc): Promise<Sent> {
  if (isMainnet(network)) {
    for (let i = 0; ; i += 1) {
      try { await rpc.sendTransaction(base64ToBytes(wire)); return { outcome: 'sent' }; } catch (error) {
        const answer = readSendError(error);
        // The server that answered may not have seen the newest blockhash yet.
        if (answer.outcome === 'refused' && answer.problem === 'blockhash_not_found' && i < 2) { await sleep(1_000); continue; }
        return answer;
      }
    }
  }
  // Through the same code as every payment here. The caller holds the reservation, so nothing is claimed again.
  let released = false;
  const { keys, autoAirdrop, payTo } = getFacilitator();
  const facilitator = createFacilitator({ keys, rpc, autoAirdrop, network: NETWORK_EDGENET_PQ, payTo, store: { claim: async () => true, release: async () => { released = true; } } });
  const feePayer = base58Encode(keys.mldsa44.address);
  const result = await facilitator.settle(envelope(order, digest, resource, { mode: NETWORK_EDGENET_PQ, transaction: wire, payer, feePayer }));
  if (result.success) return { outcome: 'sent' };
  return released ? { outcome: 'refused', problem: sendProblem(result.errorMessage ?? '') } : { outcome: 'unknown' };
}
function readSendError(error: unknown): Sent {
  if (!(error instanceof RpcError) || error.code !== PREFLIGHT_FAILURE) return { outcome: 'unknown' };
  return /already been processed|AlreadyProcessed/i.test(error.message) ? { outcome: 'sent' } : { outcome: 'refused', problem: sendProblem(error.message) };
}
/** The chain's message itself isn't passed on: it could name the RPC server. */
function sendProblem(message: string): string {
  // The second is the SDK's own text for "insufficient funds for rent".
  if (/insufficient|network's minimum|no record of a prior credit|custom program error: 0x1\b/i.test(message)) return 'insufficient_funds';
  return /blockhash not found|BlockhashNotFound/i.test(message) ? 'blockhash_not_found' : 'transaction_refused';
}

/** The most that the network lists at once, and how many of those are looked at in one go, from each end. */
const MAX_LISTED = 1_000;
const FROM_EACH_END = 20;
/**
 * The bytes behind a signature, which are the same at every commitment level. Whether the transaction is final, or failed, isn't kept.
 * Codes share them, because one transaction can name the references of many.
 */
const keptBytes = new Map<string, Uint8Array>();
const KEPT_MAX = 10_000;
/** Only what the first signer really signed is kept, so a damaged answer can't hide a payment. */
function keep(signature: string, bytes: Uint8Array): void {
  try {
    const message = bytes.subarray(1 + 64 * bytes[0]!);
    // Three bytes of header and the number of accounts, after a version if there is one.
    const start = message[0]! & 0x80 ? 5 : 4;
    const key = createPublicKey({ format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(message.subarray(start, start + 32)).toString('base64url') } });
    if (bytes.length > 1_232 || base58Encode(bytes.subarray(1, 65)) !== signature || !verify(null, message, key, base58Decode(signature))) return;
  } catch { return; }
  keptBytes.set(signature, bytes);
  if (keptBytes.size > KEPT_MAX) keptBytes.delete(keptBytes.keys().next().value!);
}
type Landed = { transaction: [string, string]; meta: { err: unknown } | null } | null;
/** Requests that come at the same time share one answer, but only if they have seen the same level. */
const asked = new Map<string, Promise<Landed>>();
function transactionOf(rpc: EdgenetRpc, signature: string, level = ''): Promise<Landed> {
  const key = `${signature}:${level}`;
  let answer = asked.get(key);
  if (!answer) {
    answer = rpc.call<Landed>('getTransaction', [signature, { encoding: 'base64', commitment: 'confirmed', maxSupportedTransactionVersion: 0 }]).finally(() => asked.delete(key));
    asked.set(key, answer);
  }
  return answer;
}

/**
 * Finds the finalized payment that has this address in it, and checks what it says. For QR codes, where the wallet sends the transaction.
 * Once a payment is on its way, anyone can read the address there and put it into transactions of their own. So the oldest
 * and the newest are looked at, each one is checked before it counts for anything, and with too many the payment counts as under way.
 */
export async function findByReference(rpc: EdgenetRpc, reference: string, order: CheckoutOrder, authorizationHash: string, handedTo: { account: string; since: number }, known: string[] = []): Promise<{ transaction: string; payer: string } | 'seen' | 'failed' | 'none'> {
  const found = await rpc.call<Array<{ signature: string; err: unknown; confirmationStatus?: string; blockTime?: number | null }>>('getSignaturesForAddress', [reference, { limit: MAX_LISTED, commitment: 'confirmed' }]);
  if (!Array.isArray(found)) throw new Error('Unexpected answer');
  const open = found.filter(({ signature }) => !known.includes(signature)).reverse();
  // Only the transaction with this authorization and exactly these transfers is the payment.
  const payerOf = (bytes: Uint8Array, signature: string): string | null => {
    const checked = checkSignedBridgeTransaction(bytes, {
      payTo: order.payTo, asset: order.asset, authorizationHash, amount: BigInt(order.total), ...(order.splits && { splits: order.splits }),
    });
    return 'reason' in checked || checked.transaction !== signature ? null : checked.payer;
  };
  let seen = found.length >= MAX_LISTED || open.length > 2 * FROM_EACH_END, failed = false;
  for (const { signature, err, confirmationStatus, blockTime } of open.filter((_, i) => i < FROM_EACH_END || i >= open.length - FROM_EACH_END)) {
    const final = confirmationStatus === 'finalized';
    const kept = keptBytes.get(signature);
    let payer = kept && payerOf(kept, signature);
    if (payer === null) continue;
    // The list has just said how it stands. Only before it counts as paid is a known one asked for again.
    if (payer === undefined || (final && !err)) {
      const landed = await transactionOf(rpc, signature, confirmationStatus);
      if (!landed?.meta) { seen = true; continue; }
      if (!Array.isArray(landed.transaction)) continue;
      const bytes = base64ToBytes(landed.transaction[0]);
      if (!kept) keep(signature, bytes);
      payer = payerOf(bytes, signature);
      if (payer === null) continue;
      // One of the two answers is from before the other, so neither counts yet.
      if (!err && landed.meta.err !== null) { seen = true; continue; }
    }
    if (err) {
      // A failure counts only from the wallet that got the transaction, and only since the last was handed out.
      if (payer !== handedTo.account || (blockTime ?? 0) * 1000 < handedTo.since) continue;
      if (final) failed = true; else seen = true;
      continue;
    }
    if (final) return { transaction: signature, payer };
    seen = true;
  }
  return seen ? 'seen' : failed ? 'failed' : 'none';
}
