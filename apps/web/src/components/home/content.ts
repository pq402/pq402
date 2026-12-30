import { help as pillars, hero as base } from '@/content/home';

/** Copy for the hero, the product cards and the audience list on the homepage. Sources: apps/web/CLAIMS.md */
const link = (label: string, href: string) => ({ label, href });

export const MAINNET_NOTE = 'Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.';

export const hero = {
  ...base,
  intro: 'Send and receive payments for humans and AI agents with checkout links and API paywalls. Every PQ402 payment comes with a signed post-quantum receipt.',
  note: MAINNET_NOTE,
  /** The first is also the button on a phone. */
  links: [
    { ...link('Create checkout link', '/pay'), copy: 'Set a price in SOL or USDC and share the page. Payments go straight to your wallet.' },
    { ...link('Charge for an API', '/docs/paywalls'), copy: 'Put a price on any route and let AI agents pay by the request.' },
    { ...link('Run a live payment', '/playground#demo'), copy: 'Settle a real post-quantum transaction on Edgenet, from your browser.' },
  ],
};

export const help = pillars;

export const showcase = {
  eyebrow: 'Products',
  title: 'One payment stack for humans and AI agents',
  pay: { ...link('Checkout Links', '/pay'), tag: 'SOL and USDC · Solana Mainnet', body: `Set a price and share the link. Customers and their AI agents pay on the same page, straight to your wallet. Split a sale between up to three wallets, or deliver a license key when it settles.` },
  agent: { ...link('Agent Sessions', '/agent'), tag: 'Solana Edgenet · Test SOL', body: 'Fund an agent once and set its cap. Off-chain ML-DSA-65 vouchers pay for each call from the deposit, which PQ402 holds.', more: link('Open the agent sandbox', '/sandbox') },
  encrypted: { ...link('API Paywalls', '/directory'), tag: 'Solana Edgenet · Test SOL', body: 'Charge for a request over HTTP 402. The answer can come back encrypted to the buyer’s ML-KEM-768 key.' },
  proof: { ...link('Readiness and Verification', '/check'), tag: 'Read-only · No signature', body: 'Grade a wallet from A to F, scan a repository for Solana 3.0 and read any post-quantum transaction byte by byte.', more: link('Scan a repository', '/readiness') },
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
