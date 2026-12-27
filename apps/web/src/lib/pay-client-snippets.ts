import type { PublicCheckout } from '@pq402xyz/sdk';
import { MAINNET } from './pay-client';

/** Code that sellers and buyers copy. The IDs come from the server, in base58, so they need no escaping. */
type Target = Pick<PublicCheckout, 'id' | 'url' | 'endpoint' | 'network' | 'asset' | 'subtotal' | 'customerFields' | 'requireQavviCapsule'> & Partial<Pick<PublicCheckout, 'fulfillment'>>;
const originOf = (url: string) => { try { return new URL(url).origin; } catch { return 'https://pq402.com'; } };

export const scriptSnippet = ({ id, url }: Target) => `<script src="${originOf(url)}/embed.js" async></script>
<button type="button" data-pq402-link="${id}">Pay</button>`;

export const reactSnippet = ({ id }: Target) => `"use client";
import { Pq402CheckoutButton } from "@pq402xyz/sdk/react";

export function PayButton() {
  return (
    <Pq402CheckoutButton
      linkId="${id}"
      // For the interface only. Deliver when your server gets the signed webhook.
      onSuccess={(receipt) => console.log("Paid", receipt.id)}
    >
      Pay
    </Pq402CheckoutButton>
  );
}`;

function customerLine({ customerFields: { email, reference } }: Target): string {
  const fields = [email === 'required' && 'email: "buyer@example.com"', reference === 'required' && 'reference: "ORDER-1"'].filter(Boolean);
  return fields.length ? `\n  customer: { ${fields.join(', ')} },` : '';
}
/** `DEFAULT_MAX_LAMPORTS` of the SDK, which this file doesn't load. A test compares them. */
export const SDK_LIMIT = 10_000_000n;
/** One call. On Mainnet it needs the payer's own wallet and a limit, which have no default. */
export function sdkSnippet(target: Target): string {
  const customer = customerLine(target);
  // `fulfillment` is what the purchase unlocked, already decrypted. `unlockKey` opens it again.
  const result = target.fulfillment ? '{ receipt, fulfillment, unlockKey }' : '{ receipt }';
  if (target.network !== MAINNET) {
    // Above its default limit the SDK refuses to pay, so the price has to be named.
    const options = `${BigInt(target.subtotal) > SDK_LIMIT ? `\n  maxLamports: ${target.subtotal}n,` : ''}${customer}`;
    return options ? `import { payCheckout } from "@pq402xyz/sdk";

const ${result} = await payCheckout("${target.url}", {${options}
});` : `import { payCheckout } from "@pq402xyz/sdk";

const ${result} = await payCheckout("${target.url}");`;
  }
  const limit = target.asset === 'USDC' ? 'maxUsdc' : 'maxLamports';
  return `import { deriveMlDsa65Keypair, hexToBytes, mainnetWalletFromSecretKey, payCheckout } from "@pq402xyz/sdk";${target.requireQavviCapsule ? '\nimport { createQavviBridgeReview } from "@pq402xyz/sdk/qavvi";' : ''}

// Real money. Mainnet transfers settle with Ed25519 today;
// ML-DSA-65 signs the payment authorization and archival receipt.
const ${result} = await payCheckout("${target.url}", {
  wallet: mainnetWalletFromSecretKey(hexToBytes(process.env.MAINNET_SECRET_KEY!)),
  authorizationKey: deriveMlDsa65Keypair(hexToBytes(process.env.AUTHORIZATION_SEED!)),
  ${limit}: ${target.subtotal}n,${customer}${target.requireQavviCapsule ? '\n  review: createQavviBridgeReview(),' : ''}
});`;
}
export const curlSnippet = ({ endpoint }: Target) => `curl -i ${endpoint}`;
