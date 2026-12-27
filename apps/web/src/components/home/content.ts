import { help as pillars } from '@/content/home';
import { install } from '@/content/snippets';

/** Copy for the hero, the product cards and the audience list on the homepage. Sources: apps/web/CLAIMS.md */
const link = (label: string, href: string) => ({ label, href });

export const MAINNET_NOTE = 'Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.';

export const hero = {
  title: 'Post-quantum payment rails for Solana.',
  intro: 'Non-custodial Solana checkout for people, and HTTP 402 payments for AI agents. Every payment returns a receipt signed with ML-DSA-65.',
  note: MAINNET_NOTE,
  /** `live` is shown only after /api/v1/status says that Edgenet is healthy. */
  status: { idle: 'Edgenet', live: 'Edgenet Live', down: 'Edgenet not responding', facts: 'Dual ML-DSA-44 · 0 Ed25519' },
  primary: link('Create payment link →', '/pay'),
  secondary: link('Run live sandbox', '/sandbox'),
  install,
  links: [link('Check wallet', '/check'), link('Verify receipt', '/verify'), link('TxV2 Inspector', '/inspector')],
};

export const architecture = {
  eyebrow: 'Architecture',
  title: 'Two post-quantum signers, one transaction',
  body: 'On Solana Edgenet, the payer signs the payment and the facilitator signs to pay the network fee. Both signatures are ML-DSA-44, and both travel inside the transaction itself.',
  facts: [
    ['Dual ML-DSA-44', 'Each signer takes 3,734 bytes: a 1,312-byte key, a 2,420-byte signature and two type bytes.'],
    ['TransactionV2, 0x82', 'The version byte that marks typed signers. Edgenet allows 8,192 bytes, which is room for both.'],
    ['0 Ed25519', `No elliptic-curve signature anywhere in an Edgenet payment. ${MAINNET_NOTE}`],
  ],
  action: link('Read a transaction byte by byte', '/inspector'),
} as const;

export const help = {
  ...pillars,
  title: 'For teams whose payments have to last',
  items: [
    ...pillars.items,
    {
      title: 'Businesses and SaaS apps', action: link('Create a payment link', '/pay'),
      lead: 'Get paid on Solana, straight to your wallet.',
      body: `Share a checkout link, or open the same checkout as a modal on your own site. It is non-custodial: buyers pay you, not PQ402. ML-DSA-65 signs each webhook and each invoice receipt, so your records can be verified offline. ${MAINNET_NOTE}`,
    },
  ],
};

export const showcase = {
  eyebrow: 'Products',
  title: 'For agents, private answers and exposed wallets',
  agent: { ...link('Prepaid agent sessions', '/agent'), tag: 'Solana Edgenet · Test SOL', body: 'Pay one deposit, which PQ402 holds. Off-chain ML-DSA-65 vouchers then pay for each call, up to the cap.', more: link('Agent-to-agent sandbox', '/sandbox') },
  encrypted: { ...link('Encrypted API responses', '/directory'), tag: 'Solana Edgenet · Test SOL', body: 'Pay for a call and send an ML-KEM-768 key with it. The answer comes back encrypted, and only that key opens it.' },
  proof: { ...link('Wallet risk score', '/check'), tag: 'Read-only · No signature', body: 'See if a Mainnet wallet’s key is exposed. The grade depends on the key and how much SOL it guards.', more: link('TxV2 inspector', '/inspector') },
};

/**
 * A real answer from POST /api/v1/paid/quantum-audit on pq402.com, bought on Edgenet on 26 December 2026.
 * Long values are cut, and the JSON shows four of its fields. The address is the sample wallet in Solana's docs.
 */
export const captured = {
  envelope: [
    ['v', 'pq402-kem1', ''],
    ['receiptId', '759b15fe0fc2d742a7cb…', '32 B'],
    ['kemCiphertext', 'FimSDoqaBSqOrP5skunG…', '1,088 B'],
    ['iv', 'n6AAWo1jgjV6Kh/p', '12 B'],
    ['ciphertext', 'G5NSL9ZTIhiBBj/v3rQ/…', '1,702 B'],
  ],
  answer: [
    ['address', 'vines1vzrYbzLMRdu58o…', ''],
    ['status', 'exposed', ''],
    ['keyScheme', 'ed25519', ''],
    ['grade', 'C', ''],
    ['sol', '0.040699364', ''],
  ],
} as const;
