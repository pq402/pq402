import type { MlDsaKeypair, PaymentPayload, PaymentRequired, PaymentRequirements, PreparedPayment, SignedBridgeAuthorization } from '@pq402xyz/sdk';
import { MAINNET_TOOLS, type ConnectedWallet, type MainnetAsset, type MainnetStage, type Signed, type ToolName } from './agent-chat-rules';
import type { Bought } from './agent-policy-client';
import { fetchInTime } from './in-time';
import { loadSdk } from './live-payment';
import { checkPriorityFee, MAX_PRIORITY_FEE_LAMPORTS, readInstructions } from './mainnet-fee';
import { formatDecimal, MAINNET } from './pay-client';
import { authorizationSigned, receiptSigned } from './quantum-proof';
import { WalletError } from './wallet-standard';

/**
 * Pays for one call with real SOL or USDC from the visitor's own wallet. Mainnet transfers settle with Ed25519 today; ML-DSA-65
 * signs the payment authorization and archival receipt. PQ402 sends the transaction that the wallet signed (`submit: "server"`),
 * so the same payment can be sent again and never lands twice.
 */
type Sdk = Awaited<ReturnType<typeof loadSdk>>;

/** The signed payment, exactly as it was sent. Whoever sends it again gets the same receipt. It holds no secret key. */
export type MainnetProof = {
  v: 1; at: number;
  tool: ToolName; address?: string; asset: MainnetAsset; amount: number;
  url: string; payload: PaymentPayload; terms: PaymentRequirements; payer: string; transaction: string;
  /** PQ402's receipt key, in base64, as it was before the payment. */
  receiptKey: string;
  /** How long this browser took to sign the authorization. */
  signMs: number;
  /** How often it was sent. */
  sends: number;
};
/**
 * refused: the visitor, a limit or a check said no, and nothing was sent. failed: it couldn't be done, and nothing was paid.
 * unknown: it was sent, and nothing proves what happened. `proof` claims it. A refusal has a `proof` when an earlier payment
 * for the same thing is still open.
 */
export type MainnetOutcome =
  | { kind: 'settled'; bought: Bought; signed: Signed[] }
  | { kind: 'refused' | 'failed' | 'unknown'; reason: string; signed: Signed[]; proof?: MainnetProof };
export type MainnetOrder = {
  tool: ToolName;
  /** For a tool that takes one: the address to look up. */
  address?: string;
  asset: MainnetAsset;
  /** The most the visitor allows, in the asset's smallest unit. */
  limit: number;
  wallet: ConnectedWallet;
  /** The ML-DSA-65 key made in the tab. */
  authorizationKey: MlDsaKeypair;
  /** Stops the payment until it is sent. After that it only stops the waiting, and the outcome is `unknown`. */
  signal?: AbortSignal;
  onStage?: (stage: MainnetStage) => void;
  onSigned?: (signed: Signed) => void;
  /** The transaction's ID, as soon as the wallet has signed it. It isn't sent yet, and may still not be. */
  onTransaction?: (transaction: string) => void;
};

const DECIMALS: Record<MainnetAsset, number> = { SOL: 9, USDC: 6 };
/** The priority fee, in millionths of a lamport for each compute unit: 1,000 lamports in all. */
const FEE_PRICE = 10_000n;
const STATUS_MS = 10_000;
const BODY_MS = 30_000;
/** Longer than a request to PQ402 is waited for, so a request that is still running keeps other tabs out. */
const REQUEST_MS = 160_000;
/** Longer than another tab needs to see what this one has saved. */
const SHARE_MS = 300;
/** As long as PQ402 keeps the result of a payment. */
const KEEP_MS = 365 * 86_400_000;

