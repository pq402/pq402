import {
  ASSET_SOL, ASSET_USDC, bytesToBase64, NETWORK_EDGENET_PQ, NETWORK_MAINNET_BRIDGE, SCHEME_EXACT, SCHEME_EXACT_SPLIT, webhookKeyId, X402_VERSION, type Facilitator,
} from '@pq402xyz/sdk';
import { NETWORK_SOLANA_MAINNET } from '@pq402xyz/sdk/x402';
import sdk from '../../../../packages/sdk/package.json';
import { site } from '@/config/site';

/** Every path is in openapi.json, which a test checks. */
export const ENDPOINTS = {
  verify: '/verify', settle: '/settle', recoverReceipt: '/settle/recover', status: '/status', supported: '/supported', resources: '/discovery/resources', feed: '/feed', readinessScan: '/readiness/scan', mcp: '/mcp',
  sessionsOpen: '/sessions/open', sessionsCall: '/sessions/call', sessionsClose: '/sessions/close', paymentLinks: '/pay/links', checkoutSessions: '/checkout/sessions',
} as const;

const page = (path: string) => `${site.url}${path}`;

/** What /.well-known/pq402.json answers: who this facilitator is, what it can settle, and the key to check it with. Only public facts. */
export function wellKnown(facilitator: Pick<Facilitator, 'keys' | 'getSupported'>) {
  const { kinds, apiBase } = facilitator.getSupported();
  // Off unless this server is set up for it. Its networks are the only ones with a CAIP-2 name.
  const standard = kinds.filter(({ network }) => network.startsWith('solana:'));
  const { publicKey } = facilitator.keys.mldsa65;
  const mainnet = kinds.some(({ network }) => network === NETWORK_MAINNET_BRIDGE);
  const key = { algorithm: 'ML-DSA-65', encoding: 'base64', keyId: webhookKeyId(publicKey), publicKey: bytesToBase64(publicKey) };
  return {
    name: site.name,
    version: sdk.version,
    x402Version: X402_VERSION,
    notice: 'Beta. No independent security audit. Solana Edgenet is a test network, and its SOL has no value. Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.',
    networks: [
      { network: NETWORK_EDGENET_PQ, schemes: [SCHEME_EXACT, SCHEME_EXACT_SPLIT], assets: [ASSET_SOL], realMoney: false, transferSignature: 'ML-DSA-44', receiptSignature: 'ML-DSA-65' },
      ...(mainnet
        ? [{ network: NETWORK_MAINNET_BRIDGE, schemes: [SCHEME_EXACT, SCHEME_EXACT_SPLIT], assets: [ASSET_SOL, ASSET_USDC], realMoney: true, transferSignature: 'Ed25519', authorizationSignature: 'ML-DSA-65', receiptSignature: 'ML-DSA-65' }]
        : []),
      // Standard x402, without ML-DSA: no authorization and no receipt.
      ...standard.map(({ network }) => ({ network, schemes: [SCHEME_EXACT], assets: [ASSET_USDC], realMoney: network === NETWORK_SOLANA_MAINNET, transferSignature: 'Ed25519' })),
    ],
    keys: { webhook: key, receipt: key },
    apiBase,
    endpoints: Object.fromEntries(Object.entries(ENDPOINTS).map(([name, path]) => [name, `${apiBase}${path}`])),
    packages: { sdk: sdk.name, mcp: '@pq402xyz/mcp', rust: 'pq402-wire' },
    documentation: { llms: page('/llms.txt'), openapi: page('/openapi.json'), docs: page('/docs'), pay: page('/pay'), verify: page('/verify'), sandbox: page('/sandbox'), readiness: page('/readiness'), source: 'https://github.com/pq402/pq402' },
  };
}
