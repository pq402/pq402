import type { FacilitatorRequest, PaymentRequired, SignedDeliveryReceipt } from '@pq402xyz/sdk';
import { fetchInTime, inTime } from './in-time';

/** Browser-side helpers for real Edgenet payments. Keys are made here and never leave the page. */
type Sdk = typeof import('@pq402xyz/sdk');
export const loadSdk = (): Promise<Sdk> => inTime(import('@pq402xyz/sdk'));
const PROTECTED = '/api/v1/demo/protected';

/** The faucet usually answers within a few seconds. */
const FAUCET_MS = 25_000;
export async function requestFaucet(address: string, lamports = 1_000_000_000): Promise<string> {
  const response = await fetch('/api/v1/demo/faucet', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address, lamports }), signal: AbortSignal.timeout(FAUCET_MS) })
    .catch((error: unknown) => { throw error instanceof DOMException && error.name === 'TimeoutError' ? new Error('The test SOL faucet didn’t answer in time. Nothing was paid. Try again.') : error; });
  const body = (await response.json().catch(() => ({}))) as { signature?: string; error?: string; message?: string };
  if (response.status === 429) throw new Error('The faucet is limited to 10 requests a minute. Wait a moment and try again.');
  if (!response.ok || !body.signature) throw new Error(body.message ?? body.error ?? `Faucet failed (${response.status})`);
  return body.signature;
}

export function newAgent(sdk: Sdk) {
  const agent = sdk.agentFromKeypair(sdk.deriveMlDsa44Keypair(sdk.randomWalletSeed()));
  return { agent, address: sdk.base58Encode(agent.address) };
}

export async function getTerms(sdk: Sdk) {
  const response = await fetchInTime(PROTECTED);
  if (response.status !== 402) throw new Error(`Expected HTTP 402, received ${response.status}`);
  const required = (await response.json()) as PaymentRequired;
  const requirements = sdk.usableOffers(required.accepts ?? []).find((item) => item.network === sdk.NETWORK_EDGENET_PQ);
  if (!requirements) throw new Error('Payment requirements did not include solana-edgenet-pq');
  return { required, requirements };
}

/** A funded, payer-signed payment for the demo resource, ready for /verify and /settle. */
export async function buildSignedPayment(): Promise<FacilitatorRequest> {
  const sdk = await loadSdk();
  const { agent, address } = newAgent(sdk);
  await requestFaucet(address);
  const { required, requirements } = await getTerms(sdk);
  const paymentPayload = await sdk.createPaymentPayload({ required, requirements, keys: { agent } });
  return { x402Version: sdk.X402_VERSION, paymentPayload, paymentRequirements: requirements };
}

export type PaymentStep = 'key' | 'faucet' | 'challenge' | 'settle' | 'proof';
export type PaymentResult = { address: string; faucetSignature: string; transaction: string; receipt: SignedDeliveryReceipt; network: string; scheme: string };

/** What each step produced, reported as the next one starts. */
export type PaymentProgress = Partial<Pick<PaymentResult, 'address' | 'faucetSignature' | 'transaction'>> & { amount?: string; payTo?: string };

/** Sent on `window` when a payment made on this page settles. The live feed listens for it. */
export const SETTLED_EVENT = 'pq402:settled';
export type Settled = Pick<PaymentResult, 'transaction' | 'receipt'>;

/** The whole loop: key, faucet, 402, settle, receipt. `onStep` reports the step that is starting and what the one before it made. */
export async function runLivePayment(onStep: (step: PaymentStep, made: PaymentProgress) => void = () => {}): Promise<PaymentResult> {
  const sdk = await loadSdk();
  onStep('key', {});
  const { agent, address } = newAgent(sdk);
  onStep('faucet', { address });
  const faucetSignature = await requestFaucet(address);
  onStep('challenge', { faucetSignature });
  const { requirements } = await getTerms(sdk);
  onStep('settle', { amount: requirements.amount, payTo: requirements.payTo });
  let sent = '';
  const client = sdk.createPq402Client({
    keys: { agent }, preferredNetwork: sdk.NETWORK_EDGENET_PQ,
    fetch: (input, init) => {
      // Only the request with the payment has a body.
      if (init?.body) sent = sdk.computeTransactionId(sdk.base64ToBytes((JSON.parse(String(init.body)) as { paymentPayload: { payload: { transaction: string } } }).paymentPayload.payload.transaction));
      return fetchInTime(input, init);
    },
  });
  const open = () => new Error(`PQ402 didn’t confirm the payment, so it may still settle. Its ID is ${sent}.`);
  const paid = await client.fetch(PROTECTED).catch((error: unknown) => { throw sent ? open() : error; });
  const body = (await paid.json().catch(() => null)) as { transaction?: string; network?: string; receipt?: SignedDeliveryReceipt; error?: string } | null;
  // An answer without a word about the payment, such as from a proxy that gave up on the server.
  if (!body) throw open();
  // The payment was sent, and nobody has said yet how it ended.
  if (paid.status === 402 && body.error === 'settlement_failed') throw new Error(`The test network didn’t confirm the payment in time, so it may still settle. Its ID is ${paid.headers.get('X-PQ402-TRANSACTION') ?? 'unknown'}.`);
  if (!paid.ok || !body.transaction || !body.receipt) throw new Error(`The payment didn’t settle (${body.error ?? `HTTP ${paid.status}`}). Run it again to start a new one.`);
  onStep('proof', { transaction: body.transaction });
  const checked = sdk.verifyDeliveryReceipt(body.receipt);
  if (!checked.valid) throw new Error(`The payment settled, but its receipt couldn’t be verified${checked.reason ? ` (${checked.reason})` : ''}.`);
  window.dispatchEvent(new CustomEvent<Settled>(SETTLED_EVENT, { detail: { transaction: body.transaction, receipt: body.receipt } }));
  return { address, faucetSignature, transaction: body.transaction, receipt: body.receipt, network: body.network ?? requirements.network, scheme: String(requirements.extra?.signatureScheme ?? 'ml-dsa-44') };
}

/** Hands a receipt from the demo to /verify without putting it in the URL. */
export const RECEIPT_KEY = 'pq402:receipt';
