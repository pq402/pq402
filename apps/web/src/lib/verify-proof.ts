import {
  blake3Hash, bytesToHex, canonicalJson, checkQavviVerdict, deliveryReceiptBytes, NETWORK_EDGENET_PQ, NETWORK_LOCAL_SIM, NETWORK_MAINNET_BRIDGE,
  verifyQavviReviewBinding, verifyReceipt as checkReceipt, type CheckoutOrder, type QavviReviewProblem, type QavviVerdict, type SignedBridgeAuthorization, type SignedDeliveryReceipt,
} from '@pq402xyz/sdk';
import { fetchTransaction, inspectTransaction, type ChainTransaction, type Inspection } from './inspect';
import { PQ402_RECEIPT_KEY } from './receipt-key';
import { isTransactionId, jsonOf, parseReceiptInput } from './receipt-link';

export { SAMPLE_RECEIPT } from './sample-receipt';

/** `skip` is a check that couldn't run, because one before it failed. */
export type Check = { label: string; state: 'pass' | 'fail' | 'skip'; detail: string };
/** `foreign` means the signature is valid, but the key is not the one PQ402 publishes. */
export type ReceiptStatus = 'genuine' | 'foreign' | 'invalid';
export type ReceiptNetwork = { id: 'edgenet' | 'bridge' | 'local' | 'unknown'; label: string };
export type ReceiptProof = {
  kind: 'receipt'; ok: boolean; status: ReceiptStatus; checks: Check[]; receipt: SignedDeliveryReceipt; network: ReceiptNetwork;
  /** The canonical JSON that the signature covers, and the BLAKE3 hash computed from it here. */
  payload: string; hash: string;
  /** The digest of an optional Qavvi Capsule review, if the signed contents name one. */
  review?: string;
  /** The verdict of that review, compared with the signed contents. Receipts from before it existed don't have one. */
  verdict?: VerdictProof;
  /** The order that came with the receipt, if it is the one that was signed for. */
  order?: CheckoutOrder;
};
/** `verified` needs a receipt that passed every check, with PQ402's key. `fits` is the same for a receipt that didn't. */
export type VerdictProof = { status: 'verified' | 'fits' | 'mismatch'; checks: Check[]; /** Only if it is well-formed. */ value?: QavviVerdict };
export type TransactionProof = { kind: 'transaction'; ok: boolean; title: string; checks: Check[]; inspection?: Inspection };
export type Proof = ReceiptProof | TransactionProof;

type Lookup = (id: string) => Promise<ChainTransaction | null>;
type Deps = { issuerKey?: string; lookup?: Lookup };

/** A receipt is checked without any request. Only a transaction ID uses the network. */
export async function verifyInput(input: string, { issuerKey, lookup }: Deps = {}): Promise<Proof> {
  if (!input.trim()) throw new Error('Paste a receipt, its link or its ID first.');
  if (isTransactionId(input)) return verifyTransaction(input, lookup);
  const { receipt, order } = parseReceiptInput(input);
  return verifyReceipt(receipt, issuerKey, order, jsonOf(input));
}

function networkOf({ network, mode }: SignedDeliveryReceipt['fields']): ReceiptNetwork {
  if (network === NETWORK_LOCAL_SIM || mode === NETWORK_LOCAL_SIM) return { id: 'local', label: 'Local simulator. No network settled this payment.' };
  if (network === NETWORK_EDGENET_PQ) return { id: 'edgenet', label: 'Solana test network' };
  if (network === NETWORK_MAINNET_BRIDGE) return { id: 'bridge', label: 'Mainnet Bridge' };
  return { id: 'unknown', label: `Not one PQ402 uses: ${network}` };
}

const isDigest = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

