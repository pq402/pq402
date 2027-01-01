/**
 * Requests and answers for the API reference. Each one is what the real route sent back to tests/openapi.test.ts, or is copied from
 * openapi.json, with a few values made easier to read. test/docs-api.test.ts checks them all against the schemas.
 */
export type Call = {
  /** Names the tab when an operation has several calls. */
  name?: string; params?: Record<string, string>; query?: string; headers?: Record<string, string>; body?: unknown; status: number; answer: unknown;
};
/** `refused` is a typical refusal, with its status. */
export type Example = { calls: Call[]; refused?: [status: number, answer: unknown] };

/** Base64 of the right length for a key, a signature or a transaction. The page shows only its start. */
const base64 = (start: string, bytes: number) => `${start.padEnd(Math.ceil((bytes * 4) / 3), 'A')}${'='.repeat((3 - (bytes % 3)) % 3)}`;

const lineItems = [{ description: 'Report, PDF', quantity: 2, unitAmount: '1000000' }];
const facilitatorKey = base64('HjhlMOm46fD3nmAE9ntPbxHb', 1312);
const receiptPublicKey = base64('5hHaOD55xIfp9yi+z6sstRXd', 1952);
const facilitator = '9Bq1b5KSDK43XyZbLSVxnx5iFnSiRZmxW1SFQ7kqRmwv';
const payer = 'Cnbr6hE4vrzQ4qKEJvHpUERPiDBKDE1EfWBtG7yX6K7E';
const payTo = 'Gq2ZG2URrWhVFeWRua7PnRuipDytEXyh26VgCo7cBm46';
const merchantToken = 'pqm_exampleexampleexampleexampleexampleexamplee';
const extra = {
  asset: 'SOL', feePayer: facilitator, feePayerPublicKey: facilitatorKey, feePayerBump: 255,
  recentBlockhash: 'LbUiWL3xVV8hTFYBVdbTNrpDo41NKS6o3LHHuDzjfcY', transactionVersion: 2, signatureScheme: 'ml-dsa-44', receiptPublicKey,
};
const paymentLink = {
  id: 'pl_NWumEVMXR8EmzkrZ', kind: 'link', status: 'active', mode: 'product', merchantName: 'Example Shop', title: 'Report', description: null,
  network: 'solana-edgenet-pq', asset: 'SOL', payTo, lineItems, subtotal: '2000000', splits: null, invoiceNumber: null, acceptsPromoCodes: false,
  customerFields: {}, requireQavviCapsule: false, creditLifetimeSeconds: null, fulfillment: null, redirectUrl: null, successUrl: null,
  cancelUrl: null, createdAt: '2026-12-28T06:23:38.835Z', expiresAt: null, url: 'https://pq402.com/pay/pl_NWumEVMXR8EmzkrZ',
  endpoint: 'https://pq402.com/api/v1/pay/pl_NWumEVMXR8EmzkrZ', receiptId: null,
};
const session = {
  ...paymentLink, id: 'cs_1qiGiAxLSYoDafQV', kind: 'session', status: 'paid', createdAt: '2026-12-28T06:23:39.903Z',
  expiresAt: '2026-12-28T06:53:39.903Z', url: 'https://pq402.com/pay/cs_1qiGiAxLSYoDafQV',
  endpoint: 'https://pq402.com/api/v1/pay/cs_1qiGiAxLSYoDafQV', receiptId: 'c53bedbb1ed4ca78af152a316ba09a751ed4b815b47ac1a36da271a7f6b6c4fd',
};
const order = {
  v: 1, checkoutId: 'cs_1qiGiAxLSYoDafQV', mode: 'product', merchantName: 'Example Shop', title: 'Report', invoiceNumber: null, lineItems,
  subtotal: '2000000', discount: '0', total: '2000000', network: 'solana-edgenet-pq', asset: 'SOL', payTo, splits: null,
  customerCommitment: 'e25b25c1f61bcee89f1271e423fcbf3fd466574c15d09004939163dda6a9851f', creditSessionId: null,
};
const receipt = {
  fields: {
    mode: 'solana-edgenet-pq', network: 'solana-edgenet-pq', transaction: '35a8b6a4023c8625a151cfa311d3e283810feba6fa3d15c3937ffcb913157180', payer,
    payTo, amount: '2000000', asset: 'SOL', resource: 'https://pq402.com/api/v1/pay/cs_1qiGiAxLSYoDafQV', settledAt: '2026-12-28T06:23:41.105Z',
    order: '0201f403f46bc51f7ddafef4357509f820e54743896c85a82d55b480630242c9',
  },
  signature: base64('lePOB3YrBRV//bMuq9Iex82t', 3309), publicKey: receiptPublicKey,
  hash: 'c53bedbb1ed4ca78af152a316ba09a751ed4b815b47ac1a36da271a7f6b6c4fd',
};
const terms = {
  x402Version: 2, error: 'PAYMENT-SIGNATURE header is required',
  resource: { url: 'https://pq402.com/api/v1/pay/cs_1qiGiAxLSYoDafQV', description: 'Report', mimeType: 'application/json' },
  accepts: [
    {
      scheme: 'exact', network: 'solana-edgenet-pq', amount: '2000000', asset: 'SOL', payTo, maxTimeoutSeconds: 60,
      extra: {
        asset: 'SOL', feePayer: facilitator, feePayerPublicKey: facilitatorKey, feePayerBump: 255, transactionVersion: 2,
        signatureScheme: 'ml-dsa-44', receiptPublicKey, recentBlockhash: 'LbUiWL3xVV8hTFYBVdbTNrpDo41NKS6o3LHHuDzjfcY', lastValidBlockHeight: 675150,
        checkoutId: 'cs_1qiGiAxLSYoDafQV', order, orderExpiresAt: '2026-12-28T06:38:40.501Z',
        orderDigest: '0201f403f46bc51f7ddafef4357509f820e54743896c85a82d55b480630242c9',
      },
    },
  ],
};
const needsPayment = {
  x402Version: 2, error: 'PAYMENT-SIGNATURE header is required',
  resource: { url: 'https://pq402.com/api/v1/demo/protected', description: 'PQ402 Edgenet demo resource', mimeType: 'application/json' },
  accepts: [{ scheme: 'exact', network: 'solana-edgenet-pq', amount: '1000', asset: 'SOL', payTo: facilitator, maxTimeoutSeconds: 60, extra }],
};
const deposit = {
  x402Version: 2, error: 'PAYMENT-SIGNATURE header is required',
  resource: { url: 'https://pq402.com/api/v1/sessions/open', description: 'Deposit for a PQ402 agent session', mimeType: 'application/json' },
  accepts: [
    {
      scheme: 'exact', network: 'solana-edgenet-pq', amount: '1000000', asset: 'SOL', payTo: facilitator, maxTimeoutSeconds: 60,
      extra: {
        asset: 'SOL', feePayer: facilitator, feePayerPublicKey: facilitatorKey, feePayerBump: 255,
        recentBlockhash: 'LbUiWL3xVV8hTFYBVdbTNrpDo41NKS6o3LHHuDzjfcY', transactionVersion: 2, signatureScheme: 'ml-dsa-44', receiptPublicKey,
        session: {
          minCap: '1000000', maxCap: '10000000', maxLifetimeSeconds: 3600, refundWindowSeconds: 604800, minRefund: '5000',
          serverTime: '2026-12-28T06:22:35.486Z', endpoints: { 'edgenet/slot': '10000', 'txv2/size': '10000', 'mldsa44/address': '20000' },
        },
      },
    },
  ],
};
const lookup = {
  x402Version: 2, error: 'PAYMENT-SIGNATURE header is required',
  resource: {
    url: 'https://pq402.com/api/v1/agent-policy/execute?endpoint=edgenet/epoch', description: 'The current slot, block height and epoch progress.',
    mimeType: 'application/json',
  },
  accepts: [{ scheme: 'exact', network: 'solana-edgenet-pq', amount: '2000000', asset: 'SOL', payTo: facilitator, maxTimeoutSeconds: 60, extra }],
};
const opened = {
  id: '780b8b230a20e5b558f321b06a9eb33afa25f11fb57b813b9fb642538f605cc6', status: 'open', payer, facilitator, cap: '1000000', spent: '10000',
  remaining: '990000', nonce: 1, calls: 1, expiresAt: '2026-12-28T06:37:35.486Z', refundableUntil: '2027-01-04T06:37:35.486Z',
  depositTransaction: '419fc3c0d2f17eb4671e012c7873849cf8daceff224dc60c43cec7888b42c965',
};
const slot = { slot: 675454, blockHeight: 675000, epoch: 75, slotIndex: 454, slotsInEpoch: 9000, readAt: '2026-12-28T06:22:35.526Z', ageMs: 0 };
const payment = {
  x402Version: 2,
  paymentPayload: {
    x402Version: 2, resource: { url: 'https://shop.example/report' },
    accepted: {
      scheme: 'exact', network: 'solana-edgenet-pq', amount: '1000', asset: 'SOL', payTo: 'cGfHiC6Kgg3FpFZvgwGcswsCRtp4aBP2fzuXRQPizuN',
      maxTimeoutSeconds: 60,
    },
    payload: { mode: 'solana-edgenet-pq', transaction: base64('ggIAAQwAAAAFBQUFBQUFBQUF', 7664), payer, feePayer: facilitator },
  },
  paymentRequirements: {
    scheme: 'exact', network: 'solana-edgenet-pq', amount: '1000', asset: 'SOL', payTo: 'cGfHiC6Kgg3FpFZvgwGcswsCRtp4aBP2fzuXRQPizuN',
    maxTimeoutSeconds: 60,
  },
};
const voucher = {
  fields: {
    network: 'solana-edgenet-pq', sessionId: '780b8b230a20e5b558f321b06a9eb33afa25f11fb57b813b9fb642538f605cc6', facilitator, nonce: 1,
    amount: '10000', endpoint: 'edgenet/slot', requestHash: 'f3e157edfb4487c2bdc348f06563b6ab2f0fbe33acf9e2836269efc3f790e363',
  },
  signature: base64('kudfLTHJeXpmckQLyWWwmOXR', 3309),
};
const certificate = {
  fields: {
    type: 'PQ402 Delegation Certificate', version: 1, network: 'solana-edgenet-pq', ownerPublicKey: base64('t7GzyYnhmH44jt9a9pGIKGNd', 1952),
    agentPublicKey: base64('LgRCaJoIYjZfUHtYfR+ua98a', 1312), agentAddress: payer, maxPerRequest: '5000000', sessionCap: '10000000',
    scope: ['edgenet/epoch'], issuedAt: '2026-12-28T06:22:36.120Z', expiresAt: '2026-12-28T07:22:36.120Z', nonce: 'd5724f59bb0c78ec48f9322bbf9e0ac5',
  },
  signature: base64('7fvYzRejGx0cmvxL3r1xZrHt', 3309), id: '77e71a6a846abd1c5fe3f7868c2239c17f98801be1bcfa071cab8d94a13b90b7',
};

