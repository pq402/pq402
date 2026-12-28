import type { PublicCheckout } from '@pq402xyz/sdk';
import { EDGENET } from '@/lib/pay-client';
import { curlSnippet, sdkSnippet } from '@/lib/pay-client-snippets';
import { Code } from '../Code';
import css from './Checkout.module.css';

/** What an agent needs: the address that answers with HTTP 402, and one SDK call that pays it. */
export function AgentPay({ checkout, preview }: { checkout: PublicCheckout; preview: boolean }) {
  if (preview) return <div className={css.method}><p className={css.small}>Agents pay the same link over HTTP 402. The SDK call for yours appears here once the link is created.</p></div>;
  return (
    <div className={css.method}>
      <Code label="Pay with the SDK">{sdkSnippet(checkout)}</Code>
      <Code label="Get the price and terms">{curlSnippet(checkout)}</Code>
      <p className={css.small}>{checkout.network === EDGENET ? 'The SDK creates a temporary ML-DSA-44 wallet and funds it with test SOL. The HTTP 402 response carries the price and terms.'
        : 'Set the most your agent may pay, and the SDK refuses any higher price. PQ402 checks the signed transaction and sends it to Mainnet.'}</p>
    </div>
  );
}