const DECLINED = 'You declined it in your wallet, so nothing was paid.';
const STOPPED = 'Stopped before the payment was sent, so nothing was paid.';
const OFFLINE = 'PQ402 couldn’t be reached, so nothing was paid. Check your connection and try again.';
const TERMS = 'PQ402’s terms don’t match this request, so nothing was signed or paid.';
const ALTERED = 'Your wallet returned a different payment from the one it was shown, so it wasn’t sent and nothing was paid.';
const EARLIER = 'An earlier payment for the same thing isn’t confirmed yet, so nothing new was paid. Check that one first.';
const BUSY = 'Another tab is paying for the same thing, so nothing was paid here. Wait for it, or try again.';
const NO_STORAGE = 'This browser can’t save a record of the payment, so nothing was paid. Allow this site to store data, or free some space, and try again.';
const ADDED = 'Your wallet added something to the payment that PQ402 doesn’t allow, so it wasn’t sent and nothing was paid. Try another wallet.';
const FEE_INVALID = 'Your wallet returned network fee settings that PQ402 can’t accept, so the payment wasn’t sent and nothing was paid. Use the wallet’s default fee and try again.';
const FEE_HIGH = `Your wallet set a priority fee above ${formatDecimal(MAX_PRIORITY_FEE_LAMPORTS, 9)} SOL, so the payment wasn’t sent and nothing was paid. Lower the fee in your wallet and try again.`;
const UNKNOWN = 'The payment was sent, but its result isn’t known. It may have gone through. Check it before you pay again.';
const LEFT = 'You stopped waiting after the payment was sent. It may still go through. Check it before you pay again.';
const BAD_RECEIPT = 'The receipt that came back doesn’t match this payment. The payment may have gone through, so check it before you pay again.';
const NO_RESULT = 'The payment went through, but its result didn’t arrive. Check it again to get what you paid for. You won’t pay twice.';

/** Ends a payment that hasn't been sent. */
class Stop extends Error { constructor(readonly kind: 'refused' | 'failed', message: string) { super(message); } }
class Aborted extends Error {}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const amountText = (amount: number | string, asset: MainnetAsset) => `${formatDecimal(String(amount), DECIMALS[asset])} ${asset}`;
/** What the page does with a report must never decide what happens to the money. */
const report = <T>(callback: ((value: T) => void) | undefined, value: T) => { try { callback?.(value); } catch { /* It isn't shown. */ } };

