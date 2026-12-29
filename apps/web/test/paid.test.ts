import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  agentFromKeypair, base58Encode, base64ToBytes, buildDualSignedPaymentMessage, bytesToBase64, bytesToHex, computeTransactionId, createPaymentPayload,
  bytesToUtf8, decodeHeaderJson, decryptPaidResponse, deriveMlDsa44Keypair, encodeHeaderJson, generateKemKeypair, HEADER_PAYMENT_REQUIRED, signTransactionV2Message, verifyDeliveryReceipt, type PaymentRequired,
} from '@pq402xyz/sdk';
import { GET as getSnapshot, POST as postSnapshot } from '@/app/api/v1/paid/solana-snapshot/route';
import { POST as postAudit } from '@/app/api/v1/paid/quantum-audit/route';
import { POST as postInspect } from '@/app/api/v1/paid/txv2-inspect/route';
import { curlFor, sampleInput, sdkFor } from '@/content/directory';
import type { Exposure } from '@/lib/exposure';
import { NATIVE_MINT } from '@/lib/paid';
import { auditReport } from '@/lib/paid-audit';
import { formatSol, paidEndpoints, quantumAudit, solanaSnapshot, txv2Inspect, type PaidEndpoint } from '@/lib/paid-endpoints';
import { feeStats, resetSnapshot } from '@/lib/paid-snapshot';
import { paidRateLimiter, resetRateLimiters } from '@/lib/rate-limit';

const seed = (n: number) => new Uint8Array(32).fill(n);
const agent = agentFromKeypair(deriveMlDsa44Keypair(seed(2)));
const routes = { 'quantum-audit': postAudit, 'txv2-inspect': postInspect, 'solana-snapshot': postSnapshot };
const SECRET = 'https://rpc.example/secret-key';

/** Only the network is stubbed. The facilitator checks and signs for real, and `sent` holds what it sent to Edgenet. */
let sent: string[] = [], mainnetUp = true, mainnetCalls = 0, blocks = 0, addresses = 0;
function answer(url: string, method: string): unknown {
  if (url.includes('edgenet')) {
    switch (method) {
      case 'getLatestBlockhash': return { value: { blockhash: base58Encode(seed((blocks += 1))), lastValidBlockHeight: 1 } };
      case 'getSignatureStatuses': return { value: [sent.length ? { slot: 1, confirmations: 1, err: null, confirmationStatus: 'confirmed' } : null] };
      case 'getBalance': return { value: 1e9 };
      case 'sendTransaction': return 'sent';
      case 'getHealth': return 'ok';
      case 'getSlot': return 7;
      case 'getVersion': return { 'solana-core': '5.0.0', 'feature-set': 1 };
    }
  }
  mainnetCalls += 1;
  if (!mainnetUp) throw new Error(`Could not reach ${SECRET}`);
  switch (method) {
    case 'getAccountInfo': return { value: { lamports: 2_500_000_000, owner: '1'.repeat(32), executable: false } };
    case 'getSignaturesForAddress': return [{ signature: 's', blockTime: 1_700_000_000 }];
    case 'getTransaction': return { transaction: { message: { accountKeys: [], header: { numRequiredSignatures: 1 } } } };
    case 'getEpochInfo': return { absoluteSlot: 1000, blockHeight: 900, epoch: 2, slotIndex: 108, slotsInEpoch: 432 };
    case 'getRecentPrioritizationFees': return [{ slot: 1, prioritizationFee: 0 }, { slot: 2, prioritizationFee: 9 }];
  }
  throw new Error(`Unexpected ${method}`);
}

