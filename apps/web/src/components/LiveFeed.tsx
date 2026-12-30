'use client';
import { useEffect, useRef, useState } from 'react';
import { feed as words } from '@/content/home';
import type { Feed, FeedItem } from '@/lib/feed';
import { loadSdk, runLivePayment, SETTLED_EVENT, type PaymentStep, type Settled } from '@/lib/live-payment';
import { receiptPath, transactionPath } from '@/lib/receipt-link';
import { recheckTestNetwork, useTestNetwork } from '@/lib/test-network-client';
import { feedNotice } from '@/lib/test-network-rules';
import { useLive } from './tools/use-live';
import { Heading, Unbroken } from './ui';
import css from './LiveFeed.module.css';

const EVERY_MS = 10_000;
const STEPS: Record<PaymentStep, string> = {
  key: 'Making a wallet', faucet: 'Getting test SOL', challenge: 'Asking for the price', settle: 'Settling on the test network', proof: 'Checking the receipt',
};
const inspect = (id: string) => `/inspector?tx=${id}`;

/** Real settlements from /api/v1/feed. `rows` is how many to show; the API keeps 25. */
export function LiveFeed({ rows, more }: { rows: number; more?: boolean }) {
  const root = useRef<HTMLElement>(null);
  const [near, setNear] = useState(false);
  const { data, failed, refresh } = useLive<Feed>('/api/v1/feed', near, EVERY_MS);
  const [step, setStep] = useState<PaymentStep | 'start' | null>(null);
  const [error, setError] = useState('');
  /** The last settlement made on this page, by the button or the demo above. */
  const [mine, setMine] = useState('');
  /** Links to the receipts of payments made on this page. The feed itself holds no receipts, because they name the payer and what was bought. */
  const [receipts, setReceipts] = useState<Record<string, string>>({});
  const [late, setLate] = useState(false);
  const [now, setNow] = useState(0);
  const { state } = useTestNetwork();
  const off = state !== 'up';
  const busy = useRef(false);

  // Only asks for the feed while it is on screen, or about to be.
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setNear(Boolean(entry?.isIntersecting)), { rootMargin: '400px 0px' });
    if (root.current) observer.observe(root.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!near) return;
    const tick = () => setNow(Date.now());
    tick();
    const timer = setInterval(tick, 5_000);
    return () => clearInterval(timer);
  }, [near, data]);
  useEffect(() => {
    const settled = (event: Event) => {
      const { transaction, receipt } = (event as CustomEvent<Settled>).detail;
      setMine(transaction); setLate(false);
      setReceipts((all) => ({ ...all, [transaction]: receiptPath(receipt) }));
    };
    window.addEventListener(SETTLED_EVENT, settled);
    return () => window.removeEventListener(SETTLED_EVENT, settled);
  }, []);

  // The feed is cached for a few seconds, so ask again until the new settlement is in it.
  const listed = Boolean(mine && data?.items.some((item) => item.id === mine));
  useEffect(() => {
    if (!mine || listed) return;
    let tries = 0;
    void refresh();
    const timer = setInterval(() => {
      if (++tries > 12) { clearInterval(timer); setLate(true); } else void refresh();
    }, 1_500);
    return () => clearInterval(timer);
  }, [mine, listed, refresh]);

  async function settle() {
    if (busy.current || off) return;
    busy.current = true;
    setError(''); setMine(''); setLate(false); setStep('start');
    try { await runLivePayment((next) => setStep(next)); }
    catch (caught) { setError(caught instanceof TypeError ? 'PQ402 could not be reached. Check your connection and try again.' : caught instanceof Error ? caught.message : 'The settlement failed. Try again.'); recheckTestNetwork(); }
    finally { busy.current = false; setStep(null); }
  }

  const items = data?.available ? data.items.slice(0, rows) : [];
  const unread = failed ? !data?.available : data !== null && !data.available;
  const status = step ? `${step === 'start' ? 'Starting' : STEPS[step]}…`
    : !mine ? '' : listed ? 'Yours just settled. It’s in the feed.' : late ? 'Yours settled, but it isn’t in the feed yet.' : 'Settled. Waiting for the feed.';

  return (
    <section ref={root} id="feed" aria-label={words.eyebrow} className={css.section}>
      <div className={css.head} data-rise>
        <Heading eyebrow={words.eyebrow} title={words.title} />
        <p><Unbroken>{words.body}</Unbroken></p>
      </div>
      <div className={css.panel}>
        <div className={css.top}>
          <p className={css.state} data-live={items.length > 0 && !failed ? '' : undefined}>
            {unread ? 'Not available right now' : !data ? 'Reading the feed' : failed ? 'The last refresh failed. Trying again.' : 'Refreshes every 10 seconds'}
          </p>
          <p className={css.progress} role="status">{status}{late && !listed && <> <a href={inspect(mine)}>Inspect it</a></>}</p>
          <button type="button" className={css.action} aria-disabled={Boolean(step) || off} data-off={off || undefined} onClick={() => void settle()} onPointerEnter={warm} onFocus={warm}>{step ? words.busy : words.action}</button>
        </div>
        {off && <p className={css.error} role="status">{feedNotice(state, items.some((item) => item.mode === 'solana-edgenet-pq'))}</p>}
        {error && <p className={css.error} role="alert">{error}</p>}
        {items.length ? (
          <ul className={css.list} style={{ '--rows': rows } as React.CSSProperties}>
            {items.map((item) => <Item key={item.id} item={item} now={now} mine={item.id === mine} receipt={receipts[item.id]} />)}
          </ul>
        ) : !data && !unread ? (
          <>
            <p className="sr-only">Reading the latest settlements.</p>
            <ul className={css.list} style={{ '--rows': rows } as React.CSSProperties} data-blank aria-hidden>
              {Array.from({ length: Math.min(rows, 6) }, (_, i) => <li key={i}><span className={css.badge}><i /></span><code><i /></code><span className={css.size}><i /></span><time><i /></time><span className={css.go} /></li>)}
            </ul>
          </>
        ) : (
          <div className={css.empty} style={{ '--rows': rows } as React.CSSProperties}>
            {unread ? <><p className="title">The feed can’t be read right now</p><p>Settlement doesn’t depend on it. We’ll keep trying while this page is open.</p></>
              : data ? <><p className="title">No settlements yet</p>{!off && <p>Settle the first one. It’s a real test network transaction, made in this browser with test SOL.</p>}</>
              : null}
          </div>
        )}
      </div>
      <p className={css.note}><Unbroken>{words.note}</Unbroken>{more && <> <a href="/status#feed">See the last 25</a></>}</p>
    </section>
  );
}

