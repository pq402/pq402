'use client';
import { useState } from 'react';
import type { MerchantPayment, WebhookDelivery } from '@pq402xyz/sdk';
import type { PublicPayment } from '@/lib/pay-dashboard-client';
import { WEBHOOK_PROBLEMS } from '@/lib/pay-client';
import { formatDate, isMainnet, money, networkLabel, shorten, transactionLink } from '@/lib/pay-money';
import { Copy } from '../Code';
import css from '../page.module.css';
import own from './Dashboard.module.css';

const Amount = ({ payment }: { payment: PublicPayment }) => <span>{money(payment.amount, payment.asset, payment.network)}<small>{networkLabel(payment.network)}</small></span>;
const Wallet = ({ address, what }: { address: string; what: string }) => <span className={own.wallet}><code title={address}>{shorten(address)}</code><Copy text={address} what={what} /></span>;

function Transaction({ transaction, network }: { transaction: string; network: string }) {
  const link = transactionLink(transaction, network), outside = isMainnet(network);
  if (!link) return <code title={transaction}>{shorten(transaction)}</code>;
  return <a className={own.link} href={link} {...(outside && { target: '_blank', rel: 'noopener noreferrer' })}><code title={transaction}>{shorten(transaction)}</code><span className="sr-only">{outside ? ' (Solscan, opens in a new tab)' : ' (Transaction Inspector)'}</span></a>;
}

export function DashboardPayments({ payments, more, retry }: { payments: MerchantPayment[]; more: boolean; retry: (id: string) => Promise<void> }) {
  const duplicates = payments.filter((payment) => payment.duplicate).length;
  return (
    <section aria-labelledby="dash-payments">
      <h3 id="dash-payments" className="subtitle">Settled payments</h3>
      {duplicates > 0 && <p className={css.error}>{duplicates === 1 ? 'One payment came in for an order that was already paid or replaced. Don’t deliver for it.' : `${duplicates} payments came in for orders that were already paid or replaced. Don’t deliver for them.`} Refund the buyer from your own wallet.</p>}
      {payments.length ? (
        <table className={`${css.table} ${own.table}`}>
          <thead><tr><th scope="col">Paid</th><th scope="col">Amount</th><th scope="col">Buyer</th><th scope="col">Order</th><th scope="col">Transaction</th><th scope="col">Webhook</th></tr></thead>
          <tbody>
            {payments.map((payment) => (
              <tr key={payment.id}>
                <td><time dateTime={payment.settledAt}>{formatDate(payment.settledAt)}</time><small><a className={own.link} href={`/receipt/${payment.id}`}>Receipt<span className="sr-only">{` for ${money(payment.amount, payment.asset, payment.network)}`}</span></a></small></td>
                <td data-label="Amount"><span><Amount payment={payment} />{payment.duplicate && <b className={own.tag} data-alert>Refund this</b>}</span></td>
                <td data-label="Buyer"><Wallet address={payment.payer} what="the buyer’s address" /></td>
                <td data-label="Order"><Order payment={payment} /></td>
                <td data-label="Transaction"><Transaction transaction={payment.transaction} network={payment.network} /></td>
                <td data-label="Webhook"><Webhook delivery={payment.webhook} retry={() => retry(payment.id)} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <p className={own.empty}>{more ? 'No payments on this page. Load more to look further back.' : 'No payments yet. They appear here as soon as they settle.'}</p>}
    </section>
  );
}

function Order({ payment: { orderId, customer, checkoutId } }: { payment: MerchantPayment }) {
  return <span>{orderId ?? <code>{checkoutId}</code>}{customer?.email && <small>{customer.email}</small>}{customer?.reference && <small>{`Reference ${customer.reference}`}</small>}</span>;
}

function Webhook({ delivery, retry }: { delivery: WebhookDelivery | null; retry: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!delivery) return <span>None</span>;
  const { status, httpStatus, latencyMs, attempts, problem } = delivery;
  async function again() {
    setBusy(true); setError('');
    try { await retry(); } catch (e) { setError(e instanceof Error ? e.message : 'The webhook wasn’t sent. Try again.'); }
    finally { setBusy(false); }
  }
  return (
    <span>
      <span role="status">
        <span className={own.tag} data-on={status === 'delivered' || undefined} data-alert={status === 'failed' || undefined}>{{ delivered: 'Delivered', failed: 'Failed', pending: 'Pending' }[status]}</span>
        <small>{[httpStatus === null ? (attempts ? 'No answer' : 'Not sent yet') : `HTTP ${httpStatus}`, latencyMs !== null && `${latencyMs.toLocaleString('en-US')} ms`, attempts > 1 && `${attempts} attempts`].filter(Boolean).join(' · ')}</small>
        {problem && <small>{WEBHOOK_PROBLEMS[problem] ?? <code>{problem}</code>}</small>}
      </span>
      {status !== 'delivered' && <button type="button" className={css.copy} aria-disabled={busy} onClick={() => { if (!busy) void again(); }}>{busy ? 'Sending' : 'Retry webhook'}</button>}
      {error && <small role="alert">{error}</small>}
    </span>
  );
}

export function PublicPayments({ payments, more }: { payments: PublicPayment[]; more: boolean }) {
  return (
    <section aria-labelledby="dash-payments">
      <h3 id="dash-payments" className="subtitle">Settled payments</h3>
      {payments.length ? (
        <table className={`${css.table} ${own.table}`}>
          <thead><tr><th scope="col">Paid</th><th scope="col">Amount</th><th scope="col">Buyer</th><th scope="col">Transaction</th></tr></thead>
          <tbody>
            {payments.map((payment) => (
              <tr key={payment.transaction}>
                <td><time dateTime={payment.settledAt}>{formatDate(payment.settledAt)}</time></td>
                <td data-label="Amount"><Amount payment={payment} /></td>
                <td data-label="Buyer"><Wallet address={payment.payer} what="the buyer’s address" /></td>
                <td data-label="Transaction"><Transaction transaction={payment.transaction} network={payment.network} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <p className={own.empty}>{more ? 'No payments on this page. Load more to look further back.' : 'No PQ402 payments to this wallet yet.'}</p>}
    </section>
  );
}
