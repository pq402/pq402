'use client';
import dynamic from 'next/dynamic';
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { Feed, FeedItem } from '@/lib/feed';
import { HalftoneGradient } from '../../dot-matrix';
import { recheckTestNetwork, useTestNetwork } from '@/lib/test-network-client';
import { useProofCheck } from '../../proof/use-proof-check';
import { TestNetworkNotice } from '../../tools/TestNetworkNotice';
import { useLive } from '../../tools/use-live';
import { Mark } from '../../ui';
import { useNetworkEnded } from '../ByNetwork';
import site from '../site.module.css';
import css from './console.module.css';
import { PayPanel, ReceiptsPanel, VerifyPanel } from './panels';
import { n, short } from './parts';
import { LiveRun, NoSettlement, SavedPayment, Settlement, stepOf, STEPS, type Saved } from './SettlePanel';
import { useLiveRun, warm, type Payment } from './use-live-run';

/** Its own file, asked for once the window is near the screen. The space is kept meanwhile. */
const AgentChat = dynamic(() => import('../../tools/AgentChat').then((m) => m.AgentChat), { ssr: false, loading: () => <p className={css.wait}>Opening the agent</p> });

const TABS = [{ id: 'agent', label: 'Agent' }, { id: 'settle', label: 'Settle' }, { id: 'verify', label: 'Verify' }, { id: 'pay', label: 'Pay Links' }, { id: 'receipts', label: 'Receipts' }] as const;
type Tab = (typeof TABS)[number]['id'];
const PLACES = [
  { label: 'Settlements', href: '/status#feed', icon: 'M2 4.5h9.5M9 2l2.5 2.5L9 7M14 11.5H4.5M7 9l-2.5 2.5L7 14' },
  { label: 'Pay Links', href: '/pay', icon: 'M6.5 9.5l3-3M7 4.5l1.3-1.3a3 3 0 0 1 4.3 4.3L11.2 8.8M9 11.5l-1.3 1.3a3 3 0 0 1-4.3-4.3l1.4-1.3' },
  { label: 'Facilitator', href: '/status', icon: 'M2 2.5h12v4H2zM2 9.5h12v4H2zM4.5 4.5h.1M4.5 11.5h.1' },
  { label: 'Capsules', href: '/docs/review', icon: 'M8 1.8 13 4v4c0 3-2 5-5 6.2C5 13 3 11 3 8V4zM6 8l1.5 1.5L10.2 6.6' },
  { label: 'Settings', href: '/pay/dashboard', icon: 'M2 5h7M12.5 5H14M2 11h1.5M7 11h7M9 3.2h3.4v3.6H9zM3.6 9.2H7v3.6H3.6z' },
];
/** Rows that fit beside the inspector. */
const ROWS = 7;
const RUN = 'run', SAVED = 'saved';

