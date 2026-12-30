import type { EncryptedResponse, PaymentRequired, PaymentRequirements, SignedDeliveryReceipt, TxV2Signer } from '@pq402xyz/sdk';
import { fetchInTime } from './in-time';
import { loadSdk, newAgent, requestFaucet } from './live-payment';
import { formatSol, type PaidEndpoint } from './paid-endpoints';

/** Browser side of /directory: real Edgenet payments, from one wallet that lasts as long as the page. */
export type Stage = 'challenge' | 'sign' | 'settle' | 'response' | 'decrypt';
export type Made = { status?: number; price?: string; payer?: string; transaction?: string; receiptHash?: string; decrypted?: boolean };
/** `body` is the answer as it arrived. `decrypted` is the result that was inside its envelope, if it had one. */
export type Paid = { transaction: string; receipt: SignedDeliveryReceipt; body: object; decrypted?: unknown };

/** `transaction` is set when the payment was sent and may have settled all the same. */
export class PaidError extends Error {
  constructor(message: string, readonly code: string, readonly transaction?: string) { super(message); }
}

const words: Record<string, string> = {
  invalid_address: 'That isn’t a Solana address. Paste all 32 to 44 characters.',
  address_required: 'Enter a Solana address first.',
  invalid_transaction: 'That isn’t a complete TransactionV2. Paste all of it, in base64 or hex.',
  body_too_large: 'That is too long to be a TransactionV2.',
  mainnet_unavailable: 'Solana Mainnet couldn’t be read just now. Try again in a moment.',
  lookup_busy: 'There are too many Mainnet lookups right now. Try again in a minute.',
  edgenet_unavailable: 'The test network couldn’t be read just now. Try again in a moment.',
  feed_unavailable: 'Recent payments couldn’t be loaded. Use an example transaction instead.',
  no_settlement: 'There are no recent payments. Use an example transaction instead.',
};
/** The two cases that a sample transaction solves. */
export const needsSample = (code: string) => code === 'feed_unavailable' || code === 'no_settlement';

