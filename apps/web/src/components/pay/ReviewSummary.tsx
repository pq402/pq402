import type { BridgeInstruction, QavviVerdict } from '@pq402xyz/sdk';
import { formatAmount, MAINNET } from '@/lib/pay-client';
import page from '../page.module.css';
import css from './Checkout.module.css';

/** What a passed Qavvi review says. The digest next to it was computed from the transaction, or is the one in the signed receipt. */
export function ReviewSummary({ verdict, transactionDigest, instructions }: { verdict: QavviVerdict; transactionDigest?: string; instructions?: BridgeInstruction[] }) {
  const same = transactionDigest === verdict.txDigest;
  return (
    <div className={css.review}>
      <dl className={css.facts}>
        <div><dt>Verdict ID</dt><dd><code>{verdict.verdictId}</code></dd></div>
        <div><dt>Policy hash</dt><dd><code>{verdict.policyHash}</code></dd></div>
        <div><dt>Reviewed</dt><dd><time dateTime={verdict.reviewedAt}>{verdict.reviewedAt.replace('T', ' ').replace(/\.\d+Z$/, ' UTC')}</time></dd></div>
        <div><dt>Transaction digest{same ? ', matches the transaction' : ', doesn’t match the transaction'}</dt><dd><code>{verdict.txDigest}</code></dd></div>
      </dl>
      {transactionDigest && !same && <p className={page.error} role="alert">This review is for another transaction. Don’t rely on it.</p>}
      {instructions && (
        <details>
          <summary>All {instructions.length} instructions of the transaction</summary>
          <ol>{instructions.map((item, i) => <li key={i}>{describe(item)}</li>)}</ol>
        </details>
      )}
    </div>
  );
}

function describe(item: BridgeInstruction) {
  switch (item.type) {
    case 'compute-unit-limit': return `Network fee: at most ${item.units.toLocaleString('en-US')} compute units`;
    case 'compute-unit-price': return `Network fee: ${Number(item.microLamports).toLocaleString('en-US')} micro-lamports for each unit`;
    case 'transfer': return <>Transfer {formatAmount(item.amount, item.asset, MAINNET)} to {item.asset === 'USDC' && 'the token account '}<code>{item.destination}</code></>;
    case 'memo': return <>Memo with the hash of the ML-DSA-65 authorization <code>{item.authorizationHash}</code></>;
  }
}