const call = ({ id, path }: PaidEndpoint, body: object | string, ip = '203.0.113.1') =>
  routes[id](new Request(`https://pq402.com${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: typeof body === 'string' ? body : JSON.stringify(body) }));
async function payFor(endpoint: PaidEndpoint) {
  const required = (await (await call(endpoint, {})).json()) as PaymentRequired;
  const paymentPayload = await createPaymentPayload({ required, requirements: required.accepts[0]!, keys: { agent } });
  return { paymentPayload, id: computeTransactionId(base64ToBytes((paymentPayload.payload as { transaction: string }).transaction)) };
}
/** A new one each time, because lookups are cached. */
const newAddress = () => base58Encode(deriveMlDsa44Keypair(seed((addresses += 1) + 100)).publicKey.slice(0, 32));

const { message } = buildDualSignedPaymentMessage({ feePayer: agent.address, payer: agentFromKeypair(deriveMlDsa44Keypair(seed(3))).address, payTo: agent.address, lamports: 5n, recentBlockhash: seed(9) });
const wire = signTransactionV2Message(message, [agent, agentFromKeypair(deriveMlDsa44Keypair(seed(3)))]);

beforeEach(() => {
  resetRateLimiters(); resetSnapshot();
  sent = []; mainnetUp = true; mainnetCalls = 0;
  vi.stubGlobal('fetch', async (url: string | URL, init: RequestInit) => {
    const { method, params } = JSON.parse(String(init.body)) as { method: string; params: string[] };
    const result = answer(String(url), method);
    if (method === 'sendTransaction') sent.push(params[0]!);
    return Response.json({ jsonrpc: '2.0', id: 1, result });
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('every paid API', () => {
  it.each(paidEndpoints)('$id asks for its listed price, without a body', async (endpoint) => {
    const response = await routes[endpoint.id](new Request(`https://pq402.com${endpoint.path}`, { method: 'POST' }));
    expect(response.status).toBe(402);
    const required = decodeHeaderJson<PaymentRequired>(response.headers.get(HEADER_PAYMENT_REQUIRED)!);
    expect(required.accepts.map(({ amount, network, asset }) => [amount, network, asset])).toEqual([
      [endpoint.lamports, 'solana-edgenet-pq', 'SOL'], [endpoint.lamports, 'solana-edgenet-pq', NATIVE_MINT],
    ]);
    expect(await response.json()).toEqual(required);
    // Node.js refuses a response with more than 16 KB of headers, and Vercel adds some of its own.
    expect(response.headers.get(HEADER_PAYMENT_REQUIRED)!.length).toBeLessThan(9_000);
    expect(required.resource.url).toBe(`https://pq402.com${endpoint.path}`);
  });

  it('settles once, and gives the result with a valid receipt', async () => {
    const { paymentPayload, id } = await payFor(solanaSnapshot);
    const response = await call(solanaSnapshot, { paymentPayload });
    const body = await response.json();
    expect([response.status, body.ok, body.transaction, sent.length]).toEqual([200, true, id, 1]);
    expect(verifyDeliveryReceipt(body.receipt).valid).toBe(true);
    expect(body.receipt.fields.resource).toBe('https://pq402.com/api/v1/paid/solana-snapshot');
    const again = await call(solanaSnapshot, { paymentPayload });
    expect([again.status, (await again.json()).error, sent.length]).toEqual([402, 'transaction_replayed', 1]);
  });

  it('takes a payment for the offer that names SOL by its address', async () => {
    const required = (await (await call(solanaSnapshot, {})).json()) as PaymentRequired;
    const [first, second] = required.accepts;
    const paymentPayload = await createPaymentPayload({ required, requirements: { ...second!, extra: { ...first!.extra, ...second!.extra } }, keys: { agent } });
    expect(paymentPayload.accepted.asset).toBe(NATIVE_MINT);
    expect([(await call(solanaSnapshot, { paymentPayload })).status, sent.length]).toEqual([200, 1]);
  });

  it('refuses a very long resource URL without parsing it', async () => {
    const { paymentPayload } = await payFor(solanaSnapshot), { url } = paymentPayload.resource!;
    // Both name this API. Only their length differs.
    const send = (length: number) => call(solanaSnapshot, { paymentPayload: { ...paymentPayload, resource: { ...paymentPayload.resource!, url: `${url}?${'a'.repeat(length - url.length - 1)}` } } });
    const long = await send(2_049);
    expect([long.status, (await long.json()).error, sent.length]).toEqual([402, 'resource_mismatch', 0]);
    expect([(await send(2_048)).status, sent.length]).toEqual([200, 1]);
  });

  it('refuses a payment made out to another API, or too small for this one', async () => {
    const { paymentPayload } = await payFor(solanaSnapshot);
    const address = newAddress();
    const wrong = await call(quantumAudit, { paymentPayload, address });
    expect([wrong.status, (await wrong.json()).error]).toEqual([402, 'resource_mismatch']);
    const edited = { ...paymentPayload, resource: undefined, accepted: { ...paymentPayload.accepted, amount: quantumAudit.lamports } };
    const small = await call(quantumAudit, { paymentPayload: edited, address });
    const required = decodeHeaderJson<PaymentRequired>(small.headers.get(HEADER_PAYMENT_REQUIRED)!);
    expect([small.status, required.error, sent.length, mainnetCalls]).toEqual([402, 'insufficient_amount', 0, 0]);
  });

  it('refuses bad input before it takes a valid payment', async () => {
    const { paymentPayload } = await payFor(quantumAudit);
    const cases: [object, string][] = [
      [{}, 'address_required'], [{ address: 'nope' }, 'invalid_address'], [{ address: 7 }, 'invalid_address'], [{ address: '' }, 'invalid_address'],
      [{ address: null }, 'invalid_address'], [{ adress: newAddress() }, 'unknown_field'],
    ];
    for (const [input, error] of cases) {
      const response = await call(quantumAudit, { paymentPayload, ...input });
      expect([response.status, await response.json()]).toEqual([400, { ok: false, error, charged: false }]);
    }
    expect([sent.length, mainnetCalls]).toEqual([0, 0]);
  });

  it.each([quantumAudit, solanaSnapshot])('does not charge for $id when Mainnet is down, or leak why', async (endpoint) => {
    const { paymentPayload } = await payFor(endpoint);
    const input = sampleInput(endpoint, newAddress());
    mainnetUp = false;
    const response = await call(endpoint, { paymentPayload, ...input });
    expect([response.status, await response.json(), sent.length]).toEqual([503, { ok: false, error: 'mainnet_unavailable', charged: false }, 0]);
    expect(response.headers.get('retry-after')).toBe('15');
    // The same payment still works once Mainnet is back.
    mainnetUp = true;
    expect((await call(endpoint, { paymentPayload, ...input })).status).toBe(200);
    expect(sent.length).toBe(1);
  });

  it('refuses long bodies, bad JSON and a visitor over the limit', async () => {
    expect((await call(quantumAudit, { address: 'x'.repeat(66_000) })).status).toBe(413);
    for (const body of ['{', '[]', 'null', '"x"']) expect((await call(quantumAudit, body)).status).toBe(400);
    for (let i = 0; i < 30; i += 1) paidRateLimiter.check('203.0.113.9');
    expect((await call(quantumAudit, {}, '203.0.113.9')).status).toBe(429);
  });

  it('shows the price to GET', async () => {
    expect((await getSnapshot(new Request(`https://pq402.com${solanaSnapshot.path}`))).status).toBe(402);
  });
});