/** Keyed by method and path. */
const mainnetWallet = 'CktRuQ2mttgRGkXJtyksdKHjUdc2C4TgDzyB98oEzy8';
const auditResult = {
  address: 'CktRuQ2mttgRGkXJtyksdKHjUdc2C4TgDzyB98oEzy8', network: 'solana-mainnet', access: 'Read-only · No signature',
  checkedAt: '2026-12-28T06:22:35.284Z',
  exposure: {
    status: 'exposed', keyScheme: 'ed25519', publicKeyOnMainnet: true,
    meaning: 'This address is an Ed25519 public key, and Mainnet already shows it. That is a long-term risk, not a sign of compromise.',
    grade: { letter: 'B', rule: 'Key public, less than 0.01 SOL' },
  },
  account: { kind: 'wallet', lamports: '5', sol: '0.000000005' },
  activity: {
    transactions: 1, capped: false, firstSeenAt: '2026-09-21T14:13:20.000Z', oldestCountedAt: '2026-09-21T14:13:20.000Z',
    lastSeenAt: '2026-09-21T14:13:20.000Z', hasSigned: true, transactionsReadForSigning: 1,
    note: 'Every transaction the RPC server has for this address was counted, sent or received.',
  },
  readiness: {
    mainnetMigrationAvailable: false,
    thisAddress: [
      { id: 'public_key', state: 'attention', finding: 'The Ed25519 public key is on Mainnet, and that can’t be undone.' },
      { id: 'sol_at_stake', state: 'attention', finding: '0.000000005 SOL is held behind an exposed Ed25519 key.' },
      { id: 'last_activity', state: 'info', finding: 'The latest transaction was on 2026-09-21.' },
    ],
    generalGuidance: [
      'Mainnet transactions still need an Ed25519 signature. Some programs are testing post-quantum approvals. Be wary of anyone who offers a migration.',
      'List what this address controls. Tokens, stake accounts and program authorities aren’t part of this audit.',
      'Note who pays this address or has it saved. They will need a new address when a migration is possible.',
      'Try an ML-DSA-44 test wallet in your browser. It has no value and doesn’t protect a Mainnet wallet: https://pq402.com/wallet',
    ],
  },
};
const snapshotResult = {
  readAt: '2026-12-28T06:22:35.308Z', sharedForSeconds: 5,
  mainnet: {
    network: 'solana-mainnet', access: 'Read-only · No signature', commitment: 'confirmed', slot: 388908000, blockHeight: 367020118,
    epoch: { number: 900, slotIndex: 108000, slotsInEpoch: 432000, slotsRemaining: 324000, percentComplete: 25 },
    priorityFees: {
      unit: 'micro-lamports per compute unit',
      meaning: 'One value per slot, as getRecentPrioritizationFees reports it with no accounts named: the lowest priority fee that landed in the block. A typical transaction can pay more.',
      sampledSlots: 150, firstSlot: 388907851, lastSlot: 388908000, zerosIncluded: true, zeroSlots: 96, median: 0, p90: 5000, max: 120000,
    },
  },
  edgenet: { network: 'solana-edgenet', label: 'Solana Edgenet · Test SOL', health: 'ok', slot: 675454, solanaCore: '5.0.0-alpha.2' },
};
/** The same data for real money. Bridge Mode terms, payment and answer. */
function mainnetTool(path: string, title: string, description: string, price: string, result: object) {
  const url = `https://pq402.com/api/v1/paid/mainnet/${path}`, endpoint = path.split('?')[0]!, checkoutId = `paid-${endpoint}`;
  const orderOf = (asset: 'SOL') => ({
    v: 1, checkoutId, mode: 'product', merchantName: 'PQ402', title, invoiceNumber: null, lineItems: [{ description, quantity: 1, unitAmount: price }],
    subtotal: price, discount: '0', total: price, network: 'solana-mainnet-bridge', asset, payTo, splits: null, customerCommitment: null, creditSessionId: null,
  });
  const orderDigest = '7d0b7e6f4a1c93d25e88b6c0f3a49172d5e60b1f8c3a7294e6d1b05c8f2a3e47', authorizationHash = '1f6c2b9e8d3a47506c7e9f1b2d4a6c8e0f1a3b5c7d9e2f4a6b8c0d1e3f5a7b9c';
  const transaction = '5'.repeat(87);
  const offer = (asset: 'SOL') => ({
    scheme: 'exact', network: 'solana-mainnet-bridge', amount: price, asset, payTo, maxTimeoutSeconds: 300,
    extra: {
      notice: 'Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.',
      authorizationScheme: 'ml-dsa-65', transferScheme: 'ed25519', commitment: 'finalized', submit: 'server', receiptPublicKey, recentBlockhash: 'LbUiWL3xVV8hTFYBVdbTNrpDo41NKS6o3LHHuDzjfcY',
      lastValidBlockHeight: 367020268, checkoutId, order: orderOf(asset), orderDigest,
    },
  });
  const resource = { url, description: title, mimeType: 'application/json' }, authorizationKey = base64('Qm9iJ3MgTUwtRFNBLTY1IGtl', 1952), query = path.slice(endpoint.length + 1);
  const required = { x402Version: 2, error: 'PAYMENT-SIGNATURE header is required', resource, accepts: [offer('SOL')] };
  const get: Example = {
    calls: [{ name: 'Ask for the price', ...(query && { query }), status: 402, answer: required }, { name: 'Ask whether it is offered', query: 'status=1', status: 200, answer: { available: true, assets: ['SOL'] } }],
    refused: [503, { ok: false, error: 'mainnet_payments_unavailable', message: 'Mainnet payments aren’t available here right now.', charged: false }],
  };
  const post: Example = {
    calls: [
      {
        ...(query && { query }), headers: { 'PAYMENT-SIGNATURE': 'body' },
        body: {
          orderDigest,
          paymentPayload: {
            x402Version: 2, resource, accepted: offer('SOL'),
            payload: {
              mode: 'solana-mainnet-bridge', transaction, signedTransaction: base64('AcXbMZ0dXc7yYB6m', 420),
              authorization: {
                fields: { network: 'solana-mainnet-bridge', payerPublicKey: authorizationKey, payTo, amount: price, asset: 'SOL', resource: url, nonce: 'q83vEjRWeJCrze8SNFZ4kA==', expiresAt: '2026-12-28T06:32:35.284Z', order: orderDigest },
                signature: base64('T3duZXIgc2lnbmF0dXJl', 3309), publicKey: authorizationKey, hash: authorizationHash,
              },
            },
          },
        },
        status: 200,
        answer: {
          ok: true, endpoint, result, transaction, network: 'solana-mainnet-bridge', order: orderOf('SOL'),
          receipt: {
            fields: { mode: 'solana-mainnet-bridge', network: 'solana-mainnet-bridge', transaction, payer: mainnetWallet, payTo, amount: price, asset: 'SOL', resource: url, settledAt: '2026-12-28T06:22:51.120Z', authorizationHash, order: orderDigest },
            signature: base64('UmVjZWlwdCBzaWduYXR1cmU', 3309), publicKey: receiptPublicKey, hash: 'b2a94f0c7d61e835f29a4c0b8e7d3165a0f9c2e4b6d8130a5c7e9f1b3d5a7c90',
          },
          repeated: false,
        },
      },
    ],
    refused: [402, { ok: false, error: 'insufficient_funds', message: 'The paying wallet doesn’t hold enough, so nothing was sent.', charged: false }],
  };
  return { get, post };
}
const mainnetAudit = mainnetTool(`quantum-audit?address=${mainnetWallet}`, 'Wallet audit', `Wallet audit of ${mainnetWallet}`, '200000', auditResult);
const mainnetSnapshot = mainnetTool('solana-snapshot', 'Solana snapshot', 'Solana snapshot', '100000', snapshotResult);

/** What the free MCP server answered on 31 December 2026. */
const checkedWallet = {
  address: 'vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg', verdict: 'exposed',
  chain: { lamports: 40699364, kind: 'wallet', history: { transactions: 1000, capped: true, signed: true, read: 5, oldestAt: '2021-02-24T21:13:06.000Z', newestAt: '2026-12-19T20:02:10.000Z' } },
  backupKey: 'not_open', checkedAt: '2027-01-01T02:14:45.783Z',
};

