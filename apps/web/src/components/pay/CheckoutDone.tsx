'use client';
import { useEffect, useRef, useState } from 'react';
import { formatAmount, safeUrl } from '@/lib/pay-client';
import type { SavedPayment } from '@/lib/pay-client-store';
import { keptUnlockKey } from '@/lib/pay-client-store';
import { ReviewSummary } from './ReviewSummary';
import { Unlock } from './Unlock';
import page from '../page.module.css';
import css from './Checkout.module.css';

const REDIRECT_SECONDS = 8;

export function download(name: string, value: unknown): void {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url; link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** After the payment. `ms` was measured in this tab, or is null if it can't be. */
export function Done({ record, ms, embed, back, merchantName, again }: { record: Extract<SavedPayment, { state: 'paid' }>; ms: number | null; embed: boolean; /** A checkout in another site's window opened this one and has the result. */ back: boolean; merchantName: string; again?: () => void }) {
  const { order, receipt, id } = record.receipt;
  const [kept, setKept] = useState(false);
  const target = safeUrl(record.redirectUrl);
  const waiting = record.credit !== null && !kept;
  const unlocks = order.fulfillmentKey !== undefined;
  /** Starting over in a browser that keeps nothing would delete the only copy. */
  const wouldLose = () => waiting || Boolean(record.unlockKey && !keptUnlockKey(record.unlockKey.fulfillmentKey));
  return (
    <div className={css.state}>
      <svg className={css.tick} viewBox="0 0 48 48" aria-hidden><circle cx="24" cy="24" r="23" /><path d="m15 25 6 6 13-14" /></svg>
      <h2 className="title" role="status">Paid {formatAmount(receipt.fields.amount, order.asset, order.network)}</h2>
      <p>to {merchantName}. This browser checked the receipt’s ML-DSA-65 signature.{ms !== null && ` ${(ms / 1000).toFixed(1)} s from your click to the receipt, measured in this tab.`}</p>
      {unlocks && <Unlock purchase={record.receipt} unlockKey={record.unlockKey} envelope={record.envelope} fresh />}
      {record.credit && (
        <div className={css.credit}>
          <h3>Save your credit key now</h3>
          <p>This is the only copy. It signs the vouchers that spend your credit. PQ402 and the seller don’t have it and can’t replace it. Closing this tab deletes it.</p>
          <button type="button" className={page.button} onClick={() => {
            const { seed, open } = record.credit!;
            download(`pq402-credit-${order.creditSessionId!.slice(0, 8)}.json`, { type: 'pq402-credit-key', sessionId: order.creditSessionId, seller: open.fields.facilitator, network: open.fields.network, cap: open.fields.cap, expiresAt: open.fields.expiresAt, seed, open, receiptId: id });
            setKept(true);
          }}>{kept ? 'Download it again' : 'Download the credit key'}</button>
        </div>
      )}
      {receipt.fields.qavviVerdict && (
        <div className={css.reviewed}>
          <h3>Qavvi Capsule review, named in the receipt</h3>
          <ReviewSummary verdict={receipt.fields.qavviVerdict} transactionDigest={receipt.fields.transactionDigest} />
          {record.review && <p className={css.small}>Only this tab has the review’s evidence. <button type="button" className={css.textButton} onClick={() => download(`pq402-qavvi-review-${id.slice(0, 8)}.json`, record.review)}>Download it</button> to check it later on /verify.</p>}
        </div>
      )}
      <div className={page.actions}>
        <a className={page.button} data-quiet={record.credit || unlocks ? '' : undefined} href={`/receipt/${id}`} target={embed ? '_blank' : undefined} rel={embed ? 'noopener' : undefined}>View the receipt</a>
        <button type="button" className={page.button} data-quiet onClick={() => download(`pq402-receipt-${id.slice(0, 8)}.json`, { ...record.receipt, ...(record.details && { customer: { ...record.details.details, salt: record.details.salt } }) })}>Download JSON</button>
      </div>
      {record.details && <p className={css.small}>The download also has your own details and the salt of their hash. The public receipt page has neither.</p>}
      {back && <p className={css.small}>You can close this window and go back to the one that you came from.</p>}
      {target && !back && (embed
        // The site around this window decides where it goes. This only offers the way.
        ? <p className={css.small}><a href={target.href} target="_top" rel="noreferrer">Continue to {target.host}</a></p>
        : <Redirect url={target} hold={waiting} stay={unlocks} />)}
      {again && <button type="button" className={css.textButton} onClick={() => { if (!wouldLose() || window.confirm('The key of this purchase isn’t saved. Delete it and start over?')) again(); }}>Make another payment</button>}
    </div>
  );
}

/** Counts down in the open, says where it goes, and can be stopped. It waits while a credit key isn't saved, and doesn't leave by itself what was just unlocked. */
function Redirect({ url, hold, stay }: { url: URL; hold: boolean; stay: boolean }) {
  const [left, setLeft] = useState(REDIRECT_SECONDS);
  const [stopped, setStopped] = useState(stay);
  const gone = useRef(false);
  useEffect(() => {
    if (stopped || hold) return;
    if (left === 0) { if (!gone.current) { gone.current = true; window.location.assign(url.href); } return; }
    const timer = setTimeout(() => setLeft(left - 1), 1_000);
    return () => clearTimeout(timer);
  }, [left, stopped, hold, url.href]);
  const running = !stopped && !hold;
  return (
    <div className={css.redirect}>
      <p role={running ? 'timer' : undefined}>{hold ? <>Save the key first. Then you can go on to <b>{url.host}</b>.</> : running ? <>Going to <b>{url.host}</b> in {left} s</> : <>You can go on to <b>{url.host}</b>.</>}</p>
      <div className={page.actions}>
        <a className={page.button} data-quiet href={url.href} rel="noreferrer">Go now</a>
        {running && <button type="button" className={page.button} data-quiet onClick={() => setStopped(true)}>Stay here</button>}
      </div>
    </div>
  );
}