describe('encrypted answers', () => {
  const kem = generateKemKeypair();
  const send = ({ id, path }: PaidEndpoint, body: object, publicKey: string, headers: Record<string, string> = {}) =>
    routes[id](new Request(`https://pq402.com${path}`, { method: 'POST', headers: { 'x-pq402-kem-public-key': publicKey, ...headers }, body: JSON.stringify(body) }));

  it.each(paidEndpoints)('$id encrypts its result to the key, and binds it to the receipt', async (endpoint) => {
    const { paymentPayload, id } = await payFor(endpoint);
    const input = endpoint.id === 'txv2-inspect' ? { transaction: bytesToBase64(wire) } : sampleInput(endpoint, newAddress());
    const response = await send(endpoint, { paymentPayload, ...input }, bytesToBase64(kem.publicKey));
    const body = await response.json();
    expect([response.status, sent.length, body.ok, body.endpoint, body.transaction]).toEqual([200, 1, true, endpoint.id, id]);
    expect(Object.keys(body)).toEqual(['ok', 'endpoint', 'encrypted', 'transaction', 'network', 'receipt']);
    expect([verifyDeliveryReceipt(body.receipt).valid, body.receipt.fields.transaction, body.encrypted.receiptId]).toEqual([true, id, body.receipt.hash]);
    const opened = await decryptPaidResponse({ secretKey: kem.secretKey, receiptId: body.receipt.hash, envelope: body.encrypted });
    expect(Object.keys(JSON.parse(bytesToUtf8(opened))).length).toBeGreaterThan(2);
    await expect(decryptPaidResponse({ secretKey: generateKemKeypair().secretKey, receiptId: body.receipt.hash, envelope: body.encrypted })).rejects.toMatchObject({ code: 'decryption_failed' });
  });

  it('refuses a bad key without charging, and the payment still works afterwards', async () => {
    const { paymentPayload } = await payFor(solanaSnapshot);
    const outOfRange = kem.publicKey.slice();
    outOfRange.fill(0xff, 0, 3);
    for (const key of ['', 'nope', bytesToBase64(kem.publicKey.slice(1)), bytesToBase64(outOfRange), bytesToBase64(kem.secretKey)]) {
      const response = await send(solanaSnapshot, { paymentPayload }, key);
      expect([response.status, await response.json()]).toEqual([400, { ok: false, error: 'invalid_kem_public_key', charged: false }]);
    }
    expect([sent.length, mainnetCalls]).toEqual([0, 0]);
    expect((await send(solanaSnapshot, { paymentPayload }, bytesToBase64(kem.publicKey))).status).toBe(200);
    expect(sent.length).toBe(1);
  });

  it('works with the payment in a header too, and browsers may send the key', async () => {
    const { paymentPayload } = await payFor(solanaSnapshot);
    const response = await send(solanaSnapshot, {}, bytesToBase64(kem.publicKey), { 'payment-signature': encodeHeaderJson(paymentPayload) });
    expect([response.status, (await response.json()).encrypted.v]).toEqual([200, 'pq402-kem1']);
    expect(response.headers.get('access-control-allow-headers')).toContain('X-PQ402-KEM-Public-Key');
  });
});

