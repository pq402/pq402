import type { PublicCheckout } from '@pq402xyz/sdk';
import { EDGENET } from '@/lib/pay-client';
import { curlSnippet, sdkSnippet } from '@/lib/pay-client-snippets';
import { Code } from '../Code';
import css from './Checkout.module.css';

/** What an agent needs: the address that answers with HTTP 402, and one SDK call that pays it. */
export function AgentPay({ checkout, preview }: { checkout: PublicCheckout; preview: boolean }) {
  if (preview) return <div className={css.method}><p className={css.small}>Your link gets an HTTP 402 address here, and one SDK call that pays it.</p></div>;
  return (
    <div className={css.method}>
      <Code label="Pay with the SDK">{sdkSnippet(checkout)}</Code>
      <Code label="See the HTTP 402 terms">{curlSnippet(checkout)}</Code>
      <p className={css.small}>{checkout.network === EDGENET ? 'The SDK makes a temporary ML-DSA-44 wallet and gets test SOL for it. The terms are in the 402 answer and in its PAYMENT-REQUIRED header.'
        : 'The SDK refuses any price above the limit you set. PQ402 checks the signed transaction and sends it.'}</p>
    </div>
  );
}