/** Stops waiting when the visitor stops. The work itself may go on, so nothing that follows it may be left to it. */
function orAborted<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new Aborted());
    if (signal.aborted) stop(); else signal.addEventListener('abort', stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

const ASSETS: readonly MainnetAsset[] = ['SOL', 'USDC'];
/** What can be paid with now, SOL first. Nothing whenever it can't tell, so real payments are never offered on a guess. */
export async function mainnetStatus(): Promise<{ available: boolean; assets: MainnetAsset[] }> {
  const none = { available: false, assets: [] };
  try {
    const response = await fetch(`${MAINNET_TOOLS.read_solana.path}?status`, { cache: 'no-store', signal: AbortSignal.timeout(STATUS_MS) });
    if (!response.ok) return none;
    const body: unknown = await response.json();
    if (!isObject(body) || body.available !== true || !Array.isArray(body.assets)) return none;
    const given: unknown[] = body.assets;
    const assets = ASSETS.filter((asset) => given.includes(asset));
    return assets.length ? { available: true, assets } : none;
  } catch { return none; }
}
export const mainnetAvailable = async (): Promise<boolean> => (await mainnetStatus()).available;

/** The address is part of the URL, so the authorization and the receipt name it too. */
function urlOf(tool: ToolName, address?: string): string {
  const url = new URL(MAINNET_TOOLS[tool].path, window.location.origin);
  if (address !== undefined) url.searchParams.set('address', address);
  return url.href;
}

/* ---- Payments that were sent and have no receipt yet. Every tab of this browser sees them, and they outlive the tab. ---- */
const PREFIX = 'pq402:agent-mainnet:';
/** Reading the property itself throws where a browser blocks storage. */
function store(): Storage | null { try { return window.localStorage; } catch { return null; } }
/** False unless the proof can be read back. */
function keep(proof: MainnetProof): boolean {
  const key = PREFIX + proof.transaction, text = JSON.stringify(proof);
  try { store()!.setItem(key, text); return store()!.getItem(key) === text; } catch { return false; }
}
/** For each payment of this tab whose first request still runs: ends its turn. */
const running = new Map<string, () => void>();
/** For a payment that is over. Its first request may still hang, and can't pay any more, so the next purchase needn't wait for it. */
function forget({ transaction }: MainnetProof): void {
  try { store()?.removeItem(PREFIX + transaction); } catch { /* Nothing was kept. */ }
  running.get(transaction)?.();
}
/** Asked before the wallet is, so that nobody approves a payment that can't be sent. */
function canKeep(): boolean {
  const key = `${PREFIX}test`;
  try { store()!.setItem(key, '1'); const kept = store()!.getItem(key) === '1'; store()!.removeItem(key); return kept; } catch { return false; }
}

function isProof(value: unknown): value is MainnetProof {
  if (!isObject(value) || value.v !== 1 || typeof value.tool !== 'string' || !Object.hasOwn(MAINNET_TOOLS, value.tool)) return false;
  const { address, payload, terms } = value;
  return ['url', 'payer', 'transaction', 'receiptKey'].every((name) => typeof value[name] === 'string') && (address === undefined || typeof address === 'string')
    && ['at', 'amount', 'signMs', 'sends'].every((name) => typeof value[name] === 'number') && (value.asset === 'SOL' || value.asset === 'USDC')
    && isObject(terms) && isObject(payload) && isObject(payload.payload) && isObject(payload.payload.authorization)
    // A signed payment only ever goes back to where it was made for.
    && value.url === urlOf(value.tool as ToolName, address);
}
/** The payments that still have to be claimed, oldest first, such as after a reload. */
export function pendingPayments(): MainnetProof[] {
  const kept = store();
  const found: MainnetProof[] = [];
  try {
    const keys = Array.from({ length: kept?.length ?? 0 }, (_, i) => kept!.key(i)).filter((key) => key?.startsWith(PREFIX));
    for (const key of keys) {
      try {
        const value: unknown = JSON.parse(kept!.getItem(key!) ?? 'null');
        if (!isProof(value) || key !== PREFIX + value.transaction) continue;
        // PQ402 doesn't have the result any more, so there is nothing left to claim.
        if (Date.now() - value.at > KEEP_MS) forget(value); else found.push(value);
      } catch { /* Not one of ours. */ }
    }
  } catch { /* The browser blocks storage. */ }
  return found.sort((a, b) => a.at - b.at);
}
const pendingFor = (url: string) => pendingPayments().filter((item) => item.url === url);

const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

/**
 * Lets one tab at a time send a payment for a URL. Null if another one has the turn. `alone` is false where the browser has
 * no locks, and then the saved proofs have to decide.
 */
function takeTurn(url: string): Promise<{ alone: boolean; end: () => Promise<void> } | null> {
  const open = { alone: false, end: async () => undefined };
  const locks = typeof navigator === 'undefined' ? undefined : (navigator as { locks?: LockManager }).locks;
  if (!locks) return Promise.resolve(open);
  return new Promise((resolve) => {
    const whole: Promise<unknown> = locks.request(PREFIX + url, { ifAvailable: true }, (lock) => {
      if (!lock) { resolve(null); return undefined; }
      return new Promise<void>((done) => { resolve({ alone: true, end: async () => { done(); await whole.catch(() => undefined); } }); });
    });
    whole.catch(() => resolve(open));
  });
}

/* ---- What a wallet may add ---- */
/** Fee settings, notes, and Lighthouse, which wallets use to check balances and stop the payment if one is wrong. None sends money to anyone. */
const ADDABLE = new Set(['ComputeBudget111111111111111111111111111111', 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr', 'L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95']);

/** Every instruction outside that list, as text. */
const otherInstructions = (sdk: Sdk, wire: Uint8Array): string[] =>
  readInstructions(wire, sdk.base58Encode).filter(({ program }) => program === undefined || !ADDABLE.has(program)).map((item) => JSON.stringify({ ...item, data: sdk.bytesToHex(item.data) }));

/** Checks everything that can be checked before a key is used. */
function readOffer(required: PaymentRequired | null, url: string, asset: MainnetAsset, price: number, limit: number): { required: PaymentRequired; offer: PaymentRequirements } {
  // Another URL is another purchase, and the receipt would be for that one.
  if (!required || !Array.isArray(required.accepts) || required.resource?.url !== url) throw new Stop('refused', TERMS);
  const offers = required.accepts.filter((item) => item?.network === MAINNET && item.asset === asset);
  const [offer] = offers;
  if (!offer) throw new Stop('refused', `PQ402 doesn’t offer this in ${asset} on Solana Mainnet now, so nothing was signed or paid.`);
  if (offer.amount !== String(price)) throw new Stop('refused', `The price isn’t the ${amountText(price, asset)} shown here, so nothing was signed or paid. Reload the page and try again.`);
  if (BigInt(offer.amount) > BigInt(limit)) throw new Stop('refused', overLimit(price, limit, asset));
  // One recipient, and PQ402 sends the transfer. The SDK compares the order with these terms, and its digest is signed.
  if (offers.length !== 1 || offer.scheme !== 'exact' || offer.extra?.submit !== 'server' || offer.extra.splits !== undefined) throw new Stop('refused', TERMS);
  return { required, offer };
}
const overLimit = (price: number, limit: number, asset: MainnetAsset) =>
  `This costs ${amountText(price, asset)} and your limit is ${Number.isSafeInteger(limit) && limit >= 0 ? amountText(limit, asset) : 'not set'}, so nothing was signed or paid.`;

/** PQ402's own words for a refusal, or the HTTP status. */
async function refusalText(response: Response): Promise<{ text: string | null; charged: unknown; transaction?: unknown }> {
  const body: unknown = await response.json().catch(() => null);
  if (!isObject(body)) return { text: null, charged: undefined };
  return { text: typeof body.message === 'string' && body.message ? body.message : null, charged: body.charged, transaction: body.transaction };
}

/** 4001 is the code wallets use when the person says no. Some only say it in words. */
function walletStop(error: unknown, name: string): Stop {
  const { code, message } = (isObject(error) || error instanceof Error ? error : {}) as { code?: unknown; message?: unknown };
  const declined = code === 4001 || code === 'rejected' || (!(error instanceof WalletError) && typeof message === 'string' && /reject|declin|denied|cancel/i.test(message));
  return declined ? new Stop('refused', DECLINED) : new Stop('failed', `${name} didn’t sign the payment, so nothing was paid. Unlock the wallet and try again.`);
}

/** Nothing has been sent while this runs, so whatever ends it costs nothing. */
async function prepare(order: MainnetOrder, url: string, price: number, enter: (stage: MainnetStage) => void, add: (signed: Signed) => void): Promise<{ sdk: Sdk; payment: PreparedPayment; signMs: number }> {
  const { asset, limit, wallet, authorizationKey, signal } = order;
  const [sdk, answer] = await Promise.all([loadSdk(), fetchInTime(url, { cache: 'no-store', redirect: 'error', signal }).catch(() => { throw new Stop('failed', OFFLINE); })]);
  if (answer.status !== 402) {
    const { text } = await refusalText(answer);
    throw new Stop('failed', text ?? `PQ402 couldn’t name a price (HTTP ${answer.status}), so nothing was paid. Try again.`);
  }
  const { required, offer } = readOffer((await answer.json().catch(() => null)) as PaymentRequired | null, url, asset, price, limit);

  let started = 0, signMs = 0;
  let answered = false;
  let shown = new Uint8Array();
  try {
    const payment = await sdk.prepareBridgePayment(url, new Response(JSON.stringify({ ...required, accepts: [offer] }), { status: 402 }), {
      ...(asset === 'USDC' ? { maxUsdc: BigInt(price) } : { maxLamports: BigInt(price) }),
      computeUnitPrice: FEE_PRICE,
      api: `${window.location.origin}/api/v1`,
      // The one request it makes asks which key signs receipts. After the answer it signs.
      fetch: async (input, init) => {
        const response = await fetch(input, { ...init, cache: 'no-store' }).catch(() => { throw new Stop('failed', OFFLINE); });
        if (signal?.aborted) throw new Aborted();
        enter('authorizing');
        return response;
      },
      // The SDK reads the secret key right before it signs, which is when the clock starts.
      authorizationKey: { publicKey: authorizationKey.publicKey, get secretKey() { started = performance.now(); return authorizationKey.secretKey; } },
      beforeSign: ({ transaction, authorization }) => {
        signMs = performance.now() - started;
        if (signal?.aborted) throw new Aborted();
        const { fields, hash } = authorization;
        // Built again from what was agreed and compared byte for byte: one transfer, the fee settings and the memo.
        const exact = sdk.checkBridgeInstructions(transaction, { payer: wallet.address, payTo: offer.payTo, asset, amount: BigInt(price), authorizationHash: hash, computeUnitPrice: FEE_PRICE });
        if (!exact.ok || fields.resource !== url || fields.amount !== String(price) || fields.asset !== asset || fields.payTo !== offer.payTo) throw new Stop('refused', TERMS);
        add(authorizationSigned(sdk, authorization, signMs));
        // A report may have stopped the payment.
        if (signal?.aborted) throw new Aborted();
        shown = transaction.slice();
        enter('approving');
      },
      wallet: {
        address: wallet.address,
        signTransaction: async (transaction) => {
          if (signal?.aborted) throw new Aborted();
          try {
            const signed = await wallet.signTransaction(transaction);
            answered = true;
            return signed;
          } catch (error) { throw walletStop(error, wallet.name); }
        },
      },
    });
    // The SDK has checked PQ402's transfer. Nothing else may move money, or run a program that could.
    const [asked, signed] = [otherInstructions(sdk, shown), otherInstructions(sdk, payment.signedTransaction)];
    if (asked.length !== 1 || signed.length !== 1 || asked[0] !== signed[0]) throw new Stop('refused', ADDED);
    const fee = checkPriorityFee(payment.signedTransaction, sdk.base58Encode);
    if (fee !== 'ok') throw new Stop('refused', fee === 'too_high' ? FEE_HIGH : FEE_INVALID);
    return { sdk, payment, signMs };
  } catch (error) {
    if (error instanceof Stop || error instanceof Aborted) throw error;
    // The SDK compares what came back with the payment before it returns it.
    if (answered) throw error instanceof Error && /didn't sign/.test(error.message) ? walletStop(null, wallet.name) : new Stop('refused', ALTERED);
    throw new Stop('failed', `${error instanceof Error && error.message ? error.message.replace(/\.$/, '') : 'The payment couldn’t be prepared'}. Nothing was paid.`);
  }
}

/** Sends the payment once and reads the answer. From here only a receipt for exactly this payment, or PQ402's word that nothing moved, ends the doubt. */
async function claim(sdk: Sdk, proof: MainnetProof, again: boolean, signed: Signed[], onAnswer: () => void, enter: (stage: MainnetStage) => void, add: (signed: Signed) => void): Promise<MainnetOutcome> {
  const unknown = (reason: string): MainnetOutcome => ({ kind: 'unknown', reason, signed, proof });
  const receiptKey = sdk.decodeReceiptKey(proof.receiptKey);
  if (!receiptKey) return unknown('The saved payment can’t be read, so it can’t be checked here. Look up its transaction before you pay again.');
  const { response, receipt, receiptProblem } = await sdk.sendPayment({ ...proof, receiptKey }, {
    fetch: async (input, init) => {
      const answer = await fetch(input, { ...init, cache: 'no-store' });
      onAnswer();
      if (answer.ok) enter('receipt');
      return answer;
    },
  });
  if (!response.ok) {
    // A valid receipt proves the payment, whatever else went wrong.
    if (receipt && !receiptProblem) return unknown(NO_RESULT);
    const { text, charged, transaction } = await refusalText(response);
    const named = transaction === proof.transaction;
    // PQ402 has nothing left to give for it.
    if (response.status === 410 && named) return { kind: 'unknown', reason: text ?? UNKNOWN, signed };
    // "Not charged" is about one request, and another one with the same payment may still be running and send it. It is final if this was
    // the only request there ever was, or if PQ402 names the transaction, which it does only once it has given that up for good.
    // If the saved record is gone at the first answer, something else happened to this payment meanwhile, and only a claim can tell.
    const saved = pendingFor(proof.url).find((item) => item.transaction === proof.transaction);
    const final = again ? named : saved !== undefined && (named || saved.sends === 1);
    if (charged !== false || !final) return unknown(UNKNOWN);
    // A server that was down asks for the same request again. This payment ends here, and the next one is new.
    return { kind: 'failed', reason: (response.status < 500 && text) || 'PQ402 didn’t take the payment, so nothing was paid. Try again.', signed };
  }
  if (!receipt || receiptProblem) return unknown(BAD_RECEIPT);
  add(receiptSigned(sdk, receipt));
  const body: unknown = await response.json().catch(() => null);
  if (!isObject(body) || !isObject(body.result)) return unknown(NO_RESULT);
  return { kind: 'settled', bought: { transaction: proof.transaction, data: body.result, receipt, receiptValid: true }, signed };
}

/** An answer that never ends is no answer. The payment was sent, so this never says that nothing was paid. */
async function settle(sdk: Sdk, proof: MainnetProof, again: boolean, signed: Signed[], order: Pick<MainnetOrder, 'signal' | 'onStage' | 'onSigned'>, onEnd?: () => void): Promise<MainnetOutcome> {
  const { signal, onStage, onSigned } = order;
  let over = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let late: (error: Error) => void = () => undefined;
  const tooLate = new Promise<never>((_, reject) => { late = reject; });
  // The rest of a refusal can stay away like the rest of a receipt.
  const onAnswer = () => { if (!over) timer = setTimeout(() => late(new Error('No answer')), BODY_MS); };
  const enter = (stage: MainnetStage) => { if (!over && !signal?.aborted) report(onStage, stage); };
  const add = (item: Signed) => { if (!over) { signed.push(item); report(onSigned, item); } };
  try {
    const work = claim(sdk, proof, again, signed, onAnswer, enter, add);
    void work.catch(() => undefined).then(onEnd);
    const outcome = await orAborted(Promise.race([work, tooLate]), signal);
    // Only here, where somebody gets the outcome. An answer that comes after the visitor left changes nothing, so it can still be claimed.
    if (!('proof' in outcome)) forget(proof);
    return outcome;
  } catch (error) {
    return { kind: 'unknown', reason: error instanceof Aborted ? LEFT : UNKNOWN, signed: [...signed], proof };
  } finally {
    over = true;
    clearTimeout(timer);
  }
}

/** Pays at most once and never sends a payment again by itself. Doesn't throw: every way it can end is an outcome. */
export async function payOnMainnet(order: MainnetOrder): Promise<MainnetOutcome> {
  const { tool, address, asset, limit, signal, onStage, onSigned, onTransaction } = order;
  const signed: Signed[] = [];
  let sent = false;
  let proof: MainnetProof | undefined;
  let turn: Awaited<ReturnType<typeof takeTurn>> = null;
  /** Until the request has ended, wherever the visitor is by then. */
  let requestEnded: Promise<void> | undefined;
  try {
    const price = MAINNET_TOOLS[tool].price[asset];
    // Written this way round, a limit that isn't a number refuses too.
    if (!(Number.isSafeInteger(limit) && price <= limit)) return { kind: 'refused', reason: overLimit(price, limit, asset), signed };
    const url = urlOf(tool, address);
    const [before] = pendingFor(url);
    if (before) return { kind: 'refused', reason: EARLIER, signed, proof: before };
    if (!canKeep()) return { kind: 'refused', reason: NO_STORAGE, signed };
    if (signal?.aborted) throw new Aborted();
    const enter = (stage: MainnetStage) => { if (!signal?.aborted) report(onStage, stage); };
    enter('price');
    const { sdk, payment, signMs } = await orAborted(prepare(order, url, price, enter, (item) => { signed.push(item); report(onSigned, item); }), signal);
    report(onTransaction, payment.transaction);

    // The wallet can take minutes, and another tab may have paid meanwhile. So this is asked again, by one tab at a time.
    turn = await takeTurn(url);
    // Whoever had the turn before may have saved a proof just now.
    if (turn?.alone) await pause(SHARE_MS);
    const [earlier] = pendingFor(url);
    if (earlier) return { kind: 'refused', reason: EARLIER, signed, proof: earlier };
    if (!turn) return { kind: 'refused', reason: BUSY, signed };
    if (signal?.aborted) throw new Aborted();
    const saved: MainnetProof = {
      v: 1, at: Date.now(), tool, ...(address !== undefined && { address }), asset, amount: price, url,
      payload: payment.payload, terms: payment.terms, payer: payment.payer, transaction: payment.transaction, receiptKey: sdk.bytesToBase64(payment.receiptKey), signMs, sends: 1,
    };
    proof = saved;
    // Saved first, so that a reload or another tab finds it.
    if (!keep(saved)) throw new Stop('refused', NO_STORAGE);
    if (!turn.alone) {
      // Without locks, each tab saves its proof, waits until the others can see it, and gives way if it sees one of theirs. Two at once both give way.
      await pause(SHARE_MS);
      if (pendingFor(url).length !== 1) throw new Stop('refused', BUSY);
    }
    enter('settling');
    // The last moment to stop. Nothing below waits until the payment is on its way.
    if (signal?.aborted) throw new Aborted();
    sent = true;
    let onEnd = () => {};
    requestEnded = new Promise<void>((resolve) => { onEnd = resolve; });
    return await settle(sdk, saved, false, signed, order, onEnd);
  } catch (error) {
    if (sent) return { kind: 'unknown', reason: UNKNOWN, signed, proof };
    // It was never sent, so there is nothing to claim.
    if (proof) forget(proof);
    if (error instanceof Aborted || signal?.aborted) return { kind: 'refused', reason: STOPPED, signed };
    if (error instanceof Stop) return { kind: error.kind, reason: error.message, signed };
    return { kind: 'failed', reason: 'The payment couldn’t be prepared, so nothing was paid. Try again.', signed };
  } finally {
    // While a request still runs, other tabs are kept out. Nobody waits for that here.
    const over = proof;
    if (sent && over && pendingPayments().some((item) => item.transaction === over.transaction)) {
      const claimed = new Promise<void>((resolve) => { running.set(over.transaction, resolve); });
      void Promise.race([requestEnded, claimed, pause(REQUEST_MS)]).then(() => { running.delete(over.transaction); return turn?.end(); });
    } else await turn?.end();
  }
}

/**
 * Claims a payment whose answer was lost. It sends the identical payment, which can land only once, and never asks the wallet.
 * An outcome without a `proof` ends it: the saved proof is deleted then.
 */
export async function resumePayment(proof: MainnetProof, onStage?: (stage: MainnetStage) => void): Promise<MainnetOutcome> {
  const unknown = (reason: string): MainnetOutcome => ({ kind: 'unknown', reason, signed: [], proof });
  if (!isProof(proof)) return unknown('The saved payment can’t be read, so it can’t be checked here. Look up its transaction before you pay again.');
  try {
    const sdk = await loadSdk();
    const { authorization } = proof.payload.payload as { authorization: SignedBridgeAuthorization };
    // Counted before it is sent, so that whoever waits for the first answer knows that it isn't the only request.
    const saved = pendingPayments().find((item) => item.transaction === proof.transaction);
    if (saved) keep({ ...saved, sends: saved.sends + 1 });
    report(onStage, 'settling');
    return await settle(sdk, proof, true, [authorizationSigned(sdk, authorization, proof.signMs)], { onStage });
  } catch { return unknown(UNKNOWN); }
}