export const examples: Record<string, Example> = {
  'GET /status': {
    calls: [
      {
        status: 200,
        answer: {
          ok: true, origin: 'https://pq402.com', apiBase: 'https://pq402.com/api/v1', cluster: 'edgenet', rpcUrl: 'https://edgenet.solana.com',
          health: 'ok', solanaCore: '5.0.0-alpha.2', featureSet: 1495167912, slot: 677769,
          facilitator: {
            address: 'DNQojCoh8EgXcxag2zNs3t7Ez6BcbE33ZEUbAe7L6qKV', publicKey: base64('oe1Y7SjVccz1hLojWpUlSXYh', 1312), bump: 255,
            balanceLamports: '999258000', ephemeralKeys: false,
          },
          receiptPublicKey: base64('WzdrncrxH5tWTCE5uijAZLwj', 1952), payTo: 'DNQojCoh8EgXcxag2zNs3t7Ez6BcbE33ZEUbAe7L6qKV',
          modes: ['solana-edgenet-pq'], uptimeSeconds: 557, startedAt: '2026-12-25T03:23:47.643Z', replayProtection: { store: 'redis', ready: true },
        },
      },
    ],
  },
  'GET /supported': {
    calls: [
      {
        status: 200,
        answer: {
          x402Version: 2, origin: 'https://pq402.com', apiBase: 'https://pq402.com/api/v1',
          kinds: [
            {
              x402Version: 2, scheme: 'exact', network: 'solana-edgenet-pq',
              extra: {
                asset: 'SOL', transactionVersion: 2, signatureScheme: 'ml-dsa-44', feePayer: 'DNQojCoh8EgXcxag2zNs3t7Ez6BcbE33ZEUbAe7L6qKV',
                payTo: 'DNQojCoh8EgXcxag2zNs3t7Ez6BcbE33ZEUbAe7L6qKV', maxTransactionBytes: 8192,
              },
            },
          ],
          extensions: [],
          signers: { 'solana-edgenet-pq': ['DNQojCoh8EgXcxag2zNs3t7Ez6BcbE33ZEUbAe7L6qKV'] },
        },
      },
    ],
  },
  'POST /verify': {
    calls: [
      {
        body: payment, status: 200,
        answer: { isValid: true, payer, extra: { transactionId: '0384a0017eb4f182688b938db066ce10abcfda830f5d2c58c725bf95d569a0f5', feeLamports: '10000' } },
      },
    ],
    refused: [400, { isValid: false, invalidReason: 'insufficient_amount', payer }],
  },
  'POST /settle': {
    calls: [
      {
        body: payment, status: 200,
        answer: {
          success: true, payer, transaction: '0384a0017eb4f182688b938db066ce10abcfda830f5d2c58c725bf95d569a0f5', network: 'solana-edgenet-pq',
          amount: '1000',
          receipt: {
            fields: {
              mode: 'solana-edgenet-pq', network: 'solana-edgenet-pq',
              transaction: '0384a0017eb4f182688b938db066ce10abcfda830f5d2c58c725bf95d569a0f5', payer,
              payTo: 'cGfHiC6Kgg3FpFZvgwGcswsCRtp4aBP2fzuXRQPizuN', amount: '1000', asset: 'SOL', resource: 'https://shop.example/report',
              settledAt: '2026-12-23T21:40:00.000Z',
            },
            signature: base64('AoaHFv+Ov4bvb9k8Txtc1G+1', 3309), publicKey: receiptPublicKey,
            hash: '0fb9c5d48001a928c050ff840312df1cb010de3dd1d20ab4bc031c5991bd19f7',
          },
          indexKey: '55cg6zao6snjmvU5y5jQu43DFPAZe2dsLFZjCaHwFNPfdWE3tvBS4Bo4SBFZvEYY3jbSmbNeWesYd7UXLanNXnW',
        },
      },
    ],
    refused: [
      400,
      {
        success: false, errorReason: 'transaction_replayed', payer, transaction: '0384a0017eb4f182688b938db066ce10abcfda830f5d2c58c725bf95d569a0f5',
        network: 'solana-edgenet-pq',
      },
    ],
  },
  'POST /settle/recover': {
    calls: [
      {
        body: payment, status: 200,
        answer: {
          recovered: true, reissued: false,
          receipt: {
            fields: {
              mode: 'solana-edgenet-pq', network: 'solana-edgenet-pq',
              transaction: '0384a0017eb4f182688b938db066ce10abcfda830f5d2c58c725bf95d569a0f5', payer,
              payTo: 'cGfHiC6Kgg3FpFZvgwGcswsCRtp4aBP2fzuXRQPizuN', amount: '1000', asset: 'SOL', resource: 'https://shop.example/report',
              settledAt: '2026-12-23T21:40:00.000Z',
            },
            signature: base64('AoaHFv+Ov4bvb9k8Txtc1G+1', 3309), publicKey: receiptPublicKey,
            hash: '0fb9c5d48001a928c050ff840312df1cb010de3dd1d20ab4bc031c5991bd19f7',
          },
          transaction: '0384a0017eb4f182688b938db066ce10abcfda830f5d2c58c725bf95d569a0f5', network: 'solana-edgenet-pq',
        },
      },
    ],
    refused: [
      404,
      {
        recovered: false, errorReason: 'receipt_not_found', transaction: '0384a0017eb4f182688b938db066ce10abcfda830f5d2c58c725bf95d569a0f5',
        network: 'solana-edgenet-pq',
      },
    ],
  },
  'GET /feed': {
    calls: [
      {
        status: 200,
        answer: {
          ok: true, available: true, count: 1,
          items: [
            {
              id: '0384a0017eb4f182688b938db066ce10abcfda830f5d2c58c725bf95d569a0f5', mode: 'solana-edgenet-pq', scheme: 'ML-DSA-44 · TxV2 0x82',
              bytes: 7664, asset: 'SOL', link: '/inspector?tx=0384a0017eb4f182688b938db066ce10abcfda830f5d2c58c725bf95d569a0f5',
              settledAt: '2026-12-28T06:22:36.714Z',
            },
          ],
        },
      },
    ],
  },
  'GET /discovery/resources': {
    calls: [
      {
        query: 'network=solana-edgenet-pq&limit=1', status: 200,
        answer: {
          x402Version: 2,
          items: [
            {
              resource: 'https://pq402.com/api/v1/demo/protected', type: 'http', x402Version: 2,
              accepts: [
                {
                  scheme: 'exact', network: 'solana-edgenet-pq', amount: '1000', asset: 'SOL', payTo: 'DNQojCoh8EgXcxag2zNs3t7Ez6BcbE33ZEUbAe7L6qKV',
                  maxTimeoutSeconds: 60,
                  extra: { asset: 'SOL', feePayer: 'DNQojCoh8EgXcxag2zNs3t7Ez6BcbE33ZEUbAe7L6qKV', transactionVersion: 2, signatureScheme: 'ml-dsa-44' },
                },
              ],
              lastUpdated: '2026-12-25T00:00:00.000Z',
              extensions: {
                pq402: {
                  description: 'PQ402 Edgenet demo resource', facilitatorUrl: 'https://pq402.com/api/v1', methods: { price: 'GET', pay: 'POST' },
                  testnet: true, receiptScheme: 'ml-dsa-65', docs: 'https://pq402.com/docs#agents',
                },
              },
            },
          ],
          pagination: { limit: 1, offset: 0, total: 1 },
          facilitator: {
            url: 'https://pq402.com/api/v1',
            kinds: [
              {
                x402Version: 2, scheme: 'exact', network: 'solana-edgenet-pq',
                extra: {
                  asset: 'SOL', transactionVersion: 2, signatureScheme: 'ml-dsa-44', feePayer: 'DNQojCoh8EgXcxag2zNs3t7Ez6BcbE33ZEUbAe7L6qKV',
                  payTo: 'DNQojCoh8EgXcxag2zNs3t7Ez6BcbE33ZEUbAe7L6qKV', maxTransactionBytes: 8192,
                },
              },
            ],
          },
        },
      },
    ],
  },
  'POST /pay/links': {
    calls: [
      {
        body: { mode: 'product', merchantName: 'Example Shop', title: 'Report', network: 'solana-edgenet-pq', asset: 'SOL', payTo, lineItems },
        status: 201,
        answer: {
          ok: true, link: paymentLink, merchantToken, url: 'https://pq402.com/pay/pl_NWumEVMXR8EmzkrZ',
          endpoint: 'https://pq402.com/api/v1/pay/pl_NWumEVMXR8EmzkrZ',
        },
      },
    ],
    refused: [400, { ok: false, error: 'invalid_payTo', message: 'payTo must be a Solana address.', charged: false }],
  },
  'GET /pay/links/{id}': { calls: [{ params: { id: 'pl_NWumEVMXR8EmzkrZ' }, status: 200, answer: { ok: true, link: paymentLink } }] },
  'POST /pay/links/{id}': {
    calls: [
      {
        params: { id: 'pl_NWumEVMXR8EmzkrZ' }, headers: { Authorization: 'Bearer $PQ402_MERCHANT_TOKEN' }, body: { status: 'paused' }, status: 200,
        answer: { ok: true, link: { ...paymentLink, status: 'paused' } },
      },
    ],
    refused: [
      409,
      {
        ok: false, error: 'fulfillment_not_configured',
        message: 'This checkout was made without instant access, or it was removed. Create a new one.', charged: false,
      },
    ],
  },
  'POST /checkout/sessions': {
    calls: [
      {
        headers: { Authorization: 'Bearer $PQ402_MERCHANT_TOKEN', 'Idempotency-Key': 'order-A-1' },
        body: {
          mode: 'product', merchantName: 'Example Shop', title: 'Report', network: 'solana-edgenet-pq', asset: 'SOL', payTo, lineItems,
          orderId: 'A-1',
        },
        status: 201,
        answer: {
          ok: true, session: { ...session, status: 'open', receiptId: null }, url: 'https://pq402.com/pay/cs_1qiGiAxLSYoDafQV',
          endpoint: 'https://pq402.com/api/v1/pay/cs_1qiGiAxLSYoDafQV',
        },
      },
    ],
    refused: [409, { ok: false, error: 'order_already_paid', message: 'This order is already paid.', charged: false }],
  },
  'GET /checkout/sessions/{id}': {
    calls: [
      {
        params: { id: 'cs_1qiGiAxLSYoDafQV' }, headers: { Authorization: 'Bearer $PQ402_MERCHANT_TOKEN' }, status: 200,
        answer: { ok: true, session, orderId: 'A-1' },
      },
    ],
  },
  'POST /checkout/sessions/{id}': {
    calls: [
      {
        params: { id: 'cs_3wU6yBd1fSJx7cTD' }, headers: { Authorization: 'Bearer $PQ402_MERCHANT_TOKEN' },
        body: { fulfillment: { kind: 'url', value: 'https://files.example.com/a', label: 'New' } }, status: 200,
        answer: {
          ok: true,
          session: {
            ...paymentLink, id: 'cs_3wU6yBd1fSJx7cTD', kind: 'session', status: 'open', fulfillment: { kind: 'url', label: 'New' },
            createdAt: '2026-12-28T06:23:50.469Z', expiresAt: '2026-12-28T06:53:50.469Z', url: 'https://pq402.com/pay/cs_3wU6yBd1fSJx7cTD',
            endpoint: 'https://pq402.com/api/v1/pay/cs_3wU6yBd1fSJx7cTD',
          },
        },
      },
    ],
    refused: [
      409,
      {
        ok: false, error: 'fulfillment_not_configured',
        message: 'This checkout was made without instant access, or it was removed. Create a new one.', charged: false,
      },
    ],
  },
  'GET /pay/{id}': {
    calls: [{ params: { id: 'cs_1qiGiAxLSYoDafQV' }, status: 402, answer: terms }],
    refused: [410, { ok: false, error: 'checkout_expired', message: 'This checkout has expired.', charged: false }],
  },
  'POST /pay/{id}': {
    calls: [
      { name: 'Ask for the terms', params: { id: 'cs_1qiGiAxLSYoDafQV' }, body: {}, status: 402, answer: terms },
      {
        name: 'Pay', params: { id: 'cs_1qiGiAxLSYoDafQV' }, headers: { 'PAYMENT-SIGNATURE': 'body' },
        body: {
          orderDigest: '0201f403f46bc51f7ddafef4357509f820e54743896c85a82d55b480630242c9',
          paymentPayload: {
            x402Version: 2,
            resource: { url: 'https://pq402.com/api/v1/pay/cs_1qiGiAxLSYoDafQV', description: 'Report', mimeType: 'application/json' },
            accepted: {
              scheme: 'exact', network: 'solana-edgenet-pq', amount: '2000000', asset: 'SOL', payTo, maxTimeoutSeconds: 60,
              extra: {
                asset: 'SOL', feePayer: facilitator, feePayerPublicKey: facilitatorKey, feePayerBump: 255, transactionVersion: 2,
                signatureScheme: 'ml-dsa-44', receiptPublicKey, recentBlockhash: 'LbUiWL3xVV8hTFYBVdbTNrpDo41NKS6o3LHHuDzjfcY',
                lastValidBlockHeight: 675150, checkoutId: 'cs_1qiGiAxLSYoDafQV', order, orderExpiresAt: '2026-12-28T06:38:40.501Z',
                orderDigest: '0201f403f46bc51f7ddafef4357509f820e54743896c85a82d55b480630242c9',
              },
            },
            payload: { mode: 'solana-edgenet-pq', transaction: base64('ggIAAQwAAAAFBQUFBQUFBQUF', 7664), payer, feePayer: facilitator },
          },
        },
        status: 200,
        answer: { ok: true, id: 'c53bedbb1ed4ca78af152a316ba09a751ed4b815b47ac1a36da271a7f6b6c4fd', order, receipt, repeated: false },
      },
    ],
  },
  'POST /pay/{id}/qr': {
    calls: [
      {
        params: { id: 'cs_QT9TDSCzQLQFMz9u' },
        body: {
          orderDigest: 'bead8a5c7835b8853fe3c0966ef4f898b333e03e32795c7fcf071822df026d57',
          authorization: {
            fields: {
              network: 'solana-mainnet-bridge', payerPublicKey: base64('qvczqwEveZxVRIFSu61dmNvC', 1952), payTo, amount: '2000000', asset: 'USDC',
              resource: 'https://pq402.com/api/v1/pay/cs_QT9TDSCzQLQFMz9u', nonce: '01010101010101010101010101010101',
              expiresAt: '2026-12-28T06:33:49.348Z', order: 'bead8a5c7835b8853fe3c0966ef4f898b333e03e32795c7fcf071822df026d57',
            },
            signature: base64('k6oPDNvQfz4foCNR2Ap8I0a0', 3309), publicKey: base64('qvczqwEveZxVRIFSu61dmNvC', 1952),
            hash: '39b3cff91798f5f9fb4ff9fb666717ed9cad4fb42346e7716f21178ce2486864',
          },
        },
        status: 201,
        answer: {
          ok: true, attemptId: 'qa_KboL8oU99VCa46zN', url: 'solana:https%3A%2F%2Fpq402.com%2Fapi%2Fv1%2Fpay%2Fqr%2Fqa_KboL8oU99VCa46zN',
          expiresAt: '2026-12-28T06:33:49.348Z',
        },
      },
    ],
    refused: [409, { ok: false, error: 'order_already_paid', message: 'This order is already paid.', charged: false }],
  },
  'GET /pay/qr/{attemptId}': {
    calls: [{ params: { attemptId: 'qa_KboL8oU99VCa46zN' }, status: 200, answer: { label: 'Example Shop', icon: 'https://pq402.com/icons/icon-512.png' } }],
  },
  'POST /pay/qr/{attemptId}': {
    calls: [
      {
        params: { attemptId: 'qa_KboL8oU99VCa46zN' }, body: { account: '2btLJAAb1S3x6hZYdVyAePjqtQYi2ZBSRGy4569RZu8h' }, status: 200,
        answer: { transaction: base64('AQAAAAAAAAAAAAAAAAAAAAAA', 469), message: 'Example Shop: Report' },
      },
    ],
    refused: [410, { ok: false, error: 'qr_expired', message: 'This QR code has expired. Show a new one.', charged: false }],
  },
  'GET /pay/qr/{attemptId}/status': {
    calls: [
      {
        params: { attemptId: 'qa_KboL8oU99VCa46zN' }, status: 200,
        answer: { ok: true, state: 'paid', receiptId: '2e2874c2eae4710909e8db2af5c5d75725bc33895486bb162b5f6467b39af53f' },
      },
    ],
  },
  'GET /pay/receipts/{receiptId}': {
    calls: [
      {
        params: { receiptId: 'c53bedbb1ed4ca78af152a316ba09a751ed4b815b47ac1a36da271a7f6b6c4fd' }, status: 200,
        answer: { ok: true, id: 'c53bedbb1ed4ca78af152a316ba09a751ed4b815b47ac1a36da271a7f6b6c4fd', order, receipt },
      },
    ],
    refused: [404, { ok: false, error: 'receipt_not_found', message: 'There is no such receipt.', charged: false }],
  },
  'GET /pay/receipts/{receiptId}/fulfillment': {
    calls: [
      {
        params: { receiptId: '4b3e8701dda4fcf19af3c4473c9971d84bcaefc4dbe62520ba8fe84d88ae9897' }, status: 200,
        answer: {
          ok: true, id: '4b3e8701dda4fcf19af3c4473c9971d84bcaefc4dbe62520ba8fe84d88ae9897',
          envelope: {
            v: 'pq402-kem1', receiptId: '4b3e8701dda4fcf19af3c4473c9971d84bcaefc4dbe62520ba8fe84d88ae9897',
            kemCiphertext: base64('FWkmZqMKRIPsFYghUdHILLHP', 1088), iv: '5UuKuLO5PT04UF8I', ciphertext: base64('/CF6ihG3C//Nc+MddfUef0S6', 1040),
          },
        },
      },
    ],
    refused: [404, { ok: false, error: 'fulfillment_not_found', message: 'There is no payment with this receipt ID that unlocked anything.', charged: false }],
  },
  'GET /pay/dashboard': {
    calls: [
      {
        name: 'Your account', headers: { Authorization: 'Bearer $PQ402_MERCHANT_TOKEN' }, status: 200,
        answer: {
          ok: true, view: 'merchant', links: [{ ...paymentLink, paidCount: 0, webhook: false }],
          sessions: [{ ...session, webhook: false, orderId: 'A-1' }],
          payments: [
            {
              id: 'c53bedbb1ed4ca78af152a316ba09a751ed4b815b47ac1a36da271a7f6b6c4fd', checkoutId: 'cs_1qiGiAxLSYoDafQV',
              settledAt: '2026-12-28T06:23:41.105Z', amount: '2000000', asset: 'SOL', network: 'solana-edgenet-pq', payer,
              transaction: '35a8b6a4023c8625a151cfa311d3e283810feba6fa3d15c3937ffcb913157180', orderId: 'A-1', customer: null, duplicate: false,
              webhook: null, credit: null,
            },
          ],
          nextCursor: null,
        },
      },
      {
        name: 'A wallet', query: 'wallet=Gq2ZG2URrWhVFeWRua7PnRuipDytEXyh26VgCo7cBm46', status: 200,
        answer: {
          ok: true, view: 'public',
          links: [
            {
              id: 'pl_NWumEVMXR8EmzkrZ', title: 'Report', mode: 'product', status: 'active', asset: 'SOL', network: 'solana-edgenet-pq',
              subtotal: '2000000',
            },
          ],
          payments: [
            {
              amount: '2000000', asset: 'SOL', network: 'solana-edgenet-pq', payer,
              transaction: '35a8b6a4023c8625a151cfa311d3e283810feba6fa3d15c3937ffcb913157180', settledAt: '2026-12-28T06:23:41.105Z',
            },
          ],
          nextCursor: null,
        },
      },
    ],
  },
  'POST /pay/webhooks/test': {
    calls: [
      {
        headers: { Authorization: 'Bearer $PQ402_MERCHANT_TOKEN' }, body: { checkoutId: 'pl_GhmaRCyLjVeiDXiD' }, status: 200,
        answer: {
          ok: true, eventId: 'evt_test_435c033b-4a4e-46be-8ef7-87fc3e620630', httpStatus: 204, latencyMs: 142, problem: null,
          request: {
            url: 'https://shop.example/hook',
            headers: {
              'content-type': 'application/json', 'user-agent': 'PQ402-Webhook/1',
              'PQ402-WEBHOOK-ID': 'evt_test_435c033b-4a4e-46be-8ef7-87fc3e620630', 'PQ402-WEBHOOK-TIMESTAMP': '1798439023',
              'PQ402-WEBHOOK-SIGNATURE': `v1=${base64('UU5zY905CVDvBzgb3rZxeSi3', 3309)}`,
              'X-PQ402-Signature': `v1=${base64('qj2dHOALk+G3vpeQmDseLQR9', 3309)}`, 'X-PQ402-Key-Id': '3b60f03fbc3c4e40427bc377a43ab012',
              'X-PQ402-Timestamp': '1798439023',
            },
            body: '{"id":"evt_test_435c033b-4a4e-46be-8ef7-87fc3e620630","type":"webhook.test","createdAt":"2026-12-28T06:23:43.344Z","data":{"checkoutId":"pl_GhmaRCyLjVeiDXiD"},"eventId":"evt_test_435c033b-4a4e-46be-8ef7-87fc3e620630","checkoutId":"pl_GhmaRCyLjVeiDXiD","timestamp":"2026-12-28T06:23:43.344Z"}',
          },
        },
      },
    ],
    refused: [409, { ok: false, error: 'webhook_not_configured', message: 'This checkout has no webhook.', charged: false }],
  },
  'POST /pay/webhooks/retry': {
    calls: [
      {
        headers: { Authorization: 'Bearer $PQ402_MERCHANT_TOKEN' },
        body: { paymentId: 'e9d9892f4fac7831889c44fd2d2940358171e028a81cd056c0c96bdbe3adde59' }, status: 200,
        answer: {
          ok: true,
          webhook: {
            eventId: 'evt_e9d9892f4fac7831889c44fd2d2940358171e028', status: 'delivered', httpStatus: 204, latencyMs: 142, attempts: 2,
            lastAttemptAt: '2026-12-28T06:23:43.398Z', problem: null,
          },
        },
      },
    ],
    refused: [404, { ok: false, error: 'payment_not_found', message: 'This account has no such payment.', charged: false }],
  },
  'GET /demo/protected': { calls: [{ status: 402, answer: needsPayment }] },
  'POST /demo/protected': {
    calls: [
      {
        headers: { 'PAYMENT-SIGNATURE': 'body' },
        body: {
          paymentPayload: {
            x402Version: 2,
            resource: { url: 'https://pq402.com/api/v1/demo/protected', description: 'PQ402 Edgenet demo resource', mimeType: 'application/json' },
            accepted: { scheme: 'exact', network: 'solana-edgenet-pq', amount: '1000', asset: 'SOL', payTo: facilitator, maxTimeoutSeconds: 60, extra },
            payload: { mode: 'solana-edgenet-pq', transaction: base64('ggIAAQwAAAAFBQUFBQUFBQUF', 7632), payer, feePayer: facilitator },
          },
        },
        status: 200,
        answer: {
          ok: true, resource: 'pq402-demo', message: 'Payment accepted. This is the PQ402 Edgenet demo resource.',
          transaction: '0394e583e821b82502eed80d47d37d49e793c8688455239ac29f1ef760b3a061', network: 'solana-edgenet-pq',
          receipt: {
            fields: {
              mode: 'solana-edgenet-pq', network: 'solana-edgenet-pq',
              transaction: '0394e583e821b82502eed80d47d37d49e793c8688455239ac29f1ef760b3a061', payer, payTo: facilitator, amount: '1000',
              asset: 'SOL', resource: 'https://pq402.com/api/v1/demo/protected', settledAt: '2026-12-28T06:22:35.157Z',
            },
            signature: base64('Oi0ZUFpnKLU2cZ5HrP0nk+xQ', 3309), publicKey: receiptPublicKey,
            hash: '44111271f5555deb10defefebdf4f4093bcb6b827a3f6edb4b9c2556bf99c47c',
          },
        },
      },
    ],
    refused: [
      402,
      {
        x402Version: 2, error: 'transaction_replayed',
        resource: { url: 'https://pq402.com/api/v1/demo/protected', description: 'PQ402 Edgenet demo resource', mimeType: 'application/json' },
        accepts: [{ scheme: 'exact', network: 'solana-edgenet-pq', amount: '1000', asset: 'SOL', payTo: facilitator, maxTimeoutSeconds: 60, extra }],
      },
    ],
  },
  'POST /demo/faucet': {
    calls: [
      {
        body: { address: 'AbTTdKwHfXn6qmxVcesUk3g8pyeo3TZsu7zP4wVKyQ9h', lamports: 1000000000 }, status: 200,
        answer: {
          signature: '5E6wAgNDQTahhmcKc7ECjAwwPBSU8f8fN2APQSbYpYUWUF9hmjNjGcobxmpB5Eje9a4A1dyqo2SmMTCheE8MC1ga',
          address: 'AbTTdKwHfXn6qmxVcesUk3g8pyeo3TZsu7zP4wVKyQ9h', lamports: 1000000000,
        },
      },
    ],
    refused: [400, { error: 'invalid_address', message: 'address must be 32 bytes in base58' }],
  },
  'GET /paid/quantum-audit': {
    calls: [
      {
        status: 402,
        answer: {
          x402Version: 2, error: 'PAYMENT-SIGNATURE header is required',
          resource: { url: 'https://pq402.com/api/v1/paid/quantum-audit', description: 'Quantum exposure audit', mimeType: 'application/json' },
          accepts: [
            { scheme: 'exact', network: 'solana-edgenet-pq', amount: '2000000', asset: 'SOL', payTo: facilitator, maxTimeoutSeconds: 60, extra },
            {
              scheme: 'exact', network: 'solana-edgenet-pq', amount: '2000000', asset: 'So11111111111111111111111111111111111111112',
              payTo: facilitator, maxTimeoutSeconds: 60,
              extra: {
                asset: 'SOL', sameAs: 0, feePayer: facilitator, feePayerBump: 255, recentBlockhash: 'LbUiWL3xVV8hTFYBVdbTNrpDo41NKS6o3LHHuDzjfcY',
                transactionVersion: 2, signatureScheme: 'ml-dsa-44',
              },
            },
          ],
        },
      },
    ],
  },
  'POST /paid/quantum-audit': {
    calls: [
      {
        headers: { 'PAYMENT-SIGNATURE': 'body' },
        body: {
          paymentPayload: {
            x402Version: 2,
            resource: { url: 'https://pq402.com/api/v1/paid/quantum-audit', description: 'Quantum exposure audit', mimeType: 'application/json' },
            accepted: { scheme: 'exact', network: 'solana-edgenet-pq', amount: '2000000', asset: 'SOL', payTo: facilitator, maxTimeoutSeconds: 60, extra },
            payload: { mode: 'solana-edgenet-pq', transaction: base64('ggIAAQwAAAAFBQUFBQUFBQUF', 7632), payer, feePayer: facilitator },
          },
          address: 'CktRuQ2mttgRGkXJtyksdKHjUdc2C4TgDzyB98oEzy8',
        },
        status: 200,
        answer: {
          ok: true, endpoint: 'quantum-audit',
          result: auditResult,
          transaction: 'c3add6175e482358cf695b31d95b7c3cf4383b24b5c975d0026b5003f7c0a1f9', network: 'solana-edgenet-pq',
          receipt: {
            fields: {
              mode: 'solana-edgenet-pq', network: 'solana-edgenet-pq',
              transaction: 'c3add6175e482358cf695b31d95b7c3cf4383b24b5c975d0026b5003f7c0a1f9', payer, payTo: facilitator, amount: '2000000',
              asset: 'SOL', resource: 'https://pq402.com/api/v1/paid/quantum-audit', settledAt: '2026-12-28T06:22:35.286Z',
            },
            signature: base64('n8ez227d6SfBra8C8hzlGEvi', 3309), publicKey: receiptPublicKey,
            hash: '43540fd8e49df9cb29199e77897da70bd371ec1fd7a08277b8cb700d1d2d72be',
          },
        },
      },
    ],
    refused: [400, { ok: false, error: 'invalid_address', charged: false }],
  },
  'GET /paid/txv2-inspect': {
    calls: [
      {
        status: 402,
        answer: {
          x402Version: 2, error: 'PAYMENT-SIGNATURE header is required',
          resource: { url: 'https://pq402.com/api/v1/paid/txv2-inspect', description: 'TransactionV2 inspector', mimeType: 'application/json' },
          accepts: [
            { scheme: 'exact', network: 'solana-edgenet-pq', amount: '1000000', asset: 'SOL', payTo: facilitator, maxTimeoutSeconds: 60, extra },
            {
              scheme: 'exact', network: 'solana-edgenet-pq', amount: '1000000', asset: 'So11111111111111111111111111111111111111112',
              payTo: facilitator, maxTimeoutSeconds: 60,
              extra: {
                asset: 'SOL', sameAs: 0, feePayer: facilitator, feePayerBump: 255, recentBlockhash: 'LbUiWL3xVV8hTFYBVdbTNrpDo41NKS6o3LHHuDzjfcY',
                transactionVersion: 2, signatureScheme: 'ml-dsa-44',
              },
            },
          ],
        },
      },
    ],
  },
  'POST /paid/txv2-inspect': {
    calls: [
      {
        headers: { 'PAYMENT-SIGNATURE': 'body' },
        body: {
          paymentPayload: {
            x402Version: 2,
            resource: { url: 'https://pq402.com/api/v1/paid/txv2-inspect', description: 'TransactionV2 inspector', mimeType: 'application/json' },
            accepted: { scheme: 'exact', network: 'solana-edgenet-pq', amount: '1000000', asset: 'SOL', payTo: facilitator, maxTimeoutSeconds: 60, extra },
            payload: {
              mode: 'solana-edgenet-pq', transaction: base64('ggIAAQwAAAAFBQUFBQUFBQUF', 7632), payer: 'Ws46CBCAizMkEm2n7mnG8PvDkQx82CzSp6VVRLW17Ux',
              feePayer: facilitator,
            },
          },
          transaction: base64('ggIAAQwAAAAFBQUFBQUFBQUF', 7632),
        },
        status: 200,
        answer: {
          ok: true, endpoint: 'txv2-inspect',
          result: {
            source: 'request', transactionId: { algorithm: 'blake3', value: 'c3add6175e482358cf695b31d95b7c3cf4383b24b5c975d0026b5003f7c0a1f9' },
            size: {
              totalBytes: 7632, limitBytes: 8192, headroomBytes: 560, messageBytes: 164, headerBytes: 42, restOfMessageBytes: 122,
              signatureBytes: 7468,
            },
            signatures: {
              allValid: true, ed25519Signers: 0,
              signers: [
                { role: 'fee_payer', address: facilitator, scheme: 'ML-DSA-44', bytes: 3734, state: 'valid' },
                { role: 'signer', address: payer, scheme: 'ML-DSA-44', bytes: 3734, state: 'valid' },
              ],
            },
            transfer: { from: payer, to: facilitator, lamports: '2000000' },
            fields: [
              { field: 'Version byte', part: 'message', offset: 0, bytes: 1, value: '0x82 (v2)' },
              { field: 'Signer header', part: 'message', offset: 1, bytes: 3, value: '2 signers, 0 read-only signed, 1 read-only unsigned' },
              { field: 'Config mask', part: 'message', offset: 4, bytes: 4, value: '0x0c' },
              { field: 'Recent blockhash', part: 'message', offset: 8, bytes: 32, value: 'LbUiWL3xVV8hTFYBVdbTNrpDo41NKS6o3LHHuDzjfcY' },
            ],
          },
          transaction: 'a78e97553153a1ac04feff83559ea70b9bd722587a04dd0084ef2beb07b17d9f', network: 'solana-edgenet-pq',
          receipt: {
            fields: {
              mode: 'solana-edgenet-pq', network: 'solana-edgenet-pq',
              transaction: 'a78e97553153a1ac04feff83559ea70b9bd722587a04dd0084ef2beb07b17d9f', payer: 'Ws46CBCAizMkEm2n7mnG8PvDkQx82CzSp6VVRLW17Ux',
              payTo: facilitator, amount: '1000000', asset: 'SOL', resource: 'https://pq402.com/api/v1/paid/txv2-inspect',
              settledAt: '2026-12-28T06:22:35.331Z',
            },
            signature: base64('qCm4HUnq0F6adKopbP8Eu6KB', 3309), publicKey: receiptPublicKey,
            hash: '94a932e1672005e13f103887a073e72b81f5ff6d8f6e5c33faab220ee923fec7',
          },
        },
      },
    ],
    refused: [400, { ok: false, error: 'invalid_transaction', charged: false }],
  },
  'GET /paid/solana-snapshot': {
    calls: [
      {
        status: 402,
        answer: {
          x402Version: 2, error: 'PAYMENT-SIGNATURE header is required',
          resource: { url: 'https://pq402.com/api/v1/paid/solana-snapshot', description: 'Solana snapshot', mimeType: 'application/json' },
          accepts: [
            { scheme: 'exact', network: 'solana-edgenet-pq', amount: '1000000', asset: 'SOL', payTo: facilitator, maxTimeoutSeconds: 60, extra },
            {
              scheme: 'exact', network: 'solana-edgenet-pq', amount: '1000000', asset: 'So11111111111111111111111111111111111111112',
              payTo: facilitator, maxTimeoutSeconds: 60,
              extra: {
                asset: 'SOL', sameAs: 0, feePayer: facilitator, feePayerBump: 255, recentBlockhash: 'LbUiWL3xVV8hTFYBVdbTNrpDo41NKS6o3LHHuDzjfcY',
                transactionVersion: 2, signatureScheme: 'ml-dsa-44',
              },
            },
          ],
        },
      },
    ],
  },
  'POST /paid/solana-snapshot': {
    calls: [
      {
        headers: { 'PAYMENT-SIGNATURE': 'body' },
        body: {
          paymentPayload: {
            x402Version: 2,
            resource: { url: 'https://pq402.com/api/v1/paid/solana-snapshot', description: 'Solana snapshot', mimeType: 'application/json' },
            accepted: { scheme: 'exact', network: 'solana-edgenet-pq', amount: '1000000', asset: 'SOL', payTo: facilitator, maxTimeoutSeconds: 60, extra },
            payload: { mode: 'solana-edgenet-pq', transaction: base64('ggIAAQwAAAAFBQUFBQUFBQUF', 7632), payer, feePayer: facilitator },
          },
        },
        status: 200,
        answer: {
          ok: true, endpoint: 'solana-snapshot',
          result: snapshotResult,
          transaction: '419fc3c0d2f17eb4671e012c7873849cf8daceff224dc60c43cec7888b42c965', network: 'solana-edgenet-pq',
          receipt: {
            fields: {
              mode: 'solana-edgenet-pq', network: 'solana-edgenet-pq',
              transaction: '419fc3c0d2f17eb4671e012c7873849cf8daceff224dc60c43cec7888b42c965', payer, payTo: facilitator, amount: '1000000',
              asset: 'SOL', resource: 'https://pq402.com/api/v1/paid/solana-snapshot', settledAt: '2026-12-28T06:22:35.309Z',
            },
            signature: base64('ZBbD98lcjQLovL5B2O9Pywup', 3309), publicKey: receiptPublicKey,
            hash: 'a8fcc3559a5b1cb11075e052f6c0240df39bc4d9fec90220a5ae36ffd976267e',
          },
        },
      },
    ],
    refused: [400, { ok: false, error: 'invalid_kem_public_key', charged: false }],
  },
  'GET /paid/mainnet/quantum-audit': mainnetAudit.get,
  'POST /paid/mainnet/quantum-audit': mainnetAudit.post,
  'GET /paid/mainnet/solana-snapshot': mainnetSnapshot.get,
  'POST /paid/mainnet/solana-snapshot': mainnetSnapshot.post,
  'GET /agent/chat': {
    calls: [{ status: 200, answer: { available: true, usedUp: false } }],
  },
  'POST /agent/chat': {
    calls: [
      {
        name: 'Ask something', body: { text: 'What is Solana’s current epoch?' }, status: 200,
        answer: { ok: true, conversation: '3f0c9a7d5be1426899d2c4e8b7a61053', text: '', calls: [{ id: 'toolu_01A7example', name: 'read_solana', input: {} }], messagesLeft: 7 },
      },
      {
        name: 'Send the result',
        body: {
          conversation: '3f0c9a7d5be1426899d2c4e8b7a61053',
          results: [{ id: 'toolu_01A7example', status: 'refused', lamports: 1_000_000, reason: 'The payment is above the limit per payment.' }],
        },
        status: 200,
        answer: { ok: true, conversation: '3f0c9a7d5be1426899d2c4e8b7a61053', text: 'I couldn’t buy that reading. It costs more than your limit for one payment.', calls: [], messagesLeft: 7 },
      },
    ],
    refused: [404, { ok: false, error: 'conversation_not_found', message: 'This conversation has ended. Start a new one.' }],
  },
  'POST /agent-policy/execute': {
    calls: [
      { name: 'Ask for the price', body: { endpoint: 'edgenet/epoch', amount: '2000000' }, status: 402, answer: lookup },
      {
        name: 'Pay',
        body: {
          endpoint: 'edgenet/epoch', amount: '2000000', certificate,
          paymentPayload: {
            x402Version: 2,
            resource: {
              url: 'https://pq402.com/api/v1/agent-policy/execute?endpoint=edgenet/epoch',
              description: 'The current slot, block height and epoch progress.', mimeType: 'application/json',
            },
            accepted: { scheme: 'exact', network: 'solana-edgenet-pq', amount: '2000000', asset: 'SOL', payTo: facilitator, maxTimeoutSeconds: 60, extra },
            payload: { mode: 'solana-edgenet-pq', transaction: base64('ggIAAQwAAAAFBQUFBQUFBQUF', 7632), payer, feePayer: facilitator },
          },
        },
        status: 200,
        answer: {
          ok: true, endpoint: 'edgenet/epoch',
          data: { slot: 675454, blockHeight: 675000, epoch: 75, slotIndex: 454, slotsInEpoch: 9000, transactionCount: 12 },
          transaction: 'c3add6175e482358cf695b31d95b7c3cf4383b24b5c975d0026b5003f7c0a1f9', network: 'solana-edgenet-pq', amount: '2000000',
          receipt: {
            fields: {
              mode: 'solana-edgenet-pq', network: 'solana-edgenet-pq',
              transaction: 'c3add6175e482358cf695b31d95b7c3cf4383b24b5c975d0026b5003f7c0a1f9', payer, payTo: facilitator, amount: '2000000',
              asset: 'SOL', resource: 'https://pq402.com/api/v1/agent-policy/execute?endpoint=edgenet/epoch', settledAt: '2026-12-28T06:22:36.140Z',
            },
            signature: base64('Z99fFCSALzwk7N6/qDUPOfdy', 3309), publicKey: receiptPublicKey,
            hash: '05d02f5bddc2fa716bb5ab41ee7cfb573c0b249323d108f382f0ba48233f316a',
          },
          checks: [
            { id: 'certificate', outcome: 'pass' }, { id: 'owner_signature', outcome: 'pass' }, { id: 'payment', outcome: 'pass' },
            { id: 'agent', outcome: 'pass' }, { id: 'validity', outcome: 'pass', detail: 'Until 2026-12-28T07:22:36.120Z' },
            { id: 'scope', outcome: 'pass', detail: 'edgenet/epoch' }, { id: 'amount', outcome: 'pass', detail: '0.002 test SOL' },
            { id: 'per_request', outcome: 'pass', detail: 'At most 0.005 test SOL' }, { id: 'replay', outcome: 'pass' },
            { id: 'session_cap', outcome: 'pass', detail: '0.002 of 0.010 test SOL used' },
          ],
          session: { cap: '10000000', spent: '2000000', remaining: '8000000' }, policyMs: 1.8,
        },
      },
      {
        name: 'Over the limit',
        body: {
          endpoint: 'edgenet/epoch', amount: '6000000', certificate,
          paymentPayload: {
            x402Version: 2,
            resource: {
              url: 'https://pq402.com/api/v1/agent-policy/execute?endpoint=edgenet/epoch',
              description: 'The current slot, block height and epoch progress.', mimeType: 'application/json',
            },
            accepted: { scheme: 'exact', network: 'solana-edgenet-pq', amount: '6000000', asset: 'SOL', payTo: facilitator, maxTimeoutSeconds: 60, extra },
            payload: { mode: 'solana-edgenet-pq', transaction: base64('ggIAAQwAAAAFBQUFBQUFBQUF', 7632), payer, feePayer: facilitator },
          },
        },
        status: 403,
        answer: {
          ok: false, error: 'over_max_per_request', message: '0.006 test SOL is above the 0.005 test SOL limit for one request.',
          checks: [
            { id: 'certificate', outcome: 'pass' }, { id: 'owner_signature', outcome: 'pass' }, { id: 'payment', outcome: 'pass' },
            { id: 'agent', outcome: 'pass' }, { id: 'validity', outcome: 'pass', detail: 'Until 2026-12-28T07:22:36.120Z' },
            { id: 'scope', outcome: 'pass', detail: 'edgenet/epoch' }, { id: 'amount', outcome: 'pass', detail: '0.006 test SOL' },
            { id: 'per_request', outcome: 'fail', detail: '0.006 test SOL is above the 0.005 test SOL limit for one request.' },
            { id: 'replay', outcome: 'not_run' }, { id: 'session_cap', outcome: 'not_run' },
          ],
          policyMs: 1,
        },
      },
    ],
  },
  'POST /sessions/open': {
    calls: [
      { name: 'Ask for the terms', body: { cap: '1000000' }, status: 402, answer: deposit },
      {
        name: 'Open',
        body: {
          open: {
            fields: {
              network: 'solana-edgenet-pq', facilitator, depositTransaction: '419fc3c0d2f17eb4671e012c7873849cf8daceff224dc60c43cec7888b42c965',
              cap: '1000000', expiresAt: '2026-12-28T06:37:35.486Z', sessionPublicKey: base64('1in3MeBFAIaUQJ9JmP4BLrtp', 1952),
            },
            signature: base64('MgemdCIHqNpglBZ0RETGYigB', 3309),
          },
          paymentPayload: {
            x402Version: 2,
            resource: { url: 'https://pq402.com/api/v1/sessions/open', description: 'Deposit for a PQ402 agent session', mimeType: 'application/json' },
            accepted: {
              scheme: 'exact', network: 'solana-edgenet-pq', amount: '1000000', asset: 'SOL', payTo: facilitator, maxTimeoutSeconds: 60,
              extra: {
                asset: 'SOL', feePayer: facilitator, feePayerPublicKey: facilitatorKey, feePayerBump: 255,
                recentBlockhash: 'LbUiWL3xVV8hTFYBVdbTNrpDo41NKS6o3LHHuDzjfcY', transactionVersion: 2, signatureScheme: 'ml-dsa-44', receiptPublicKey,
                session: {
                  minCap: '1000000', maxCap: '10000000', maxLifetimeSeconds: 3600, refundWindowSeconds: 604800, minRefund: '5000',
                  serverTime: '2026-12-28T06:22:35.486Z', endpoints: { 'edgenet/slot': '10000', 'txv2/size': '10000', 'mldsa44/address': '20000' },
                },
              },
            },
            payload: { mode: 'solana-edgenet-pq', transaction: base64('ggIAAQwAAAAFBQUFBQUFBQUF', 7632), payer, feePayer: facilitator },
          },
        },
        status: 200,
        answer: {
          ok: true,
          session: {
            id: '780b8b230a20e5b558f321b06a9eb33afa25f11fb57b813b9fb642538f605cc6', status: 'open', payer, facilitator, cap: '1000000', spent: '0',
            remaining: '1000000', nonce: 0, calls: 0, expiresAt: '2026-12-28T06:37:35.486Z', refundableUntil: '2027-01-04T06:37:35.486Z',
            depositTransaction: '419fc3c0d2f17eb4671e012c7873849cf8daceff224dc60c43cec7888b42c965',
          },
          receipt: {
            fields: {
              mode: 'solana-edgenet-pq', network: 'solana-edgenet-pq',
              transaction: '419fc3c0d2f17eb4671e012c7873849cf8daceff224dc60c43cec7888b42c965', payer, payTo: facilitator, amount: '1000000',
              asset: 'SOL', resource: 'https://pq402.com/api/v1/sessions/open', settledAt: '2026-12-28T06:22:35.505Z',
            },
            signature: base64('pBHfPOI9QdvBS6k79Ficd1RE', 3309), publicKey: receiptPublicKey,
            hash: '9910b424e0e14b41da0389947433159bcc61f6c0fdf12100538d6482428ba57b',
          },
          repeated: false, serverMs: 4.4,
        },
      },
    ],
  },
  'POST /sessions/call': {
    calls: [
      {
        body: { endpoint: 'edgenet/slot', input: {}, voucher }, status: 200,
        answer: { ok: true, endpoint: 'edgenet/slot', result: slot, charged: '10000', repeated: false, session: opened, serverMs: 1 },
      },
    ],
    refused: [
      409,
      {
        ok: false, error: 'amount_mismatch', message: 'The amount must be the last accepted amount plus the price of this call.', charged: false,
        session: {
          id: '780b8b230a20e5b558f321b06a9eb33afa25f11fb57b813b9fb642538f605cc6', status: 'open', payer, facilitator, cap: '1000000', spent: '40000',
          remaining: '960000', nonce: 3, calls: 3, expiresAt: '2026-12-28T06:37:35.486Z', refundableUntil: '2027-01-04T06:37:35.486Z',
          depositTransaction: '419fc3c0d2f17eb4671e012c7873849cf8daceff224dc60c43cec7888b42c965',
        },
        serverMs: 0.6,
      },
    ],
  },
  'POST /sessions/close': {
    calls: [
      {
        body: {
          close: {
            fields: { network: 'solana-edgenet-pq', sessionId: '780b8b230a20e5b558f321b06a9eb33afa25f11fb57b813b9fb642538f605cc6', facilitator },
            signature: base64('erMJpiGu0carpW/3CMTSlQAh', 3309),
          },
        },
        status: 200,
        answer: {
          ok: true,
          session: {
            id: '780b8b230a20e5b558f321b06a9eb33afa25f11fb57b813b9fb642538f605cc6', status: 'closed', payer, facilitator, cap: '1000000',
            spent: '40000', remaining: '960000', nonce: 3, calls: 3, expiresAt: '2026-12-28T06:37:35.486Z',
            refundableUntil: '2027-01-04T06:37:35.486Z', depositTransaction: '419fc3c0d2f17eb4671e012c7873849cf8daceff224dc60c43cec7888b42c965',
          },
          statement: {
            fields: {
              network: 'solana-edgenet-pq', sessionId: '780b8b230a20e5b558f321b06a9eb33afa25f11fb57b813b9fb642538f605cc6', facilitator, payer,
              cap: '1000000', calls: 3, spent: '40000', refunded: '960000',
              depositTransaction: '419fc3c0d2f17eb4671e012c7873849cf8daceff224dc60c43cec7888b42c965',
              refundTransaction: '7a0fbdcc8fdbb5dbdb99afd1d182df3150f31ebaf942f76946ccd5cdf26adaef',
              finalVoucherHash: '4bb5cc5430424a266a9d1d39a5e3003cef9d82a28aec66f5d159e8d8faeb6596', closedAt: '2026-12-28T06:22:35.755Z',
            },
            signature: base64('vArF6e3Zm+GJe0t1YiOGQy16', 3309), publicKey: receiptPublicKey,
          },
          serverMs: 2.1,
        },
      },
    ],
    refused: [
      409,
      {
        ok: false, error: 'refund_blocked',
        message: 'The payer’s account would hold less than Solana allows. Add 90880 lamports to it, then close again.', charged: false,
        session: {
          id: '780b8b230a20e5b558f321b06a9eb33afa25f11fb57b813b9fb642538f605cc6', status: 'closing', payer, facilitator, cap: '1000000',
          spent: '200000', remaining: '800000', nonce: 20, calls: 20, expiresAt: '2026-12-28T06:37:35.486Z', refundableUntil: '2027-01-04T06:37:35.486Z',
          depositTransaction: '419fc3c0d2f17eb4671e012c7873849cf8daceff224dc60c43cec7888b42c965',
        },
        refund: { transaction: null, lamports: '800000' }, missingLamports: '90880', serverMs: 0.7,
      },
    ],
  },
  'POST /mcp': {
    calls: [
      {
        name: 'List tools', headers: { 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'tools/list' },
        body: {
          jsonrpc: '2.0', id: 1, method: 'tools/list',
          params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} } },
        },
        status: 200,
        answer: {
          jsonrpc: '2.0', id: 1,
          result: {
            resultType: 'complete',
            tools: [
              {
                name: 'edgenet_slot', title: 'Edgenet slot',
                description: 'The test network’s current slot, block height and epoch, with the time they were read. Costs 10,000 lamports of test SOL for each call, from a prepaid session.',
                inputSchema: { type: 'object', additionalProperties: false },
                _meta: { 'com.pq402/price': { lamports: '10000', network: 'solana-edgenet-pq', asset: 'SOL', endpoint: 'edgenet/slot' } },
              },
            ],
            ttlMs: 300000, cacheScope: 'public',
            _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'pq402', title: 'PQ402 paid tools', version: '1' }, 'com.pq402/server-ms': 0.3 },
          },
        },
      },
      {
        name: 'Call a tool', headers: { 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'tools/call', 'Mcp-Name': 'edgenet_slot' },
        body: {
          jsonrpc: '2.0', id: 2, method: 'tools/call',
          params: {
            name: 'edgenet_slot', arguments: {},
            _meta: {
              'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {}, 'com.pq402/voucher': voucher,
            },
          },
        },
        status: 200,
        answer: {
          jsonrpc: '2.0', id: 2,
          result: {
            resultType: 'complete',
            content: [
              {
                type: 'text',
                text: '{"slot":675454,"blockHeight":675000,"epoch":75,"slotIndex":454,"slotsInEpoch":9000,"readAt":"2026-12-28T06:22:35.526Z","ageMs":0}',
              },
            ],
            structuredContent: slot, isError: false,
            _meta: {
              'io.modelcontextprotocol/serverInfo': { name: 'pq402', title: 'PQ402 paid tools', version: '1' },
              'com.pq402/session': {
                charged: '10000', repeated: false, id: '780b8b230a20e5b558f321b06a9eb33afa25f11fb57b813b9fb642538f605cc6', status: 'open', payer,
                facilitator, cap: '1000000', spent: '10000', remaining: '990000', nonce: 1, calls: 1, expiresAt: '2026-12-28T06:37:35.486Z',
                refundableUntil: '2027-01-04T06:37:35.486Z', depositTransaction: '419fc3c0d2f17eb4671e012c7873849cf8daceff224dc60c43cec7888b42c965',
              },
              'com.pq402/server-ms': 1.2,
            },
          },
        },
      },
    ],
  },
  'GET /mcp': { calls: [{ status: 405, answer: { jsonrpc: '2.0', error: { code: -32600, message: 'The MCP endpoint takes only POST.' } } }] },
  'DELETE /mcp': { calls: [{ status: 405, answer: { jsonrpc: '2.0', error: { code: -32600, message: 'The MCP endpoint takes only POST.' } } }] },
  'POST /mcp/check': {
    calls: [
      {
        name: 'Check a wallet', headers: { 'MCP-Protocol-Version': '2025-11-25' },
        body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'check_wallet', arguments: { address: checkedWallet.address } } },
        status: 200,
        answer: {
          jsonrpc: '2.0', id: 1,
          result: {
            content: [
              { type: 'text', text: 'Public key exposed. This address is an Ed25519 public key. A large enough quantum computer could work out its secret key. None is publicly known to exist. Balance: 0.040699364 SOL. Transactions: 1000 or more.' },
              { type: 'text', text: JSON.stringify(checkedWallet) },
            ],
            structuredContent: checkedWallet, isError: false, _meta: { 'com.pq402/server-ms': 302 },
          },
        },
      },
    ],
  },
  'GET /mcp/check': { calls: [{ status: 405, answer: { jsonrpc: '2.0', error: { code: -32600, message: 'The MCP endpoint takes only POST.' } } }] },
  'DELETE /mcp/check': { calls: [{ status: 405, answer: { jsonrpc: '2.0', error: { code: -32600, message: 'The MCP endpoint takes only POST.' } } }] },
  'POST /check': {
    calls: [
      {
        body: { address: '4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi' }, status: 200,
        answer: {
          address: '4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi', verdict: 'exposed',
          chain: { lamports: 5, kind: 'wallet', history: { transactions: 1, capped: false, signed: true, read: 1, oldestAt: null, newestAt: null } },
          backupKey: 'not_open',
          checkedAt: '2026-12-28T06:22:36.272Z',
        },
      },
    ],
    refused: [400, { error: 'invalid_address' }],
  },
  'POST /check/batch': {
    calls: [
      {
        body: {
          addresses: [
            '4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi', 'CktRuQ2mttgRGkXJtyksdKHjUdc2C4TgDzyB98oEzy8',
            '4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi',
          ],
        },
        status: 200,
        answer: {
          results: [
            {
              address: '4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi', verdict: 'exposed', grade: 'B',
              reasons: [
                { term: 'Public key', detail: 'Public. Mainnet has an account at this address, and the address is the key.' },
                { term: 'SOL held', detail: '0.000000005 SOL' }, { term: 'Result', detail: 'Grade B. Key public, less than 0.01 SOL.' },
              ],
              lamports: 5, kind: 'wallet',
            },
            {
              address: 'CktRuQ2mttgRGkXJtyksdKHjUdc2C4TgDzyB98oEzy8', verdict: 'unused', grade: 'A',
              reasons: [
                {
                  term: 'Public key',
                  detail: 'Not public yet. Mainnet has no account and no transactions for this address. Its first transaction, sent or received, will publish the key.',
                },
                { term: 'Result', detail: 'Grade A. Mainnet has no record of the address, so the key isn’t public yet.' },
              ],
              lamports: 0, kind: 'none',
            },
          ],
          totals: { addresses: 2, grades: { A: 1, B: 1, C: 0, D: 0, E: 0, F: 0 }, ungraded: 0, unread: 0, exposed: 1, exposedLamports: 5, complete: true },
          duplicates: [{ position: 3, sameAs: 1 }], checkedAt: '2026-12-28T06:22:36.338Z', source: 'Solana Mainnet accounts, confirmed commitment',
          rubric: { version: 1, url: 'https://pq402.com/check' },
        },
      },
    ],
    refused: [400, { error: 'invalid_addresses', positions: [2] }],
  },
  'POST /readiness/scan': {
    calls: [
      {
        body: { repo: 'example/app' }, status: 200,
        answer: {
          repo: 'example/app', commitSha: '9f1c2e7ab45d8036c1fe72a90b3d64e85f7a1c29', scannedAt: '2026-12-28T06:22:36.515Z', engine: '0.9.1',
          score: 80,
          summary: { complete: true, filesScanned: 2, high: 0, medium: 2, low: 0, info: 0, now: 1, activation: 1, inTests: 0, suppressed: 0, notShown: 0 },
          findings: [
            {
              rule: 'legacy-size-limit', severity: 'medium', file: 'src/send.ts', line: 2, found: '1232',
              url: 'https://github.com/example/app/blob/9f1c2e7ab45d8036c1fe72a90b3d64e85f7a1c29/src/send.ts#L2',
            },
            {
              rule: 'x402-svm', severity: 'medium', file: 'package.json', line: 1, found: 'a dependency on @x402/svm',
              url: 'https://github.com/example/app/blob/9f1c2e7ab45d8036c1fe72a90b3d64e85f7a1c29/package.json#L1',
            },
          ],
          rules: {
            'legacy-size-limit': {
              title: 'Transaction size capped at 1,232 bytes', severity: 'medium', when: 'now',
              why: '1,232 bytes is the limit of legacy and version 0 transactions only. Version 1 allows 4,096 on Mainnet today. One ML-DSA-44 signature with its key takes 3,734 bytes, so no transaction that has one fits. Legacy and version 0 transactions keep working.',
              fix: 'Choose the limit by version: 1,232 for legacy and version 0, 4,096 for versions 1 and 2, and make that second number easy to change, because SIMD-0742, a draft, would raise it to 8,192. Versions 1 and 2 have no address lookup tables, and ignore compute budget instructions.',
              link: 'https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0385-transaction-v1.md',
            },
            'x402-svm': {
              title: '@x402/svm has no version 2 or ML-DSA-44', severity: 'medium', when: 'activation',
              why: 'Read in the source of @x402/svm 2.35.0: it builds and accepts versions 0 and 1 only, and has no ML-DSA code. An ML-DSA-44 wallet can\'t pay, or be charged, through it.',
              fix: 'Keep it for Ed25519 wallets. Check its release notes for version 2, and keep payment building behind an interface so that you can add another scheme.',
              link: 'https://www.npmjs.com/package/@x402/svm',
            },
          },
          cached: false,
        },
      },
    ],
    refused: [404, { ok: false, error: 'repo_not_found', message: 'There is no public repository with that name on GitHub.' }],
  },
  'GET /readiness/badge': {
    calls: [
      {
        query: 'repo=example/app', status: 200,
        answer: '<svg xmlns="http://www.w3.org/2000/svg" width="204" height="24" viewBox="0 0 204 24" role="img" aria-label="Solana 3.0 Readiness: 80/100"><title>Solana 3.0 Readiness: 80/100</title><path fill="#EBEBEB" d="M0 0h146v24H0z"/><path fill="#C2310B" d="M146 0h58v24H146z"/><g font-family="Geist,Helvetica Neue,Helvetica,Arial,sans-serif" font-size="12"><text x="10" y="16" fill="#393838" textLength="126" lengthAdjust="spacingAndGlyphs">Solana 3.0 Readiness</text><text x="156" y="16" fill="#FFFFFF" font-weight="500" textLength="38" lengthAdjust="spacingAndGlyphs">80/100</text></g></svg>',
      },
    ],
    refused: [400, { ok: false, error: 'invalid_repo', message: 'Use ?repo=owner/name.' }],
  },
};