function ago(iso: string, now: number): string {
  const seconds = Math.max(0, Math.floor((now - Date.parse(iso)) / 1000));
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)} h ago`;
  return `${Math.floor(seconds / 86_400)} d ago`;
}
/** A payment made here, in the shape of a feed entry, until the feed has its own. */
const asItem = ({ transaction, bytes, receipt: { fields } }: Payment): FeedItem => ({ id: transaction, mode: 'solana-edgenet-pq', scheme: 'ML-DSA-44 · TxV2 0x82', bytes, asset: fields.asset === 'USDC' ? 'USDC' : 'SOL', link: `/inspector?tx=${transaction}`, settledAt: fields.settledAt });

/** `saved` is the payment from /proof. It takes the place of the live run when the test network has ended. */
export function Console({ children, saved }: { children: ReactNode; saved: Saved }) {
  const root = useRef<HTMLDivElement>(null), tabs = useRef<HTMLDivElement>(null), runButton = useRef<HTMLButtonElement>(null), panel = useRef<HTMLElement>(null);
  const [near, setNear] = useState(false);
  /** Stays true, so the chat keeps its conversation when the window leaves the screen. */
  const [opened, setOpened] = useState(false);
  const [tab, setTab] = useState<Tab>('agent');
  const agent = tab === 'agent';
  const [picked, setPicked] = useState<FeedItem | typeof RUN | typeof SAVED | null>(null);
  const [now, setNow] = useState(0);
  const { data, failed, refresh } = useLive<Feed>('/api/v1/feed', near && !agent, 15_000);
  const { data: supported } = useLive<{ signers?: Record<string, string[]> }>('/api/v1/supported', near && !agent, 600_000);
  const { run, payments, start } = useLiveRun((id) => { setPicked((p) => (p === RUN ? null : p)); setSettled(id); void refresh(); });
  /** The last payment made here, shown as soon as it settles unless another row was picked meanwhile. */
  const [settled, setSettled] = useState('');

  // Only asks for the feed while the window is on screen, or about to be.
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => { const on = Boolean(entry?.isIntersecting); setNear(on); if (on) setOpened(true); }, { rootMargin: '400px 0px' });
    if (root.current) observer.observe(root.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!near) return;
    const tick = () => setNow(Date.now());
    tick();
    const timer = setInterval(tick, 15_000);
    return () => clearInterval(timer);
  }, [near, data, settled]);
  // The hero's button brings people here. It never pays for them.
  useEffect(() => {
    const open = () => { setTab('agent'); tabs.current?.querySelector('button')?.focus({ preventScroll: true }); };
    window.addEventListener('pq402:demo', open);
    return () => window.removeEventListener('pq402:demo', open);
  }, []);

  const ended = useNetworkEnded(), proof = useProofCheck(saved.file);
  const feed = data?.available ? data.items : [];
  const items = [...payments.filter((p) => !feed.some((f) => f.id === p.transaction)).map(asItem), ...feed].slice(0, ROWS - (run ? 1 : 0) - (ended ? 1 : 0));
  const mineOf = (id?: string) => payments.find((p) => p.transaction === id);
  const showRun = run && (picked === RUN || (picked === null && !settled));
  /** Once the network has ended it comes first. A payment made here before that still wins. */
  const showSaved = ended && !showRun && (picked === SAVED || picked === RUN || (picked === null && !settled));
  const chosen = showRun || showSaved ? null : (picked && picked !== RUN && picked !== SAVED ? picked : items.find((i) => i.id === settled) ?? items[0]) ?? null;
  // The entry that was picked, refreshed: a payment's size arrives a moment after it.
  const item = chosen && (items.find((i) => i.id === chosen.id) ?? chosen);
  const receiptOf = mineOf(item?.id) ?? payments[0];
  const unread = data ? !data.available : failed;
  const running = run?.phase === 'running', stopped = run?.phase === 'failed';
  /** No new payment while the test network is gone. One that has started runs on. */
  const paused = useTestNetwork().state !== 'up';
  useEffect(() => { if (stopped) recheckTestNetwork(); }, [stopped]);

  function pay() {
    if (running || paused) return;
    setTab('settle'); setPicked(RUN);
    void start();
  }
  /** Loads the saved file and checks its signatures here. It pays nothing. */
  function check() {
    setTab('settle'); setPicked(SAVED);
    void proof.start();
  }
  /** On a phone the inspector is above the list. Bring it up when a row changes it. */
  function pick(next: FeedItem | typeof RUN | typeof SAVED) {
    setPicked(next); setTab('settle');
    if (panel.current && panel.current.getBoundingClientRect().top < 0) panel.current.scrollIntoView({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }
  function move(event: KeyboardEvent) {
    const at = TABS.findIndex((t) => t.id === tab), last = TABS.length - 1;
    const next = { ArrowRight: at === last ? 0 : at + 1, ArrowLeft: at === 0 ? last : at - 1, Home: 0, End: last }[event.key];
    if (next === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    setTab(TABS[next]!.id);
    tabs.current?.querySelectorAll('button')[next]?.focus();
  }

  const facilitator = supported?.signers?.['solana-edgenet-pq']?.[0];
  const status = running ? (run.steps.length ? `Step ${stepOf(run) + 1} of ${STEPS.length}: ${STEPS[stepOf(run)]!.label}` : 'Starting') : settled && !run ? 'Your payment settled. The receipt is valid.' : '';

  return (
    <div ref={root}>
      <div className={`${site.centered} ${css.intro}`}>
        {children}
        <div ref={tabs} role="tablist" aria-label="Console view" className={css.tabs} onKeyDown={move}>
          {TABS.map(({ id, label }) => <button key={id} id={`console-${id}`} type="button" role="tab" aria-selected={tab === id} aria-controls={id === 'agent' ? 'console-agent-panel' : 'console-panel'} tabIndex={tab === id ? 0 : -1} onClick={() => setTab(id)}>{label}</button>)}
        </div>
      </div>

      <div className={css.mat} data-grow>
        <div className={css.dots}><HalftoneGradient direction="edges" size={420} /></div>
        {/* Both stay mounted, so changing tabs loses neither a conversation nor a payment. */}
        <div id="console-agent-panel" role="tabpanel" aria-labelledby="console-agent" className={css.agent} hidden={!agent}>{opened ? <AgentChat compact /> : <p className={css.wait}>Opening the agent</p>}</div>
        <div className={css.window} hidden={agent}>
          <div className={css.side}>
            <p className={css.logo}><span><Mark /></span>PQ402</p>
            <nav aria-label="Console">
              <ul>
                {PLACES.map(({ label, href, icon }, i) => (
                  <li key={label}><a href={href} data-on={i === 0 || undefined}>
                    <svg viewBox="0 0 16 16" className={css.icon} aria-hidden><path d={icon} /></svg>{label}
                    {i === 0 && data?.available && <b>{data.count}<span className="sr-only"> latest on the public feed</span></b>}
                  </a></li>
                ))}
              </ul>
            </nav>
          </div>

          <div className={css.work}>
            <div className={css.bar}>
              <div>
                <h3>HTTP 402 dual <span className={site.whole}>ML-DSA-44</span> settlement</h3>
                <p>{ended ? 'Saved from Solana’s test network, which has ended' : 'Solana test network, test SOL'}{!ended && facilitator && <>. Facilitator <code title={facilitator}>{short(facilitator, 5, 4)}</code></>}</p>
              </div>
              {/* aria-disabled rather than disabled, so a keyboard keeps its place while it runs. */}
              {ended && !running
                ? <button type="button" className={`${site.button} ${site.accent} ${css.run}`} aria-disabled={proof.working} onClick={check} onPointerEnter={warm} onFocus={warm}>{proof.working ? 'Checking' : 'Check the payment'}</button>
                : <button ref={runButton} type="button" className={`${site.button} ${site.accent} ${css.run}`} data-running={running || undefined} aria-disabled={running || paused} onClick={pay} onPointerEnter={warm} onFocus={warm}>{running ? 'Running' : 'Run live tx'}</button>}
            </div>

            {!ended && <TestNetworkNotice brief className={css.outage} />}
            <div className={css.body}>
              <section ref={panel} id="console-panel" role="tabpanel" aria-labelledby={`console-${agent ? 'settle' : tab}`} className={css.inspector}>
                <div key={tab} className={css.view}>
                  {tab === 'verify' ? <VerifyPanel mine={receiptOf} ended={ended} />
                    : tab === 'pay' ? <PayPanel />
                    : tab === 'receipts' ? <ReceiptsPanel mine={receiptOf} ended={ended} />
                    : showRun ? <LiveRun run={run} paused={paused || ended} retry={() => { runButton.current?.focus({ preventScroll: true }); pay(); }} />
                    : showSaved ? <SavedPayment saved={saved} run={proof.run} check={check} />
                    : item ? <Settlement ended={ended} item={item} mine={mineOf(item.id)} when={now ? ago(item.settledAt, now) : ''} onReceipt={() => setTab('receipts')} />
                    : <NoSettlement reading={!data && !failed} paused={paused} />}
                </div>
              </section>

              <section className={css.list} aria-labelledby="console-list">
                <div className={css.pair}><h4 id="console-list">{items.every((i) => i.mode === 'solana-edgenet-pq') ? (ended ? 'Past test settlements' : 'Recent test settlements') : 'Recent settlements'}</h4>{(items.length > 0 || ended) && <span>Of 8,192 bytes</span>}</div>
                <ul>
                  {run && <li><button type="button" aria-pressed={Boolean(showRun)} onClick={() => pick(RUN)}>
                    <time>now</time>
                    <span><strong>Your payment</strong><small>{running ? `In progress, step ${stepOf(run) + 1} of ${STEPS.length}` : `Stopped at step ${stepOf(run) + 1}`}</small></span>
                    <Dots on={run.steps.length - 1} label={`${Math.max(0, run.steps.length - 1)} of ${STEPS.length} steps done`} />
                  </button></li>}
                  {ended && <li><button type="button" aria-pressed={Boolean(showSaved)} onClick={() => pick(SAVED)}>
                    <time dateTime={saved.settledAt} title={saved.settledAt}>{now ? ago(saved.settledAt, now) : ''}</time>
                    <span><strong>Saved payment</strong><small>ML-DSA-44, SOL, {n(saved.bytes)} B</small></span>
                    <Dots on={Math.round((saved.bytes / 8192) * 5)} label={`${Math.round((saved.bytes / 8192) * 100)}% of the 8,192-byte limit`} />
                  </button></li>}
                  {items.map((i) => {
                    const mine = mineOf(i.id), bytes = i.bytes ?? mine?.bytes ?? null;
                    return (
                      <li key={i.id}><button type="button" aria-pressed={!showRun && item?.id === i.id} onClick={() => pick(i)}>
                        <time dateTime={i.settledAt} title={i.settledAt}>{now ? ago(i.settledAt, now) : ''}</time>
                        <span>{mine ? <strong>Your payment</strong> : <strong><code>{short(i.id)}</code></strong>}<small>{i.mode === 'solana-edgenet-pq' ? 'ML-DSA-44' : 'Mainnet Bridge'}, {i.asset}{bytes ? `, ${n(bytes)} B` : ''}</small></span>
                        {bytes !== null && <Dots on={Math.round((bytes / 8192) * 5)} label={`${Math.round((bytes / 8192) * 100)}% of the 8,192-byte limit`} />}
                      </button></li>
                    );
                  })}
                </ul>
                {!items.length && !run && !ended && (
                  <div className={css.empty}>
                    <p><strong>{unread ? 'The feed isn’t available right now' : data ? 'No settlements yet' : 'Reading the feed'}</strong></p>
                    {(unread || data) && !paused && <><p>{unread ? 'Payments don’t depend on it. Run a live one and it appears here.' : 'Run a live one and it appears here.'}</p>
                      <button type="button" className={css.small} onClick={pay} onPointerEnter={warm} onFocus={warm}>Run live tx</button></>}
                  </div>
                )}
                {!items.length && !ended ? null : unread ? <p className={css.quiet}>The public feed isn’t available right now.{!ended && ' This list has only payments made here.'}</p> : <a className={css.more} href="/status#feed">See the live feed</a>}
              </section>
            </div>
          </div>
        </div>
      </div>
      <p className="sr-only" role="status">{status}</p>
    </div>
  );
}

const Dots = ({ on, label }: { on: number; label: string }) => <span className={css.five} role="img" aria-label={label}>{[0, 1, 2, 3, 4].map((i) => <i key={i} data-on={i < on || undefined} />)}</span>;