/** Review evidence holds hardware proofs, so it can be longer than a receipt. */
const MAX_EVIDENCE_CHARS = 1_000_000;
const reviewProblems: Record<QavviReviewProblem, string> = {
  invalid_evidence: 'That is not review evidence. Paste the JSON object that was saved.',
  invalid_authorization: 'The authorization’s ML-DSA-65 signature is not valid.',
  invalid_receipt: 'The receipt is not valid.',
  authorization_mismatch: 'The authorization is not the one this receipt names.',
  no_review_digest: 'The authorization names no review.',
  review_digest_mismatch: 'This evidence has another digest, so it is not the review that was named.',
  review_challenge_mismatch: 'The digest matches, but the review was made for another payment.',
  no_transaction_digest: 'The authorization and the receipt don’t both name the exact transaction.',
  transaction_digest_mismatch: 'The authorization and the receipt name different transactions.',
  verdict_mismatch: 'The evidence is the review that was named, but the verdict next to it says something else.',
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
  if (result.challengeChecked && result.transactionDigest) checks.push({ label: 'Transaction digest', state: 'pass', detail: 'No transaction was compared here. The review’s challenge commits to the digest of the exact transaction, so the review can’t be used for another one. Qavvi itself reviewed a stand-in with the same terms.' });
  if (result.verdict) checks.push({ label: 'Verdict', state: 'pass', detail: 'The ID, policy hash and time in the receipt are those in this evidence.' });
  return checks;
}

/** Compares the verdict with the payment that was signed next to it. Everything it needs is in the receipt. */
function checkVerdict(fields: SignedDeliveryReceipt['fields'], trusted: boolean): VerdictProof {
  const problem = checkQavviVerdict(fields);
  if (problem === 'invalid_verdict') return { status: 'mismatch', checks: [{ label: 'Verdict', state: 'fail', detail: 'It isn’t in the format PQ402 uses, so it isn’t shown.' }] };
  const value = fields.qavviVerdict!;
  const named = isDigest(fields.qavviCapsuleReview);
  const same = value.txDigest === fields.transactionDigest;
  // The policy names Mainnet, so no other payment can have one. The rest of the verdict is left out of this comparison.
  const policy = fields.network === NETWORK_MAINNET_BRIDGE && checkQavviVerdict({ ...fields, qavviCapsuleReview: value.txDigest, transactionDigest: value.txDigest }) === null;
  const checks: Check[] = [
    { label: 'Policy hash', state: policy ? 'pass' : 'fail', detail: policy ? 'Computed again here from the payer, recipients, amount and asset in the receipt, and it matches.' : 'It isn’t the hash of a policy for this payer, these recipients and this amount on Mainnet.' },
    { label: 'Transaction digest', state: same ? 'pass' : 'fail', detail: same ? 'The verdict and the receipt name the same transaction.' : isDigest(fields.transactionDigest) ? 'The verdict names another transaction than the receipt.' : 'The receipt doesn’t name the exact transaction, so there is nothing to compare.' },
    ...(named ? [] : [{ label: 'Review digest', state: 'fail' as const, detail: 'The receipt has a verdict, but doesn’t name the review it came from.' }]),
  ];
  return { status: problem || !policy ? 'mismatch' : trusted ? 'verified' : 'fits', checks, value };
}

/**
 * Runs entirely here: no fetch, no RPC. With an order, that has to be the one that was signed for too. `source` is the JSON
 * that the receipt was read from. The SDK reads it again, because it refuses what a reader could take in two ways.
 */