describe('txv2-inspect', () => {
  it.each([['base64', bytesToBase64(wire)], ['hex', bytesToHex(wire)]])('measures a transaction in %s', async (_, transaction) => {
    const { paymentPayload } = await payFor(txv2Inspect);
    const { result } = await (await call(txv2Inspect, { paymentPayload, transaction })).json();
    expect(result.size).toEqual({ totalBytes: wire.length, limitBytes: 8192, headroomBytes: 8192 - wire.length, messageBytes: message.length, headerBytes: 42, restOfMessageBytes: message.length - 42, signatureBytes: wire.length - message.length });
    expect(result.signatures.allValid).toBe(true);
    expect(result.transactionId.value).toBe(computeTransactionId(wire));
    expect(result.fields.reduce((sum: number, field: { bytes: number }) => sum + field.bytes, 0)).toBe(wire.length);
  });

  it('reports a changed signature as invalid', async () => {
    const changed = wire.slice();
    changed[changed.length - 1]! ^= 1;
    const { paymentPayload } = await payFor(txv2Inspect);
    const { result } = await (await call(txv2Inspect, { paymentPayload, transaction: bytesToBase64(changed) })).json();
    expect([result.signatures.allValid, result.signatures.signers[1].state]).toEqual([false, 'invalid']);
  });

  it('charges nothing for a broken transaction, or when no settlement can be found', async () => {
    const { paymentPayload } = await payFor(txv2Inspect);
    for (const transaction of ['!!', 'abcd', bytesToBase64(wire.slice(0, 900)), bytesToBase64(new Uint8Array([...wire, 0]))]) {
      const response = await call(txv2Inspect, { paymentPayload, transaction });
      expect([response.status, (await response.json()).error]).toEqual([400, 'invalid_transaction']);
    }
    const none = await call(txv2Inspect, { paymentPayload });
    expect([none.status, (await none.json()).error, sent.length]).toEqual([503, 'feed_unavailable', 0]);
  });
});

describe('quantum-audit report', () => {
  const report = (over: Partial<Exposure>, history: object = {}) => auditReport({
    address: 'vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg', verdict: 'exposed', checkedAt: '2026-12-26T00:00:00.000Z',
    chain: { lamports: 0, kind: 'wallet', history: { transactions: 2, capped: false, signed: false, read: 2, oldestAt: '2026-01-01T00:00:00.000Z', newestAt: '2026-02-01T00:00:00.000Z', ...history } }, ...over,
  });
  it('calls a wallet that never signed exposed all the same', () => {
    const { exposure, activity } = report({});
    expect([exposure.publicKeyOnMainnet, activity.hasSigned, activity.firstSeenAt]).toEqual([true, false, '2026-01-01T00:00:00.000Z']);
  });
  it('gives no first date when the count is capped', () => {
    const { activity } = report({}, { capped: true, transactions: 1000 });
    expect([activity.firstSeenAt, activity.oldestCountedAt]).toEqual([null, '2026-01-01T00:00:00.000Z']);
    expect(activity.note).toContain('on or before');
  });
  it('never says that Mainnet migration is possible', () => {
    for (const verdict of ['exposed', 'unused', 'no_key', 'not_wallet'] as const) expect(report({ verdict }).readiness.mainnetMigrationAvailable).toBe(false);
  });
});

it('fee statistics count zeros and only report values that were seen', () => {
  const fees = [5, 0, 0, 100, 1, 2, 3, 0, 7, 9].map((prioritizationFee, i) => ({ slot: 50 - i, prioritizationFee }));
  expect(feeStats(fees)).toMatchObject({ sampledSlots: 10, firstSlot: 41, lastSlot: 50, zeroSlots: 3, median: 2, p90: 9, max: 100 });
});

it('one snapshot reading serves everyone for a few seconds', async () => {
  for (let i = 0; i < 3; i += 1) expect((await call(solanaSnapshot, { paymentPayload: (await payFor(solanaSnapshot)).paymentPayload })).status).toBeLessThan(403);
  expect(mainnetCalls).toBe(2);
});

it('the page, the price and the snippets agree', () => {
  expect(paidEndpoints.map(({ lamports }) => formatSol(lamports))).toEqual(['0.002', '0.001', '0.001']);
  expect([formatSol('0'), formatSol('1000000000'), formatSol('10000000000')]).toEqual(['0', '1', '10']);
  for (const endpoint of paidEndpoints) for (const text of [sdkFor(endpoint, sampleInput(endpoint)), curlFor(endpoint, sampleInput(endpoint))]) expect(text).toContain(`https://pq402.com${endpoint.path}`);
});
