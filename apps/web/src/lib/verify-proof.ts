import {
  base64ToBytes, blake3Hash, bytesToHex, canonicalJson, deliveryReceiptBytes, NETWORK_EDGENET_PQ, NETWORK_LOCAL_SIM, NETWORK_MAINNET_BRIDGE,
  verifyDeliveryReceipt, verifyQavviReviewBinding, type CheckoutOrder, type QavviReviewProblem, type SignedBridgeAuthorization, type SignedDeliveryReceipt,
} from '@pq402xyz/sdk';
import { fetchTransaction, inspectTransaction, type ChainTransaction, type Inspection } from './inspect';
import { orderCheck } from './pay-receipt-check';
import { PQ402_RECEIPT_KEY } from './receipt-key';
import { isTransactionId, parseReceiptInput } from './receipt-link';

export { SAMPLE_RECEIPT } from './sample-receipt';

export type Check = { label: string; state: 'pass' | 'fail'; detail: string };
/** `foreign` means the signature is valid, but the key is not the one PQ402 publishes. */
export type ReceiptStatus = 'genuine' | 'foreign' | 'invalid';
export type ReceiptNetwork = { id: 'edgenet' | 'bridge' | 'local' | 'unknown'; label: string };
export type ReceiptProof = {
  kind: 'receipt'; ok: boolean; status: ReceiptStatus; checks: Check[]; receipt: SignedDeliveryReceipt; network: ReceiptNetwork;
  /** The canonical JSON that the signature covers, and the BLAKE3 hash computed from it here. */
  payload: string; hash: string;
  /** The digest of an optional Qavvi Capsule review, if the signed contents name one. */
  review?: string;
};
export type TransactionProof = { kind: 'transaction'; ok: boolean; title: string; checks: Check[]; inspection?: Inspection };
export type Proof = ReceiptProof | TransactionProof;

type Lookup = (id: string) => Promise<ChainTransaction | null>;
type Deps = { issuerKey?: string; lookup?: Lookup };

/** A receipt is checked without any request. Only a transaction ID uses the network. */
export async function verifyInput(input: string, { issuerKey, lookup }: Deps = {}): Promise<Proof> {
  if (!input.trim()) throw new Error('Paste a receipt or a transaction ID first.');
  if (isTransactionId(input)) return verifyTransaction(input, lookup);
  const { receipt, order } = parseReceiptInput(input);
  return verifyReceipt(receipt, issuerKey, order);
}

function networkOf({ network, mode }: SignedDeliveryReceipt['fields']): ReceiptNetwork {
  if (network === NETWORK_LOCAL_SIM || mode === NETWORK_LOCAL_SIM) return { id: 'local', label: 'Local simulator. No network settled this payment.' };
  if (network === NETWORK_EDGENET_PQ) return { id: 'edgenet', label: 'Solana Edgenet' };
  if (network === NETWORK_MAINNET_BRIDGE) return { id: 'bridge', label: 'Mainnet Bridge' };
  return { id: 'unknown', label: `Not one PQ402 uses: ${network}` };
}

const isDigest = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

/** Review evidence holds hardware proofs, so it can be longer than a receipt. */
const MAX_EVIDENCE_CHARS = 1_000_000;
const reviewProblems: Record<QavviReviewProblem, string> = {
  invalid_evidence: 'That is not review evidence. It has to be a JSON object.',
  invalid_authorization: 'The authorization’s ML-DSA-65 signature is not valid.',
  invalid_receipt: 'The receipt is not valid.',
  authorization_mismatch: 'The authorization is not the one this receipt names.',
  no_review_digest: 'The authorization names no review.',
  review_digest_mismatch: 'This evidence has another digest, so it is not the review that was named.',
  review_challenge_mismatch: 'The digest matches, but the review was made for another payment.',
};

/** Compares private review evidence with a receipt. Runs here, with no request. Takes the evidence, or it and the authorization in one object. */
export function checkReview(receipt: SignedDeliveryReceipt, input: string): Check[] {
  if (!input.trim()) throw new Error('Paste the review evidence first.');
  if (input.length > MAX_EVIDENCE_CHARS) throw new Error('That is too large to be review evidence.');
  let value: unknown;
  try { value = JSON.parse(input); } catch { throw new Error('That is not JSON. Paste the evidence exactly as it was saved.'); }
  const saved = (typeof value === 'object' && value !== null ? value : {}) as { evidence?: unknown; authorization?: SignedBridgeAuthorization };
  const both = Boolean(saved.evidence && saved.authorization);
  const result = verifyQavviReviewBinding({ receipt, evidence: both ? saved.evidence : value, authorization: both ? saved.authorization : undefined });
  if (!result.valid) return [{ label: 'Review evidence', state: 'fail', detail: reviewProblems[result.reason!] }];
  const checks: Check[] = [{ label: 'Review evidence', state: 'pass', detail: 'Its SHA-256 digest is the one in the receipt.' }];
  if (result.challengeChecked) checks.push({ label: 'Review challenge', state: 'pass', detail: 'The review was made for this authorization, before its digest was added.' });
  return checks;
}