export function verifyReceipt(receipt: SignedDeliveryReceipt, issuerKey: string = PQ402_RECEIPT_KEY, order?: CheckoutOrder, source: unknown = order ? { order, receipt } : receipt): ReceiptProof {
  const pinned = checkReceipt(source, { trustedKeys: issuerKey });
  const ours = pinned.signerTrusted;
  // Anyone can sign a receipt with their own key. The rest of such a receipt is still checked, and shown as theirs.
  const result = !pinned.valid && pinned.reason === 'facilitator_key_mismatch' ? checkReceipt(source, { trustedKeys: receipt.publicKey }) : pinned;
  const reason = result.valid ? null : result.reason;
  const signed = result.signatureValid;
  const hashed = signed && reason !== 'receipt_hash_mismatch';
  const skipped = (label: string): Check => ({ label, state: 'skip', detail: signed ? 'The hash failed first.' : 'The signature failed first.' });

  const checks: Check[] = [
    {
      label: 'Signature', state: signed ? 'pass' : 'fail',
      detail: signed ? 'Valid for these exact contents.' : reason === 'invalid_receipt' ? 'It can’t be checked. The signature or key is damaged, or a name comes twice in the JSON.' : 'Not valid for these contents. The receipt was changed or damaged.',
    },
    !signed ? skipped('Receipt hash') : { label: 'Receipt hash', state: hashed ? 'pass' : 'fail', detail: hashed ? 'Computed again here, and it matches.' : 'The hash in the receipt isn’t the hash of its contents.' },
    !hashed ? skipped('Signer') : { label: 'Signer', state: ours ? 'pass' : 'fail', detail: ours ? 'Pinned. It is PQ402’s published key, which is built into this page.' : 'Unknown. It isn’t the key PQ402 publishes.' },
  ];
  if (order) checks.push(!hashed ? skipped('Order') : {
    label: 'Order', state: reason ? 'fail' : 'pass',
    detail: !reason ? 'Every line matches the signed SHA-256 digest, and the amount and recipients are those that were paid. Whoever paid supplied this order, so it doesn’t show that the checkout exists on PQ402.' : reason === 'payment_mismatch' ? 'The order was signed for, but the payment has another amount or recipient.' : 'The order shown isn’t the one that was signed for. Don’t rely on its lines.',
  });

  let payload = '', hash = '';
  try {
    payload = canonicalJson(receipt.fields);
    hash = bytesToHex(blake3Hash(deliveryReceiptBytes(receipt.fields)));
  } catch {
    // Fields that can't be signed, such as the number 1e999. The signature check has failed above.
  }
  const verdict = hashed && receipt.fields.qavviVerdict !== undefined ? checkVerdict(receipt.fields, result.valid && ours) : undefined;
  return {
    ...(verdict && { verdict }),
    ...(hashed && isDigest(receipt.fields.qavviCapsuleReview) && { review: receipt.fields.qavviCapsuleReview }),
    ...(result.valid && order && { order }),
    kind: 'receipt', ok: result.valid && ours && verdict?.status !== 'mismatch', status: !result.valid ? 'invalid' : ours ? 'genuine' : 'foreign', checks, receipt, network: networkOf(receipt.fields),
    payload, hash,
  };
}

const when = (seconds: number | null) => (seconds ? `, ${new Date(seconds * 1000).toISOString().replace('.000Z', 'Z')}` : '');

/** `missing` means that Edgenet returned nothing, so nothing was compared. */
async function chainChecks(id: string, lookup: Lookup): Promise<{ checks: Check[]; inspection?: Inspection; missing?: boolean }> {
  const found = await lookup(id);
  if (!found) return { missing: true, checks: [{ label: 'Test network', state: 'fail', detail: 'No confirmed transaction has this ID. The test network may drop old history.' }] };
  const checks: Check[] = [found.failed
    ? { label: 'Test network', state: 'fail', detail: `Included in slot ${found.slot}, but the transaction failed.` }
    : { label: 'Test network', state: 'pass', detail: `Confirmed in slot ${found.slot}${when(found.blockTime)}` }];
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
  const { checks, inspection, missing } = await chainChecks(id, lookup);
  const ok = checks.every((c) => c.state === 'pass');
  return { kind: 'transaction', ok, title: ok ? 'This transaction is confirmed and its signatures are valid' : missing ? 'The test network has no record of this transaction' : 'This transaction did not pass every check', checks, inspection };
}

/** Uses the network, and only when asked: compares an Edgenet receipt with the transaction it names. */
export async function checkOnEdgenet({ fields }: SignedDeliveryReceipt, lookup: Lookup = fetchTransaction): Promise<TransactionProof> {
  const id = fields.transaction.toLowerCase();
  if (!isTransactionId(id)) return { kind: 'transaction', ok: false, title: 'The test network does not match this receipt', checks: [{ label: 'Test network', state: 'fail', detail: 'The receipt does not name a valid transaction ID.' }] };
  const { checks, inspection, missing } = await chainChecks(id, lookup);
  if (inspection) {
    const paid = inspection.transfer;
    const match = paid?.from === fields.payer && paid.to === fields.payTo && /^\d+$/.test(fields.amount) && BigInt(paid.lamports) >= BigInt(fields.amount);
    checks.push({ label: 'Payment details', state: match ? 'pass' : 'fail', detail: match ? 'Payer, recipient and amount match the transaction.' : 'The transaction does not match the receipt.' });
  }
  const ok = checks.every((c) => c.state === 'pass');
  return { kind: 'transaction', ok, title: ok ? 'The test network matches this receipt' : missing ? 'The test network has no record of this payment' : 'The test network does not match this receipt', checks, inspection };
}
