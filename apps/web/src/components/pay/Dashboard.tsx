'use client';
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { FulfillmentInput, PaymentLinkStatus } from '@pq402xyz/sdk';
import {
  collectPayments, isMerchantToken, isWalletAddress, loadPage, mergePages, retryWebhook, setFulfillment, setLinkStatus,
  type Access, type DashboardPage, type MerchantPage,
} from '@/lib/pay-dashboard-client';
import { exportFileName, paymentsCsv, paymentsJson, saveFile } from '@/lib/pay-export';
import { DashboardLinks, DashboardSessions, PublicLinks } from './DashboardLinks';
import { DashboardPayments, PublicPayments } from './DashboardPayments';
import css from '../page.module.css';
import own from './Dashboard.module.css';

const KEEP = 'pq402-merchant-token';
const words = (error: unknown) => (error instanceof Error ? error.message : 'Something went wrong. Try again.');
/** Storage can be blocked, and then the token is simply not kept. */
const storage = {
  read: () => { try { return sessionStorage.getItem(KEEP); } catch { return null; } },
  write: (token: string | null) => { try { if (token) sessionStorage.setItem(KEEP, token); else sessionStorage.removeItem(KEEP); } catch { /* Not kept. */ } },
};
/** A link may carry the token behind the #, which browsers don't send. It is taken out of the address bar at once. */
function takeToken(): string | null {
  const token = new URLSearchParams(window.location.hash.slice(1)).get('token');
  if (token !== null) window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
  return token;
}