/** Runs entirely here: no fetch, no RPC. With an order, that has to be the one that was signed for too. */
export function verifyReceipt(receipt: SignedDeliveryReceipt, issuerKey: string = PQ402_RECEIPT_KEY, order?: CheckoutOrder): ReceiptProof {
  const { valid, reason } = verifyDeliveryReceipt(receipt);
  // The SDK compares the hash only after the signature has passed.
  const signed = valid || reason === 'receipt_hash_mismatch';
  const checks: Check[] = [{
    label: 'Signature', state: signed ? 'pass' : 'fail',
    detail: signed ? 'Valid for these exact contents.' : reason === 'invalid_receipt' ? 'The signature or key is damaged, so it can’t be checked.' : 'Not valid for these contents. The receipt was changed or damaged.',
  }];
  if (signed) checks.push({ label: 'Receipt hash', state: valid ? 'pass' : 'fail', detail: valid ? 'Computed again here, and it matches.' : 'The hash in the receipt isn’t the hash of its contents.' });

  // A valid signature alone proves nothing about who signed: anyone can sign a receipt with their own key.
  const ours = valid && verifyDeliveryReceipt(receipt, base64ToBytes(issuerKey)).valid;
  if (valid) checks.push({ label: 'Signed by PQ402', state: ours ? 'pass' : 'fail', detail: ours ? 'The key matches PQ402’s published key, which is built into this page.' : 'The key is not the one PQ402 publishes. Anyone can sign a receipt with a key of their own.' });

  const { label, state, detail } = order ? orderCheck(order, receipt) : { label: '', state: 'pass', detail: '' };
  const bound = state === 'pass';
  if (valid && order) checks.push({ label, state: bound ? 'pass' : 'fail', detail });

  return {
    ...(valid && isDigest(receipt.fields.qavviCapsuleReview) && { review: receipt.fields.qavviCapsuleReview }),
    kind: 'receipt', ok: ours && bound, status: !valid || !bound ? 'invalid' : ours ? 'genuine' : 'foreign', checks, receipt, network: networkOf(receipt.fields),
    payload: canonicalJson(receipt.fields), hash: bytesToHex(blake3Hash(deliveryReceiptBytes(receipt.fields))),
  };
}

const when = (seconds: number | null) => (seconds ? `, ${new Date(seconds * 1000).toISOString().replace('.000Z', 'Z')}` : '');

async function chainChecks(id: string, lookup: Lookup): Promise<{ checks: Check[]; inspection?: Inspection }> {
  const found = await lookup(id);
  if (!found) return { checks: [{ label: 'Edgenet', state: 'fail', detail: 'No confirmed transaction with this ID. Edgenet is a test network and may drop old history.' }] };
  const checks: Check[] = [found.failed
    ? { label: 'Edgenet', state: 'fail', detail: `Included in slot ${found.slot}, but the transaction failed.` }
    : { label: 'Edgenet', state: 'pass', detail: `Confirmed in slot ${found.slot}${when(found.blockTime)}` }];
  if (found.wire[0] !== 0x82) return { checks: [...checks, { label: 'ML-DSA-44 signatures', state: 'fail', detail: 'This is not a TransactionV2, so it carries no post-quantum signature.' }] };
  const inspection = inspectTransaction(found.wire);
  const count = inspection.signatures.length;
  const valid = inspection.signatures.filter((s) => s.state === 'valid').length;
  // Recomputed from the bytes, so a node that returns a different transaction is caught here.
  checks.push({ label: 'BLAKE3 ID', state: inspection.id === id ? 'pass' : 'fail', detail: inspection.id === id ? 'Recomputed from the message, and it matches.' : 'The transaction returned does not hash to this ID.' });
  checks.push({ label: 'ML-DSA-44 signatures', state: valid === count ? 'pass' : 'fail', detail: `${valid} of ${count} valid, checked in this browser. Ed25519 signers: ${inspection.ed25519Signers}.` });
  return { checks, inspection };
}

/** Uses the network: Edgenet's copy of the transaction is fetched, then checked here. */
export async function verifyTransaction(input: string, lookup: Lookup = fetchTransaction): Promise<TransactionProof> {
  const id = input.trim().toLowerCase();
  if (!isTransactionId(id)) throw new Error('That is not a transaction ID. It should be 64 hex characters.');
  const { checks, inspection } = await chainChecks(id, lookup);
  const ok = checks.every((c) => c.state === 'pass');
  return { kind: 'transaction', ok, title: ok ? 'This transaction is confirmed and its signatures are valid' : 'This transaction did not pass every check', checks, inspection };
}

/** Uses the network, and only when asked: compares an Edgenet receipt with the transaction it names. */
export async function checkOnEdgenet({ fields }: SignedDeliveryReceipt, lookup: Lookup = fetchTransaction): Promise<TransactionProof> {
  const id = fields.transaction.toLowerCase();
  if (!isTransactionId(id)) return { kind: 'transaction', ok: false, title: 'Edgenet does not match this receipt', checks: [{ label: 'Edgenet', state: 'fail', detail: 'The receipt does not name a valid transaction ID.' }] };
  const { checks, inspection } = await chainChecks(id, lookup);
  if (inspection) {
    const paid = inspection.transfer;
    const match = paid?.from === fields.payer && paid.to === fields.payTo && /^\d+$/.test(fields.amount) && BigInt(paid.lamports) >= BigInt(fields.amount);
    checks.push({ label: 'Payment details', state: match ? 'pass' : 'fail', detail: match ? 'Payer, recipient and amount match the transaction.' : 'The transaction does not match the receipt.' });
  }
  const ok = checks.every((c) => c.state === 'pass');
  return { kind: 'transaction', ok, title: ok ? 'Edgenet matches this receipt' : 'Edgenet does not match this receipt', checks, inspection };
}
