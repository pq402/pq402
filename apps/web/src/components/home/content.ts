import { help as pillars, hero as base } from '@/content/home';

/** Copy for the hero, the product cards and the audience list on the homepage. Sources: apps/web/CLAIMS.md */
const link = (label: string, href: string) => ({ label, href });

export const MAINNET_NOTE = 'Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.';

export const hero = {
  ...base,
  intro: 'Post-quantum HTTP 402 payment rails and non-custodial Solana checkout, for people and AI agents. ML-DSA signatures, ML-KEM-768 response encryption and permanent receipts anyone can verify.',
  note: MAINNET_NOTE,
  /** The first is also the button on a phone. */
  links: [
    { ...link('Create payment link', '/pay'), copy: 'Share a checkout page. Payments go straight to your wallet.' },
    { ...link('Check wallet', '/check'), copy: 'Paste a Mainnet address and get its quantum risk score.' },
    { ...link('Run the live demo', '/#demo'), copy: 'Settle a real transaction on Edgenet, in about 3 seconds.' },
  ],
};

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
  title: 'One payment stack, for people and agents',
  pay: { ...link('PQ402 Pay', '/pay'), tag: 'Non-custodial · Solana Mainnet', body: `One checkout link that a person or an AI agent can pay. ${MAINNET_NOTE}` },
  agent: { ...link('Prepaid agent sessions', '/agent'), tag: 'Solana Edgenet · Test SOL', body: 'Pay one deposit, which PQ402 holds. Off-chain ML-DSA-65 vouchers then pay for each call, up to the cap.', more: link('Agent-to-agent sandbox', '/sandbox') },
  encrypted: { ...link('Encrypted API responses', '/directory'), tag: 'Solana Edgenet · Test SOL', body: 'Pay for a call and send an ML-KEM-768 key with it. The answer comes back encrypted, and only that key opens it.' },
  proof: { ...link('Wallet risk score', '/check'), tag: 'Read-only · No signature', body: 'See if a Mainnet wallet’s key is exposed. Then open a post-quantum transaction and read it byte by byte.', more: link('TxV2 inspector', '/inspector') },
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