export function Dashboard() {
  const id = useId();
  const [kind, setKind] = useState<Access['kind']>('token');
  const [input, setInput] = useState('');
  const [keep, setKeep] = useState(false);
  const [access, setAccess] = useState<Access | null>(null);
  const [data, setData] = useState<DashboardPage | null>(null);
  const [busy, setBusy] = useState<'' | 'open' | 'refresh' | 'more' | 'export'>('');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  /** Counts what the visitor starts, so a late answer can't replace a newer one or show an account that was closed. */
  const turn = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);

  const open = useCallback(async (next: Access, why: 'open' | 'refresh', remember?: boolean) => {
    const mine = ++turn.current;
    setBusy(why); setError(''); setNote('');
    if (why === 'open') setData(null);
    try {
      const page = await loadPage(next);
      if (mine !== turn.current) return;
      setData(page); setAccess(next);
      if (why === 'open') {
        setInput('');
        if (next.kind === 'token') storage.write(remember ? next.token : null);
        requestAnimationFrame(() => heading.current?.focus());
      }
    } catch (e) { if (mine === turn.current) setError(words(e)); }
    finally { if (mine === turn.current) setBusy(''); }
  }, []);

  useEffect(() => {
    const start = () => {
      const handed = takeToken();
      if (handed !== null) {
        if (isMerchantToken(handed)) void open({ kind: 'token', token: handed }, 'open', false);
        else setError('The link you opened doesn’t hold a complete merchant token.');
        return true;
      }
      return false;
    };
    if (!start()) {
      const kept = storage.read();
      if (kept && isMerchantToken(kept)) { setKeep(true); void open({ kind: 'token', token: kept }, 'open', true); }
    }
    const changed = () => { start(); };
    window.addEventListener('hashchange', changed);
    return () => window.removeEventListener('hashchange', changed);
  }, [open]);

  function submit(event: FormEvent) {
    event.preventDefault();
    const value = input.trim();
    if (kind === 'token') {
      if (!isMerchantToken(value)) { setError('A merchant token is pqm_ and 43 more characters. You got it when you made your first link.'); return; }
      void open({ kind, token: value }, 'open', keep);
    } else {
      if (isMerchantToken(value)) { setError('That is a merchant token, and it was not sent. Choose “Merchant token” to use it.'); return; }
      if (!isWalletAddress(value)) { setError('That isn’t a Solana wallet address.'); return; }
      void open({ kind, wallet: value }, 'open');
    }
  }
  function leave() {
    turn.current++;
    storage.write(null);
    setAccess(null); setData(null); setBusy(''); setError(''); setNote(''); setInput(''); setKeep(false);
    requestAnimationFrame(() => document.getElementById(`${id}-value`)?.focus());
  }
  async function more() {
    if (!access || !data?.nextCursor) return;
    const mine = ++turn.current;
    setBusy('more'); setError('');
    try {
      const page = await loadPage(access, data.nextCursor);
      if (mine === turn.current) setData((shown) => (shown ? mergePages(shown, page) : page));
    } catch (e) { if (mine === turn.current) setError(words(e)); }
    finally { if (mine === turn.current) setBusy(''); }
  }
  async function save(type: 'csv' | 'json') {
    if (access?.kind !== 'token') return;
    const mine = ++turn.current;
    setBusy('export'); setError(''); setNote('Reading your payments.');
    try {
      const rows = await collectPayments(access.token, (done, total) => {
        if (mine === turn.current) setNote(total === null ? `Read ${done} payments so far.` : `Checked ${done} of ${total} receipts.`);
      });
      if (mine !== turn.current) return;
      const info = { exportedAt: new Date().toISOString(), origin: window.location.origin };
      saveFile(exportFileName(info.exportedAt, type), type === 'csv' ? paymentsCsv(rows, info) : paymentsJson(rows, info));
      const missing = rows.filter((row) => !row.proof).length;
      const failed = rows.filter((row) => row.proof && row.proof.status !== 'genuine' && row.proof.status !== 'local').length;
      setNote(`Saved ${rows.length} ${rows.length === 1 ? 'payment' : 'payments'}.${missing ? ` ${missing} without a receipt, because it couldn’t be loaded. Try again later.` : ''}${failed ? ` ${failed} with a receipt that didn’t pass its check.` : ''}`);
    } catch (e) { if (mine === turn.current) { setError(words(e)); setNote(''); } }
    finally { if (mine === turn.current) setBusy(''); }
  }

  const patch = (change: (page: MerchantPage) => MerchantPage) => setData((page) => (page?.view === 'merchant' ? change(page) : page));
  async function toggle(linkId: string, status: PaymentLinkStatus) {
    if (access?.kind !== 'token') return;
    const link = await setLinkStatus(access.token, linkId, status);
    patch((page) => ({ ...page, links: page.links.map((item) => (item.id === linkId ? { ...item, ...link } : item)) }));
  }
  async function replace(id: string, fulfillment: FulfillmentInput | null) {
    if (access?.kind !== 'token') return;
    const next = await setFulfillment(access.token, id, fulfillment);
    const update = <T extends { id: string }>(items: T[]) => items.map((item) => (item.id === id ? { ...item, ...next } : item));
    patch((page) => ({ ...page, links: update(page.links), sessions: update(page.sessions) }));
  }
  async function retry(paymentId: string) {
    if (access?.kind !== 'token') return;
    const webhook = await retryWebhook(access.token, paymentId);
    patch((page) => ({ ...page, payments: page.payments.map((item) => (item.id === paymentId ? { ...item, webhook } : item)) }));
  }

  if (!access || !data) {
    return (
      <div className={css.row}>
        <form className={`${css.side} ${own.form}`} onSubmit={submit} aria-busy={busy === 'open'}>
          <fieldset className={css.choices}>
            <legend>Look up by</legend>
            {([['token', 'Merchant token'], ['wallet', 'Wallet address']] as const).map(([value, label]) => (
              <label key={value}><input type="radio" name={`${id}-kind`} checked={kind === value} onChange={() => { setKind(value); setInput(''); setError(''); }} /><span>{label}</span></label>
            ))}
          </fieldset>
          <div className={css.field}>
            <label htmlFor={`${id}-value`}>{kind === 'token' ? 'Merchant token' : 'Wallet address'}</label>
            <input id={`${id}-value`} key={kind} className={`${css.input} ${own.line}`} type={kind === 'token' ? 'password' : 'text'} value={input} onChange={(e) => { setInput(e.target.value); setError(''); }}
              placeholder={kind === 'token' ? 'pqm_…' : 'The wallet that gets paid'} aria-describedby={`${id}-help`} aria-invalid={Boolean(error) || undefined} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} required />
          </div>
          {kind === 'token' && <label className={own.check}><input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} /><span>Keep for this tab, until it is closed</span></label>}
          <button className={css.button} disabled={busy === 'open'}>{busy === 'open' ? 'Opening' : 'Open dashboard'}</button>
          <p id={`${id}-help`} className={css.note}>{kind === 'token'
            ? 'You got it once, when you made your first link. It is sent only as a header to PQ402, and stays in this page’s memory unless you keep it.'
            : 'Read-only · No signature. A wallet address is public, so this shows only what anyone can already see.'}</p>
          {error && <p className={css.error} role="alert">{error}</p>}
        </form>
        <div className={css.main}>
          <h2 className="title">What you get</h2>
          <dl className={css.rows}>
            <div><dt>With the merchant token</dt><dd>Your links and checkout sessions, with a switch to pause a link. Settled payments, with the buyer, the transaction and how your webhook answered. Files for your accounting, with the ML-DSA-65 proof of each payment.</dd></div>
            <div><dt>With a wallet address</dt><dd>Settled payments to that wallet, and its public links. No invoices, receipts, order IDs or customer details.</dd></div>
            <div><dt>What the token can’t do</dt><dd>It can’t move money or change where a link pays. Payments go straight to your wallet, and PQ402 never holds them.</dd></div>
          </dl>
          <p className={css.note}>No token yet? You get one when you <a href="/pay">create a payment link</a>.</p>
        </div>
      </div>
    );
  }

  const merchant = access.kind === 'token';
  return (
    <div className={own.board} aria-busy={Boolean(busy)}>
      <div className={own.top}>
        <div>
          <h2 ref={heading} tabIndex={-1} className="title">{merchant ? 'Your payments' : 'Public view'}</h2>
          {access.kind === 'wallet' && <p className={own.wallet}><code>{access.wallet}</code></p>}
        </div>
        <div className={css.actions}>
          {merchant && <button type="button" className={css.button} disabled={Boolean(busy)} onClick={() => void save('csv')}>Export CSV</button>}
          {merchant && <button type="button" className={css.button} data-quiet disabled={Boolean(busy)} onClick={() => void save('json')}>Export JSON</button>}
          <button type="button" className={css.button} data-quiet disabled={Boolean(busy)} onClick={() => void open(access, 'refresh')}>{busy === 'refresh' ? 'Refreshing' : 'Refresh'}</button>
          <button type="button" className={css.button} data-quiet onClick={leave}>{merchant ? 'Forget token' : 'Look up another'}</button>
        </div>
      </div>
      <p role="status" className={`${css.note} ${own.progress}`}>{note}</p>
      {error && <p className={css.error} role="alert">{error}</p>}
      {!merchant && <p className={css.error}>Read-only · No signature. Anyone can create a link that pays any wallet, so a link listed here wasn’t necessarily made by the wallet’s owner. Invoices, receipts, order IDs and customer details are never shown without the merchant token.</p>}
      {data.view === 'merchant' ? (
        <>
          <DashboardPayments payments={data.payments} more={Boolean(data.nextCursor)} retry={retry} />
          <DashboardLinks links={data.links} toggle={toggle} replace={replace} />
          <DashboardSessions sessions={data.sessions} replace={replace} />
        </>
      ) : (
        <><PublicPayments payments={data.payments} /><PublicLinks links={data.links} /></>
      )}
      {data.nextCursor && <div className={css.actions}><button type="button" className={css.button} data-quiet disabled={Boolean(busy)} onClick={() => void more()}>{busy === 'more' ? 'Loading' : 'Load more'}</button></div>}
    </div>
  );
}
