import type { CheckoutReceipt } from '@pq402xyz/sdk';
import { site } from '@/config/site';
import { formatDate, isMainnet, money, networkLabel, transactionLink } from '@/lib/pay-money';
import { Mark, Wordmark } from '../ui';
import css from '../page.module.css';
import { Unlock } from './Unlock';
import { ReceiptProof } from './ReceiptProof';
import own from './Receipt.module.css';

const percent = (bps: number) => `${(bps / 100).toFixed(2).replace(/\.?0+$/, '')}%`;

/** The invoice on the left, the proof next to it. On paper the proof follows the invoice. All seller text is plain text. */
export function ReceiptSheet({ data }: { data: CheckoutReceipt }) {
  const { order, receipt: { fields } } = data;
  const cash = (amount: string) => money(amount, order.asset, order.network);
  const mainnet = isMainnet(order.network);
  const link = transactionLink(fields.transaction, order.network);
  const path = `${site.domain}/receipt/${data.id}`;
  return (
    <div className={own.page}>
      <article className={own.sheet} aria-labelledby="receipt-title">
        <header className={own.head}>
          <p className={own.brand}><Mark /><Wordmark /></p>
          <p className={own.network}>{networkLabel(order.network)}</p>
          <h1 id="receipt-title" className="title">{`Receipt from ${order.merchantName}`}</h1>
          <p className={own.total}>{cash(order.total)}</p>
          <p className={css.note}>Paid <time dateTime={fields.settledAt}>{formatDate(fields.settledAt)}</time></p>
        </header>

        <section aria-label="Order">
          <h2 className="subtitle">{order.title}</h2>
          <table className={`${css.table} ${own.lines}`}>
            <thead><tr><th scope="col">Item</th><th scope="col" data-num>Quantity</th><th scope="col" data-num>Price</th><th scope="col" data-num>Amount</th></tr></thead>
            <tbody>
              {order.lineItems.map((line, i) => (
                <tr key={i}>
                  <td>{line.description}</td>
                  <td data-num data-label="Quantity">{line.quantity.toLocaleString('en-US')}</td>
                  <td data-num data-label="Price">{cash(line.unitAmount)}</td>
                  <td data-num data-label="Amount">{cash((BigInt(line.quantity) * BigInt(line.unitAmount)).toString())}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <dl className={own.sums}>
            <div><dt>Subtotal</dt><dd>{cash(order.subtotal)}</dd></div>
            {order.discount !== '0' && <div><dt>Discount</dt><dd>{`−${cash(order.discount)}`}</dd></div>}
            <div data-total><dt>Total paid</dt><dd>{cash(order.total)}</dd></div>
          </dl>
        </section>

        {order.fulfillmentKey && <Unlock purchase={data} />}

        <dl className={`${css.rows} ${own.facts}`}>
          {order.invoiceNumber && <div><dt>Invoice number</dt><dd>{order.invoiceNumber}</dd></div>}
          <div><dt>Seller</dt><dd>{order.merchantName}<br /><span className={css.note}>PQ402 hasn’t verified this seller.</span></dd></div>
          {order.splits ? (
            <div><dt>Paid to</dt><dd><ul className={own.splits}>{order.splits.map((split) => (
              <li key={split.payTo}><code>{split.payTo}</code><span>{`${percent(split.bps)}, ${cash(split.amount)}`}</span></li>
            ))}</ul></dd></div>
          ) : <div><dt>Paid to</dt><dd data-mono>{order.payTo}</dd></div>}
          <div><dt>Paid by</dt><dd data-mono>{fields.payer}</dd></div>
          <div><dt>Transaction</dt><dd data-mono>{link
            ? <a className={own.link} href={link} {...(mainnet && { target: '_blank', rel: 'noopener noreferrer' })}>{fields.transaction}<span className="sr-only">{mainnet ? ' (Solscan, opens in a new tab)' : ' (TxV2 inspector)'}</span></a>
            : fields.transaction}</dd></div>
          {order.creditSessionId && <div><dt>Credit session</dt><dd><code>{order.creditSessionId}</code><br /><span className={css.note}>Prepaid credit for the seller’s own API. The seller honors it, and PQ402 doesn’t refund it.</span></dd></div>}
          {order.customerCommitment && <div><dt>Customer details</dt><dd><code>{order.customerCommitment}</code><br /><span className={css.note}>A salted SHA-256 hash. Only the buyer and the seller have the details behind it.</span></dd></div>}
          {order.fulfillmentCommitment && <div><dt>Instant access</dt><dd><code>{order.fulfillmentCommitment}</code><br /><span className={css.note}>A salted SHA-256 hash of what was sold. It opens only with the buyer’s unlock key.</span></dd></div>}
          {fields.qavviVerdict && <>
            <div><dt>Qavvi Capsule review</dt><dd>Verdict <code>{fields.qavviVerdict.verdictId}</code><br /><time dateTime={fields.qavviVerdict.reviewedAt}>{formatDate(fields.qavviVerdict.reviewedAt)}</time><br /><span className={css.note}>Optional integration with @qavvi/capsules, a separate project. It reviewed the payment’s terms through a stand-in transfer before the wallet signed. PQ402 checked that this verdict fits the payment and its exact transaction, and never saw the review itself.</span></dd></div>
            <div><dt>Policy hash</dt><dd><code>{fields.qavviVerdict.policyHash}</code><br /><span className={css.note}>SHA-256 over the reviewed policy: the network, the payer, each recipient and the most that may move.</span></dd></div>
          </>}
          {fields.qavviCapsuleReview && <div><dt>Review digest</dt><dd><code>{fields.qavviCapsuleReview}</code><br /><span className={css.note}>{fields.qavviVerdict ? 'SHA-256 over the review’s evidence, which only the payer has.' : 'Optional integration with @qavvi/capsules, a separate project. The payer’s authorization names this review of the payment’s terms, made through a stand-in transfer. PQ402 didn’t check it.'}</span></dd></div>}
          {fields.transactionDigest && <div><dt>Transaction digest</dt><dd><code>{fields.transactionDigest}</code><br /><span className={css.note}>SHA-256 over the transaction’s message, without the authorization hash in its memo. The payer’s ML-DSA-65 authorization names it, and PQ402 compared it with the finalized bytes.</span></dd></div>}
        </dl>

        <footer className={own.foot}>
          <p>This is a payment receipt, not a tax document. The payment went straight from the payer to the seller. PQ402 never held it and can’t refund it.</p>
          <p>{mainnet
            ? 'Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.'
            : 'Solana Edgenet · Test SOL. This was a test payment, and the money has no value.'}</p>
          <p className={own.address}>{path}</p>
        </footer>
      </article>
      <ReceiptProof data={data} />
    </div>
  );
}
