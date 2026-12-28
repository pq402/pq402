// Checks the payment saved in payment.json, offline. Needs Node.js 20.19 or later and @pq402xyz/sdk.
//   node check.mjs                      checks the file next to this script
//   node check.mjs --change-one-byte    changes one byte first, so the checks must fail
import { readFileSync } from 'node:fs';
import * as pq402 from '@pq402xyz/sdk';

/**
 * Checks a saved payment without a network. `sdk` is @pq402xyz/sdk. A part that can't be read counts as failed.
 * pq402.com/proof runs this same code in the browser.
 */
export function checkPayment(record, sdk) {
  const checks = [];
  const check = (id, name, test) => {
    let ok = false;
    try { ok = test() === true; } catch { /* Unreadable, so not valid. */ }
    checks.push({ id, name, ok });
  };
  const read = (get) => { try { return get(); } catch { return undefined; } };
  const wire = read(() => sdk.base64ToBytes(record.transaction.wire));
  const parsed = read(() => sdk.parseTransactionV2(wire));
  const id = read(() => sdk.computeTransactionId(wire));
  const terms = read(() => JSON.parse(record.terms.body).accepts[0]);
  const url = read(() => JSON.parse(record.terms.body).resource.url);
  const answer = read(() => JSON.parse(record.answer.body));
  const buyer = read(() => sdk.base58Encode(parsed.addresses[1]));
  const listed = (index, role) => {
    const { publicKey, signature } = parsed.signatures[index];
    const entry = record.signatures.find((one) => one.role === role);
    return entry.publicKey === sdk.bytesToBase64(publicKey) && entry.signature === sdk.bytesToBase64(signature) && entry.address === sdk.base58Encode(parsed.addresses[index]);
  };

  check('buyer', 'The buyer’s ML-DSA-44 signature', () => sdk.verifyTypedSignature(parsed, 1) && listed(1, 'buyer'));
  check('fee-payer', 'The fee payer’s ML-DSA-44 signature', () => sdk.verifyTypedSignature(parsed, 0) && listed(0, 'fee payer'));
  check('signers', 'No other signature in the transaction', () => parsed.numRequiredSignatures === 2 && parsed.signatures.length === 2 && parsed.signatures.every(({ scheme }) => scheme === sdk.SCHEME_ML_DSA_44));
  check('id', 'The transaction ID, from its bytes', () => id === record.transaction.id);
  check('terms', 'The amount and recipient, against the 402 terms', () => terms.asset === sdk.ASSET_SOL && terms.network === sdk.NETWORK_EDGENET_PQ
    && terms.extra.recentBlockhash === sdk.base58Encode(parsed.lifetimeSpecifier)
    && sdk.isCanonicalPaymentMessage(parsed, { feePayer: sdk.base58Decode(terms.extra.feePayer), payer: parsed.addresses[1], payTo: sdk.base58Decode(terms.payTo), lamports: BigInt(terms.amount) }));
  check('receipt', 'PQ402’s ML-DSA-65 signature on the receipt', () => {
    const entry = record.signatures.find((one) => one.role === 'receipt');
    // Without other options this trusts one key: the published receipt key of PQ402, whose hash is in the SDK.
    return sdk.verifyReceipt(answer.receipt).valid && entry.publicKey === answer.receipt.publicKey && entry.signature === answer.receipt.signature;
  });
  check('receipt-payment', 'The receipt names this payment', () => {
    const { fields } = answer.receipt;
    return fields.transaction === id && fields.payer === buyer && sdk.verifyReceipt(answer.receipt, { network: terms.network, asset: terms.asset, payTo: terms.payTo, amount: terms.amount, resource: url }).valid;
  });
  check('saved', 'The saved network answers match', () => {
    const [status, transaction, , time, genesis] = record.rpc.map(({ body }) => JSON.parse(body).result);
    const { slot, blockTime } = record.transaction;
    return transaction.transaction[0] === record.transaction.wire && transaction.meta.err === null && status.value[0].err === null && status.value[0].confirmationStatus === 'finalized'
      && transaction.slot === slot && status.value[0].slot === slot && transaction.blockTime === blockTime && time === blockTime && genesis === record.network.genesisHash;
  });
  return checks;
}

/** A copy of the record in which one byte of the transaction differs: the lowest one of the amount, so 0.001 SOL becomes 0.001000001. */
export function changeOneByte(record, sdk) {
  const wire = sdk.base64ToBytes(record.transaction.wire);
  wire[sdk.parseTransactionV2(wire).message.length - 8] ^= 1;
  return { ...record, transaction: { ...record.transaction, wire: sdk.bytesToBase64(wire) } };
}

const saved = JSON.parse(readFileSync(new URL('payment.json', import.meta.url), 'utf8'));
const record = process.argv.includes('--change-one-byte') ? changeOneByte(saved, pq402) : saved;
const checks = checkPayment(record, pq402);
for (const { ok, name } of checks) console.log(`${ok ? 'valid    ' : 'NOT VALID'}  ${name}`);
const passed = checks.every(({ ok }) => ok);
console.log(passed ? `\nEvery check passed for ${record.transaction.id}` : '\nThis file doesn’t prove the payment.');
process.exitCode = passed ? 0 : 1;
