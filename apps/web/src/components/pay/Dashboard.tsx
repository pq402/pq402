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
import { useReady } from './use-ready';
import css from '../page.module.css';
import own from './Dashboard.module.css';

const KEEP = 'pq402-merchant-token';
const words = (error: unknown) => (error instanceof Error ? error.message : 'The dashboard didn’t load. Try again.');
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
  const form = useRef<HTMLFormElement>(null);
  const ready = useReady(() => {
    const at = (selector: string) => form.current?.querySelector<HTMLInputElement>(selector);
    setInput(at(`#${CSS.escape(`${id}-value`)}`)?.value ?? '');
    if (at('label + label input[type="radio"]')?.checked) setKind('wallet');
    setKeep(at('input[type="checkbox"]')?.checked ?? false);
  });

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
        else setError('That link has an incomplete merchant token. Paste the token below.');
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
      if (!isMerchantToken(value)) { setError('That isn’t a complete merchant token. It starts with pqm_ and has 47 characters.'); return; }
      void open({ kind, token: value }, 'open', keep);
    } else {
      if (isMerchantToken(value)) { setError('That is a merchant token, so it wasn’t sent. Choose “Merchant token” to use it.'); return; }
      if (!isWalletAddress(value)) { setError('That isn’t a Solana address. Paste all 32 to 44 characters.'); return; }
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
      setNote(`Saved ${rows.length} ${rows.length === 1 ? 'payment' : 'payments'}.${missing ? ` ${missing} without a receipt, because it didn’t load. Export again later.` : ''}${failed ? ` ${failed} with a receipt that didn’t pass its check.` : ''}`);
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
        <form ref={form} className={`${css.side} ${own.form}`} onSubmit={submit} aria-busy={busy === 'open'}>
          <fieldset className={css.choices}>
            <legend>Open with</legend>
            {([['token', 'Merchant token'], ['wallet', 'Wallet address']] as const).map(([value, label]) => (
              <label key={value}><input type="radio" name={`${id}-kind`} checked={kind === value} onChange={() => { setKind(value); setInput(''); setError(''); }} /><span>{label}</span></label>
            ))}
          </fieldset>
          <div className={css.field}>
            <label htmlFor={`${id}-value`}>{kind === 'token' ? 'Merchant token' : 'Wallet address'}</label>
            <input id={`${id}-value`} key={kind} className={`${css.input} ${own.line}`} type={kind === 'token' ? 'password' : 'text'} value={input} onChange={(e) => { setInput(e.target.value); setError(''); }}
              placeholder={kind === 'token' ? 'pqm_…' : 'Solana address'} aria-describedby={`${id}-help`} aria-invalid={Boolean(error) || undefined} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} required />
          </div>
          <p id={`${id}-help`} className={css.note}>{kind === 'token'
            ? 'You got it when you created your first link. This page forgets it when you leave, unless you tick the box.'
            : 'Read-only · No signature. Shows the public payments and links of any wallet.'}</p>
          {kind === 'token' && <label className={own.check}><input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} /><span>Remember until this tab is closed</span></label>}
          {error && <p className={css.error} role="alert">{error}</p>}
          <button className={css.button} disabled={!ready || busy === 'open'}>{busy === 'open' ? 'Opening' : 'Open dashboard'}</button>
        </form>
        <div className={css.main}>
          <h2 className="title">What the dashboard shows</h2>
          <dl className={`${css.rows} ${own.guide}`}>
            <div><dt>With the merchant token</dt><dd>Manage your checkout links and sessions, and pause a link at any time. Follow each payment from the buyer to your webhook. Export CSV or JSON for your accounts, with the ML-DSA-65 proof of each payment.</dd></div>
            <div><dt>With a wallet address</dt><dd>See settled payments to that wallet and the public links that pay it. Invoices, receipts, order IDs and buyer details stay private.</dd></div>
            <div><dt>Where the money goes</dt><dd>Payments go straight to your wallet, and PQ402 never holds them. The merchant token can’t move money or change where a link pays.</dd></div>
          </dl>
          <p className={css.note}>You get a token when you <a href="/pay">create your first checkout link</a>.</p>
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
          <button type="button" className={css.button} data-quiet onClick={leave}>{merchant ? 'Forget token' : 'Look up another wallet'}</button>
        </div>
      </div>
      <p role="status" className={`${css.note} ${own.progress}`}>{note}</p>
      {error && <p className={css.error} role="alert">{error}</p>}
      {!merchant && <p className={css.error}>Read-only · No signature. Anyone can create a link that pays this wallet, so the links below may not be the owner’s.</p>}
      {data.view === 'merchant' ? (
        <>
          <DashboardPayments payments={data.payments} more={Boolean(data.nextCursor)} retry={retry} />
          <DashboardLinks links={data.links} more={Boolean(data.nextCursor)} toggle={toggle} replace={replace} />
          <DashboardSessions sessions={data.sessions} replace={replace} />
        </>
      ) : (
        <><PublicPayments payments={data.payments} more={Boolean(data.nextCursor)} /><PublicLinks links={data.links} more={Boolean(data.nextCursor)} /></>
      )}
      {data.nextCursor && <div className={css.actions}><button type="button" className={css.button} data-quiet disabled={Boolean(busy)} onClick={() => void more()}>{busy === 'more' ? 'Loading' : 'Load more'}</button></div>}
    </div>
  );
}