const post = (path: string, body: object, headers?: HeadersInit) =>
  fetchInTime(path, { method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

/** Null unless this is a 402 that someone could pay now, at the price on the page. */
async function readTerms(response: Response, { lamports }: PaidEndpoint): Promise<{ required: PaymentRequired; requirements: PaymentRequirements } | null> {
  if (response.status !== 402) return null;
  const required = (await response.json().catch(() => null)) as PaymentRequired | null;
  const requirements = required?.accepts?.find((item) => item.network === 'solana-edgenet-pq' && item.amount === lamports);
  return required && requirements?.extra?.recentBlockhash ? { required, requirements } : null;
}

/** Asks for the price, as any buyer would, and pays nothing. */
export async function probe(endpoint: PaidEndpoint): Promise<boolean> {
  try { return (await readTerms(await post(endpoint.path, {}), endpoint)) !== null; } catch { return false; }
}

async function challenge(endpoint: PaidEndpoint, input: object) {
  const response = await post(endpoint.path, input);
  if (response.status === 429) throw await limited(response);
  const terms = await readTerms(response, endpoint);
  if (!terms) throw new PaidError('This API can’t take payments right now. Try again in a moment.', 'no_terms');
  return terms;
}
async function limited(response: Response) {
  const { retryAfterSeconds } = (await response.json().catch(() => ({}))) as { retryAfterSeconds?: number };
  return new PaidError(`Too many requests. Try again in ${retryAfterSeconds ?? 60} seconds. You weren’t charged.`, 'rate_limited');
}

type Wallet = { agent: TxV2Signer; address: string };
let wallet: Promise<Wallet> | null = null;
/** Made and funded on the first run. Runs that overlap wait for the same one. */
function getWallet(): Promise<Wallet> {
  wallet ??= (async () => {
    const made = newAgent(await loadSdk());
    await requestFaucet(made.address);
    return made;
  })().catch((error: unknown) => { wallet = null; throw error; });
  return wallet;
}

/** Two equal payments from one wallet with one blockhash are the same transaction, and the second would be a replay. */
const signed = new Set<string>();
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** With `encrypt`, the answer comes back encrypted to an ML-KEM-768 key that is made here for this one call. */
export async function payAndRun(endpoint: PaidEndpoint, input: object, encrypt: boolean, onStage: (stage: Stage, made: Made) => void): Promise<Paid> {
  onStage('challenge', {});
  let terms = await challenge(endpoint, input);
  onStage('sign', { status: 402, price: `${formatSol(terms.requirements.amount)} SOL` });
  const sdk = await loadSdk();
  // Throws for a kind of payment that the SDK can't make, before a wallet is funded.
  sdk.usableOffers([terms.requirements]);
  const { agent, address } = await getWallet();
  const claim = () => {
    const key = `${terms.requirements.amount}:${String(terms.requirements.extra?.recentBlockhash)}`;
    return !signed.has(key) && Boolean(signed.add(key));
  };
  for (let tries = 0; !claim(); tries += 1) {
    if (tries === 5) throw new PaidError('The test network isn’t making new blocks right now. Try again in a moment.', 'no_terms');
    await pause(500);
    terms = await challenge(endpoint, input);
  }
  const { required, requirements } = terms;
  const paymentPayload = await sdk.createPaymentPayload({ required, requirements, keys: { agent } });
  const kem = encrypt ? sdk.generateKemKeypair() : null;
  const transaction = sdk.computeTransactionId(sdk.base64ToBytes((paymentPayload.payload as { transaction: string }).transaction));

  onStage('settle', { payer: address });
  let response: Response;
  try { response = await post(endpoint.path, { paymentPayload, ...input }, { 'PAYMENT-SIGNATURE': 'body', ...(kem && { [sdk.HEADER_PQ402_KEM_PUBLIC_KEY]: sdk.bytesToBase64(kem.publicKey) }) }); } catch {
    throw new PaidError('The connection dropped after the payment was sent, so it may have settled. Open the transaction to find out.', 'no_answer', transaction);
  }
  if (response.status === 429) throw await limited(response);
  const body = (await response.json().catch(() => null)) as { error?: string; charged?: boolean; transaction?: string; receipt?: SignedDeliveryReceipt; encrypted?: EncryptedResponse } | null;
  if (response.status === 402) {
    const sent = response.headers.get('X-PQ402-TRANSACTION') ?? undefined;
    if (sent && body?.error === 'settlement_failed') throw new PaidError('The test network didn’t confirm the payment in time, so it may still settle. Open the transaction to find out.', 'unconfirmed', sent);
    throw new PaidError(`The payment didn’t settle${body?.error ? ` (${body.error})` : ''}.${sent ? '' : ' You weren’t charged. Try again.'}`, 'not_settled', sent);
  }
  if (body?.charged === false) throw new PaidError(`${words[body.error ?? ''] ?? `The API couldn’t answer (HTTP ${response.status}).`} You weren’t charged.`, body.error ?? 'failed');
  if (!response.ok || !body?.receipt) throw new PaidError(`The API answered with HTTP ${response.status}, and the payment may have settled. Open the transaction to find out.`, 'failed', transaction);
  onStage('response', { transaction });
  const checked = sdk.verifyDeliveryReceipt(body.receipt);
  const key = sdk.decodeReceiptKey(body.receipt.publicKey);
  // A server run locally makes its own key. pq402.com has one published key.
  const known = window.location.hostname !== 'pq402.com' || (key !== null && sdk.receiptKeyFingerprint(key) === sdk.HOSTED_RECEIPT_KEY);
  if (!checked.valid || !known || body.transaction !== transaction || body.receipt.fields.transaction !== transaction) {
    throw new PaidError('The answer came back, but its receipt doesn’t match this payment. Don’t rely on this answer.', 'bad_receipt', transaction);
  }
  if (!kem) return { transaction, receipt: body.receipt, body };

  onStage('decrypt', { receiptHash: body.receipt.hash });
  try {
    const plaintext = await sdk.decryptPaidResponse({ secretKey: kem.secretKey, receiptId: body.receipt.hash, envelope: body.encrypted! });
    return { transaction, receipt: body.receipt, body, decrypted: JSON.parse(sdk.bytesToUtf8(plaintext)) };
  } catch { throw new PaidError('The payment settled and its receipt is valid, but the answer couldn’t be decrypted.', 'not_decrypted', transaction); }
}

/** The latest PQ402 payment that Edgenet itself has on record, in base64. */
export async function sampleTransaction(endpoint: PaidEndpoint): Promise<string> {
  const { requirements } = await challenge(endpoint, {});
  const [{ findLatestPayment }, { bytesToBase64 }] = await Promise.all([import('./inspect'), loadSdk()]);
  const wire = await findLatestPayment(String(requirements.extra?.feePayer)).catch(() => { throw new PaidError(words.edgenet_unavailable!, 'edgenet_unavailable'); });
  if (!wire) throw new PaidError('The test network has no recent PQ402 payment. Run one of the other APIs, then try again.', 'no_settlement');
  return bytesToBase64(wire);
}
