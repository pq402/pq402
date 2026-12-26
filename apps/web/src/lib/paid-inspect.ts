import { NETWORK_EDGENET_PQ, type EdgenetRpc } from '@pq402xyz/sdk';
import { getFacilitator } from './facilitator';
import { readFeed } from './feed';
import { decodeWire, fetchTransaction, inspectTransaction, type Inspection } from './inspect';
import { BadInput, Unavailable } from './paid';

/** Decoding is the check, so a transaction that can't be read is refused before the payment is looked at. */
export function inspectInput(value: unknown): Inspection | null {
  if (value === undefined) return null;
  try { return inspectWhole(decodeWire(value as string)); } catch { throw new BadInput('invalid_transaction'); }
}

function inspectWhole(wire: Uint8Array): Inspection {
  const inspection = inspectTransaction(wire);
  if (inspection.segments.reduce((sum, { length }) => sum + length, 0) !== wire.length) throw new Error('Not every byte was read');
  return inspection;
}

export async function inspect(pasted: Inspection | null) {
  if (pasted) return inspectionReport(pasted, { source: 'request' });
  const { settledAt, id } = await latestSettlement();
  const { slot, inspection } = await load(id, getFacilitator().rpc);
  return inspectionReport(inspection, { source: 'latest_settlement', slot, settledAt });
}

async function latestSettlement() {
  const feed = await readFeed();
  if (!feed.available) throw new Unavailable('feed_unavailable', 60);
  const latest = feed.items.find((item) => item.mode === NETWORK_EDGENET_PQ);
  if (!latest) throw new Unavailable('no_settlement', 60);
  return latest;
}

async function load(id: string, rpc: EdgenetRpc) {
  try {
    const found = await fetchTransaction(id, rpc);
    const inspection = found && inspectWhole(found.wire);
    if (inspection?.id === id) return { slot: found!.slot, inspection };
  } catch { /* Reported below, without the RPC server's words. */ }
  throw new Unavailable('edgenet_unavailable');
}

type Origin = { source: 'request' } | { source: 'latest_settlement'; slot: number; settledAt: string };

/** Every number is measured from this transaction. */
export function inspectionReport(it: Inspection, origin: Origin) {
  // The version byte, signer header, config mask, blockhash and counts come first in every transaction.
  const headerBytes = it.segments[5]?.offset ?? it.messageBytes;
  return {
    ...origin,
    transactionId: { algorithm: 'blake3', value: it.id },
    size: {
      totalBytes: it.total,
      limitBytes: it.limit,
      headroomBytes: it.limit - it.total,
      messageBytes: it.messageBytes,
      headerBytes,
      restOfMessageBytes: it.messageBytes - headerBytes,
      signatureBytes: it.signatureBytes,
    },
    signatures: {
      /** False if any is invalid, missing, or Ed25519, which isn't checked here. */
      allValid: it.signatures.length > 0 && it.signatures.every(({ state }) => state === 'valid'),
      ed25519Signers: it.ed25519Signers,
      signers: it.signatures.map(({ scheme, address, bytes, state }, i) => ({ role: i === 0 ? 'fee_payer' : 'signer', address, scheme, bytes, state })),
    },
    transfer: it.transfer,
    fields: it.segments.map(({ label, group, offset, length, value }) => ({ field: label, part: group, offset, bytes: length, value })),
  };
}
