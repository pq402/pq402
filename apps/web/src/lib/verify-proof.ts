import { base64ToBytes, decodeHeaderJson, NETWORK_MAINNET_BRIDGE, verifyDeliveryReceipt, type SignedDeliveryReceipt } from '@pq402xyz/sdk';
import { fetchTransaction, inspectTransaction, isTransactionId, type ChainTransaction, type Inspection } from './inspect';

export type Check = { label: string; state: 'pass' | 'fail' | 'warn'; detail: string };
export type Proof = { ok: boolean; title: string; checks: Check[]; receipt?: SignedDeliveryReceipt; inspection?: Inspection };

/** Reads a receipt, a whole API response that contains one, or the X-PQ402-RECEIPT header value. */
export function parseReceipt(input: string): SignedDeliveryReceipt {
  let value: unknown;
  const text = input.trim();
  try { value = JSON.parse(text); } catch {
    try { value = decodeHeaderJson(text); } catch { throw new Error('Paste a receipt as JSON, or a 64-character transaction ID.'); }
  }
  const outer = value as { receipt?: unknown } | null;
  const receipt = (outer && typeof outer === 'object' && outer.receipt ? outer.receipt : value) as Partial<SignedDeliveryReceipt> | null;
  if (!receipt || typeof receipt !== 'object' || !receipt.fields || typeof receipt.fields !== 'object' || typeof receipt.signature !== 'string' || typeof receipt.publicKey !== 'string' || typeof receipt.hash !== 'string') {
    throw new Error('That JSON is not a PQ402 receipt. It needs fields, signature, publicKey and hash.');
  }
  return receipt as SignedDeliveryReceipt;
}

type Lookup = (id: string) => Promise<ChainTransaction | null>;
type Deps = { issuerKey?: () => Promise<string>; lookup?: Lookup };
const currentIssuer = async () => ((await (await fetch('/api/v1/status')).json()) as { receiptPublicKey: string }).receiptPublicKey;
const when = (seconds: number | null) => (seconds ? `, ${new Date(seconds * 1000).toISOString().replace('.000Z', 'Z')}` : '');

export async function verifyInput(input: string, deps: Deps = {}): Promise<Proof> {
  if (!input.trim()) throw new Error('Paste a receipt or a transaction ID first.');
  return isTransactionId(input) ? verifyTransaction(input.trim().toLowerCase(), deps.lookup) : verifyReceipt(parseReceipt(input), deps);
}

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

async function verifyTransaction(id: string, lookup: Lookup = fetchTransaction): Promise<Proof> {
  const { checks, inspection } = await chainChecks(id, lookup);
  const ok = checks.every((c) => c.state === 'pass');
  return { ok, title: ok ? 'This transaction is confirmed and its signatures are valid' : 'This transaction did not pass every check', checks, inspection };
}

async function verifyReceipt(receipt: SignedDeliveryReceipt, { issuerKey = currentIssuer, lookup = fetchTransaction }: Deps): Promise<Proof> {
  const signed = verifyDeliveryReceipt(receipt);
  const checks: Check[] = [{
    label: 'ML-DSA-65 signature', state: signed.valid ? 'pass' : 'fail',
    detail: signed.valid ? 'Valid for these exact contents, checked in this browser.' : 'Not valid for these contents. The receipt was changed or damaged.',
  }];
  if (!signed.valid) return { ok: false, title: 'This receipt is not valid', checks, receipt };

  // A valid signature alone proves nothing about who signed: anyone can sign a receipt with their own key.
  try {
    const same = sameBytes(await issuerKey(), receipt.publicKey);
    checks.push({ label: 'Issued by PQ402', state: same ? 'pass' : 'fail', detail: same ? 'Signed with the key published at /api/v1/status.' : 'Signed with a different key from the one PQ402 publishes.' });
  } catch {
    checks.push({ label: 'Issued by PQ402', state: 'warn', detail: 'Could not load the published key, so the issuer is unknown.' });
  }

  if (receipt.fields.network === NETWORK_MAINNET_BRIDGE) {
    const genuine = checks.every((c) => c.state === 'pass');
    checks.push({ label: 'Mainnet', state: 'warn', detail: 'This page doesn’t read Mainnet. Look the transaction up on Solana Explorer to see the transfer, which was signed with Ed25519 and isn’t quantum-safe.' });
    return { ok: false, title: genuine ? 'PQ402 signed this Bridge Mode receipt' : checks.some((c) => c.state === 'fail') ? 'This receipt did not pass every check' : 'The signature is valid, but some checks could not finish', checks, receipt };
  }

  const id = String(receipt.fields.transaction).toLowerCase();
  let inspection: Inspection | undefined;
  if (!isTransactionId(id)) checks.push({ label: 'Edgenet', state: 'fail', detail: 'The receipt does not name a valid transaction ID.' });
  else {
    try {
      const chain = await chainChecks(id, lookup);
      checks.push(...chain.checks);
      inspection = chain.inspection;
      if (inspection) {
        const t = inspection.transfer, f = receipt.fields;
        const match = t?.from === f.payer && t?.to === f.payTo && BigInt(t.lamports) >= BigInt(f.amount);
        checks.push({ label: 'Payment details', state: match ? 'pass' : 'fail', detail: match ? 'Payer, recipient and amount match the transaction.' : 'The transaction does not match the receipt.' });
      }
    } catch (error) {
      checks.push({ label: 'Edgenet', state: 'warn', detail: error instanceof Error ? error.message : 'Could not check Edgenet.' });
    }
  }
  const failed = checks.some((c) => c.state === 'fail'), unsure = checks.some((c) => c.state === 'warn');
  return { ok: !failed && !unsure, title: failed ? 'This receipt did not pass every check' : unsure ? 'The signature is valid, but some checks could not finish' : 'This receipt is genuine', checks, receipt, inspection };
}

function sameBytes(a: string, b: string): boolean {
  const x = base64ToBytes(a), y = base64ToBytes(b);
  return x.length === y.length && x.every((v, i) => v === y[i]);
}