const warm = () => { loadSdk().catch(() => {}); };
const cut = (id: string) => `${id.slice(0, 8)}…${id.slice(-8)}`;

function ago(iso: string, now: number): string {
  const seconds = Math.floor((now - Date.parse(iso)) / 1000);
  if (seconds < 10) return 'Just now';
  if (seconds < 60) return `${seconds} s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)} h ago`;
  return `${Math.floor(seconds / 86_400)} d ago`;
}

/** The whole row opens the transaction. “Verify” opens the receipt for a payment made here, or else checks the transaction's own signatures. */
function Item({ item, now, mine, receipt }: { item: FeedItem; now: number; mine: boolean; receipt?: string }) {
  const edgenet = item.mode === 'solana-edgenet-pq';
  const id = cut(item.id);
  return (
    <li data-mine={mine || undefined}>
      <span className={css.badge} data-edgenet={edgenet || undefined}>{edgenet ? 'Test network' : 'Mainnet Bridge'}</span>
      <code>{id}</code>
      <span className={css.size}>{edgenet ? `${item.bytes!.toLocaleString('en-US')} B · Zero Ed25519` : `${item.asset} · Ed25519 transfer`}</span>
      <time dateTime={item.settledAt} title={item.settledAt}>{mine && <b>Yours</b>}{now ? ago(item.settledAt, now) : ''}</time>
      <span className={css.go}>
        {edgenet && <a href={receipt ?? transactionPath(item.id)}>Verify<span className="sr-only"> {receipt ? 'the receipt for' : 'the signatures on'} {id}</span></a>}
        <a className={css.open} href={item.link} {...(!edgenet && { target: '_blank', rel: 'noopener' })}>{edgenet ? 'Inspect' : 'Explorer'}<span className="sr-only"> {id}{!edgenet && ' (opens in a new tab)'}</span></a>
      </span>
    </li>
  );
}
