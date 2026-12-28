'use client';
import { useState } from 'react';
import type { CheckoutMode, PaymentLinkStatus, PublicCheckout } from '@pq402xyz/sdk';
import type { MerchantLink, MerchantSession, PublicLink } from '@/lib/pay-dashboard-client';
import { formatDate, money, networkLabel } from '@/lib/pay-money';
import { DashboardUnlock, type Replace } from './DashboardUnlock';
import { Copy } from '../Code';
import css from '../page.module.css';
import own from './Dashboard.module.css';

const MODES: Record<CheckoutMode, string> = { product: 'Product', invoice: 'Invoice', 'agent-credits': 'Prepaid API credit' };
const STATUS: Record<PublicCheckout['status'], string> = { active: 'Active', paused: 'Paused', open: 'Open', processing: 'Processing', paid: 'Paid', expired: 'Expired', replaced: 'Replaced' };
const Status = ({ status }: { status: PublicCheckout['status'] }) => <span className={own.tag} data-on={status === 'active' || status === 'paid' || undefined}>{STATUS[status]}</span>;

function What({ item }: { item: Pick<PublicCheckout, 'id' | 'title' | 'mode'> & { invoiceNumber?: string | null } }) {
  return <><a className={own.name} href={`/pay/${item.id}`}>{item.title}</a><small>{MODES[item.mode]}{item.invoiceNumber ? ` ${item.invoiceNumber}` : ''} · <code>{item.id}</code></small></>;
}

export function DashboardLinks({ links, more, toggle, replace }: { links: MerchantLink[]; more: boolean; toggle: (id: string, status: PaymentLinkStatus) => Promise<void>; replace: Replace }) {
  return (
    <section aria-labelledby="dash-links">
      <h3 id="dash-links" className="subtitle">Checkout links</h3>
      {links.length ? (
        <table className={`${css.table} ${own.table}`}>
          <thead><tr><th scope="col">Link</th><th scope="col">Price</th><th scope="col" data-num>Payments</th><th scope="col">Webhook</th><th scope="col">Status</th><th scope="col"><span className="sr-only">Address</span></th></tr></thead>
          <tbody>
            {links.map((link) => (
              <tr key={link.id}>
                <td><What item={link} />{link.fulfillment && <DashboardUnlock item={link} replace={replace} />}</td>
                <td data-label="Price"><span>{money(link.subtotal, link.asset, link.network)}<small>{networkLabel(link.network)}</small></span></td>
                <td data-num data-label="Payments">{link.paidCount.toLocaleString('en-US')}</td>
                <td data-label="Webhook">{link.webhook ? 'On' : 'Off'}</td>
                <td data-label="Status"><Switch link={link} toggle={toggle} /></td>
                <td><Copy text={link.url} label="Copy link" what={`the address of ${link.title}`} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <p className={own.empty}>{more ? 'No checkout links on this page. Load more to see older ones.' : <>No checkout links yet. <a href="/pay">Create one</a> with this merchant token.</>}</p>}
    </section>
  );
}

/** Says what the server answered, not what was clicked. */
function Switch({ link, toggle }: { link: MerchantLink; toggle: (id: string, status: PaymentLinkStatus) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const active = link.status === 'active';
  async function flip() {
    setBusy(true); setError('');
    try { await toggle(link.id, active ? 'paused' : 'active'); } catch (e) { setError(e instanceof Error ? e.message : 'The link wasn’t changed. Try again.'); }
    finally { setBusy(false); }
  }
  return (
    <span>
      <button type="button" role="switch" aria-checked={active} aria-label={`Accept payments for ${link.title}`} className={own.switch} aria-disabled={busy} onClick={() => { if (!busy) void flip(); }}>
        <i aria-hidden /><span>{busy ? 'Saving' : active ? 'Active' : 'Paused'}</span>
      </button>
      {error && <small role="alert">{error}</small>}
    </span>
  );
}

export function DashboardSessions({ sessions, replace }: { sessions: MerchantSession[]; replace: Replace }) {
  if (!sessions.length) return null;
  return (
    <section aria-labelledby="dash-sessions">
      <h3 id="dash-sessions" className="subtitle">Checkout sessions</h3>
      <table className={`${css.table} ${own.table}`}>
        <thead><tr><th scope="col">Session</th><th scope="col">Order</th><th scope="col">Price</th><th scope="col">Created</th><th scope="col">Status</th></tr></thead>
        <tbody>
          {sessions.map((session) => (
            <tr key={session.id}>
              <td><What item={session} />{session.fulfillment && <DashboardUnlock item={session} replace={replace} />}</td>
              <td data-label="Order">{session.orderId ?? 'None'}</td>
              <td data-label="Price"><span>{money(session.subtotal, session.asset, session.network)}<small>{networkLabel(session.network)}</small></span></td>
              <td data-label="Created">{formatDate(session.createdAt)}</td>
              <td data-label="Status"><Status status={session.status} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export function PublicLinks({ links, more }: { links: PublicLink[]; more: boolean }) {
  return (
    <section aria-labelledby="dash-links">
      <h3 id="dash-links" className="subtitle">Checkout links that pay this wallet</h3>
      {links.length ? (
        <table className={`${css.table} ${own.table}`}>
          <thead><tr><th scope="col">Link</th><th scope="col">Price</th><th scope="col">Status</th></tr></thead>
          <tbody>
            {links.map((link) => (
              <tr key={link.id}>
                <td><What item={link} /></td>
                <td data-label="Price"><span>{money(link.subtotal, link.asset, link.network)}<small>{networkLabel(link.network)}</small></span></td>
                <td data-label="Status"><Status status={link.status} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <p className={own.empty}>{more ? 'No checkout links on this page. Load more to see older ones.' : 'No checkout links pay this wallet yet.'}</p>}
    </section>
  );
}
