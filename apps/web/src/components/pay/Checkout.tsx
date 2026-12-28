'use client';
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { CheckoutOrder, PublicCheckout } from '@pq402xyz/sdk';
import { connectEmbed, type EmbedLink } from '@/lib/pay-embed';
import { EDGENET, EDGENET_LABEL, formatAmount, formatPercent, MAINNET_LABEL, MAINNET_NOTICE, NOT_VERIFIED, safeUrl, shareAmounts, UNLOCK_KINDS } from '@/lib/pay-client';
import { api, CheckoutError, explain, getQuote, getReceipt, isPending, mainnetSteps, orderInput, prepareEdgenet, prepareMainnet, REVIEW_HASH, submit, type OrderInput, type ReviewShown, type Shown, type Step } from '@/lib/pay-client-flow';
import { canSave, dropUnlockKey, forget, keptUnlockKey, readSaved, save, type SavedPayment } from '@/lib/pay-client-store';
import { isFramed, openingFrame, readResult, reportResult } from '@/lib/pay-client-window';
import { connectWallet, watchWallets, walletIcon, type StandardWallet } from '@/lib/wallet-standard';
import { loadSdk } from '@/lib/live-payment';
import { recheckTestNetwork, useTestNetwork } from '@/lib/test-network-client';
import { Mark, Wordmark } from '../ui';
import { TestNetworkNotice } from '../tools/TestNetworkNotice';
import { AgentPay } from './CheckoutAgent';
import { Done } from './CheckoutDone';
import { QrPay } from './CheckoutQr';
import { Field } from './fields';
import { ReviewSummary } from './ReviewSummary';
import page from '../page.module.css';
import css from './Checkout.module.css';

type Sent = Extract<SavedPayment, { state: 'sent' }>;
type Phase =
  | { kind: 'ready'; problem?: string }
  | { kind: 'working'; step: Step; steps: Step[]; wallet?: string; review?: ReviewShown }
  /** It may or may not have gone through. Only the same payment may be sent again. */
  | { kind: 'unknown'; message: string; sent: Sent; reloaded?: boolean }
  | { kind: 'paid'; paid: Extract<SavedPayment, { state: 'paid' }>; ms: number | null };

const EDGENET_STEPS: Step[] = ['wallet', 'funds', 'order', 'sign', 'settle'];
const STEP_TEXT: Record<Step, string> = {
  wallet: 'Create a temporary ML-DSA-44 wallet', funds: 'Fund it with test SOL', order: 'Confirm the order',
  review: 'Check every instruction and review the terms', sign: 'Sign the payment', settle: 'Settle the payment and verify the receipt',
};
const PENDING_TRIES = 30;
const PENDING_MS = 3_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Whether the panel takes the focus: when work starts, and when it ends in any way. */
export const focusesPanel = (from: Phase['kind'], to: Phase['kind']) => from !== to && (from === 'working' || to === 'working');
const warm = () => { loadSdk().catch(() => {}); };

/**
 * The hosted checkout. `preview` draws the same thing for the link builder, where nothing can be paid or requested.
 * `embed` is the checkout inside the dialog that embed.js opens on another site.
 */
export function Checkout({ checkout: initial, preview = false, embed = false, stack = false }: { checkout: PublicCheckout; preview?: boolean; embed?: boolean; stack?: boolean }) {
  const id = useId();
  const [checkout, setCheckout] = useState(initial);
  const [phase, setPhase] = useState<Phase>({ kind: 'ready' });
  const [code, setCode] = useState('');
  const [promo, setPromo] = useState<{ code: string; order: CheckoutOrder } | null>(null);
  const [promoState, setPromoState] = useState<{ busy: boolean; error: string }>({ busy: false, error: '' });
  const [customer, setCustomer] = useState({ email: '', reference: '' });
  const [missing, setMissing] = useState<{ email?: string; reference?: string }>({});
  const [expired, setExpired] = useState(false);
  /** A code from before a reload, or one that is being paid. Then nothing else can be paid here. */
  const [phone, setPhone] = useState(false);
  /** The buyer's own choice, off by default. What the seller requires comes on top. */
  const [chosen, setChosen] = useState(false);
  /** This browser keeps nothing, so a reload would forget a payment that may have gone through. */
  const [forgetful, setForgetful] = useState(false);
  const lock = useRef(false);
  const link = useRef<EmbedLink | null>(null);
  const panel = useRef<HTMLDivElement>(null);

  const view = preview ? initial : checkout;
  const { network, asset } = view;
  const testNetwork = useTestNetwork().state;
  const off = network === EDGENET && testNetwork !== 'up';
  const money = (units: string | bigint) => formatAmount(units, asset, network);
  const total = promo?.order.total ?? view.subtotal;
  const shown: Shown = { total, payTo: view.payTo, splits: view.splits, unlocks: view.fulfillment };
  const status = expired && view.status === 'open' ? 'expired' : view.status;
  const payable = status === 'active' || status === 'open';
  const busy = phase.kind === 'working';
  const review = network !== EDGENET && (view.requireQavviCapsule || chosen);

  const refresh = useCallback(async () => {
    const path = initial.kind === 'link' ? `/pay/links/${initial.id}` : `/checkout/sessions/${initial.id}`;
    const body = await api<{ link?: PublicCheckout; session?: PublicCheckout }>(path).catch(() => null);
    const next = body?.link ?? body?.session;
    if (next) setCheckout(next);
  }, [initial.kind, initial.id]);

  const paid = useCallback((record: Extract<SavedPayment, { state: 'paid' }>, ms: number | null) => {
    save(initial.id, record);
    setPhase({ kind: 'paid', paid: record, ms });
    link.current?.busy(false);
    link.current?.success(record.receipt);
    const frame = openingFrame();
    if (frame) reportResult(frame, initial.id, record.receipt.id, window.location.origin);
    requestAnimationFrame(() => { panel.current?.focus({ preventScroll: true }); if (embed) panel.current?.scrollIntoView({ block: 'nearest' }); });
  }, [initial.id, embed]);

  // What this tab was doing before a reload comes back first.
  useEffect(() => {
    if (preview) return;
    link.current = embed ? connectEmbed(initial.id) : null;
    setForgetful(!canSave());
    if (window.location.hash === REVIEW_HASH) setChosen(true);
    const saved = readSaved(initial.id);
    if (saved?.state === 'paid') setPhase({ kind: 'paid', paid: saved, ms: null });
    if (saved?.state === 'sent') setPhase({ kind: 'unknown', sent: saved, reloaded: true, message: 'This page was reloaded after your payment was signed. It may have gone through.' });
    if (saved?.state === 'qr') setPhone(true);
    return () => { link.current?.stop(); link.current = null; };
  }, [preview, embed, initial.id]);

  useEffect(() => {
    if (preview || !view.expiresAt) return;
    const left = Date.parse(view.expiresAt) - Date.now();
    const timer = setTimeout(() => setExpired(true), Math.min(Math.max(left, 0), 2 ** 31 - 1));
    return () => clearTimeout(timer);
  }, [preview, view.expiresAt]);

  // Another device may be paying this session.
  useEffect(() => {
    if (preview || status !== 'processing' || phase.kind !== 'ready') return;
    const timer = setInterval(() => { if (!document.hidden) void refresh(); }, 4_000);
    return () => clearInterval(timer);
  }, [preview, status, phase.kind, refresh]);

  // The button that was pressed goes away when the work starts, and so does the progress when it ends. Focus would fall to the page.
  const before = useRef(phase.kind);
  useEffect(() => {
    if (focusesPanel(before.current, phase.kind)) panel.current?.focus({ preventScroll: true });
    before.current = phase.kind;
  }, [phase.kind]);

  // An unknown payment that isn't saved exists only in this tab.
  const settling = (busy && phase.step === 'settle') || (forgetful && phase.kind === 'unknown');
  useEffect(() => {
    if (!settling) return;
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [settling]);

  /** The order as the buyer filled it in, or null if something the seller requires is missing. */
  function readOrder(promoCode = promo?.code ?? ''): OrderInput | null {
    const found: typeof missing = {};
    const { email, reference } = view.customerFields;
    if (email === 'required' && !customer.email.trim()) found.email = 'Enter your email. The seller requires it.';
    else if (email && customer.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.email.trim())) found.email = 'That isn’t an email address.';
    if (reference === 'required' && !customer.reference.trim()) found.reference = 'Enter your order or account ID. The seller requires it.';
    setMissing(found);
    const first = found.email ? 'email' : found.reference ? 'reference' : null;
    if (first) { document.getElementById(`${id}${first}`)?.focus(); return null; }
    return { ...orderInput(promoCode, customer), ...(view.fulfillment && { unlocks: true }) };
  }

  async function applyPromo() {
    if (preview || promoState.busy || busy || !code.trim()) return;
    const input = readOrder(code);
    if (!input) return;
    setPromoState({ busy: true, error: '' });
    try {
      const quote = await getQuote(initial.id, network, input);
      setPromo({ code: code.trim(), order: quote.order });
      setPhase({ kind: 'ready' });
      setPromoState({ busy: false, error: '' });
    } catch (error) { setPromo(null); setPromoState({ busy: false, error: explain(error) }); }
  }

  async function finish(sent: Sent, started: number | null) {
    link.current?.busy(true);
    for (let attempt = 1; ; attempt++) {
      try {
        const done = await submit(initial.id, sent);
        paid({ v: 1, state: 'paid', at: Date.now(), receipt: done.receipt, redirectUrl: done.redirectUrl ?? view.redirectUrl ?? view.successUrl, credit: sent.credit, details: sent.details, ...(sent.unlockKey && { unlockKey: sent.unlockKey }), ...(done.envelope && { envelope: done.envelope }), ...(sent.review && { review: sent.review }) }, started === null ? null : performance.now() - started);
        return;
      } catch (caught) {
        const error = caught instanceof CheckoutError ? caught : new CheckoutError('unexpected', explain(caught, true), 'unknown');
        if (error.charged === false) {
          forget(initial.id);
          if (sent.unlockKey) dropUnlockKey(sent.unlockKey);
          link.current?.busy(false);
          setPhase({ kind: 'ready', problem: error.message });
          void refresh();
          return;
        }
        if (isPending(error) && attempt < PENDING_TRIES) { await sleep(Math.max(PENDING_MS, error.retryAfter * 1_000)); continue; }
        setPhase({ kind: 'unknown', sent, message: error.message });
        if (network === EDGENET) recheckTestNetwork();
        return;
      }
    }
  }

  async function run(steps: Step[], wallet: string | undefined, prepare: (input: OrderInput, onStep: (step: Step) => void) => Promise<Sent>) {
    if (preview || lock.current || !payable || off) return;
    const input = readOrder();
    if (!input) return;
    lock.current = true;
    const started = performance.now();
    const onStep = (step: Step) => setPhase((now) => ({ kind: 'working', step, steps, wallet, ...(now.kind === 'working' && now.review && { review: now.review }) }));
    onStep(steps[0]!);
    try {
      const sent = await prepare(input, onStep);
      onStep('settle');
      await finish(sent, steps === EDGENET_STEPS ? started : null);
    } catch (error) {
      setPhase({ kind: 'ready', problem: explain(error) });
      if (error instanceof CheckoutError && /paid|processing|expired|replaced|paused|changed/.test(error.code)) void refresh();
      if (network === EDGENET) recheckTestNetwork();
    } finally { lock.current = false; }
  }
  const payEdgenet = () => run(EDGENET_STEPS, undefined, (input, onStep) =>
    prepareEdgenet(initial.id, input, shown, view.mode === 'agent-credits' ? { lifetimeSeconds: view.creditLifetimeSeconds ?? 86_400 } : null, onStep));
  const payMainnet = (wallet: StandardWallet) => run(mainnetSteps(review), wallet.name, async (input, onStep) => {
    if (isFramed()) throw new CheckoutError('framed', 'Continue in a new window to pay with a wallet.');
    // The wallet is asked first, while the click still counts as one.
    const connected = await connectWallet(wallet);
    return prepareMainnet(initial.id, input, shown, connected, review ? { required: view.requireQavviCapsule, onReview: (passed) => setPhase((now) => (now.kind === 'working' ? { ...now, review: passed } : now)) } : null, onStep);
  });

  async function checkAgain(sent: Sent) {
    if (lock.current) return;
    lock.current = true;
    setPhase({ kind: 'working', step: 'settle', steps: ['settle'] });
    try { await finish(sent, null); } finally { lock.current = false; }
  }
  const qrPaid = useCallback(async (receiptId: string, record: Extract<SavedPayment, { state: 'qr' }>) => {
    const receipt = await getReceipt(receiptId, record);
    paid({ v: 1, state: 'paid', at: Date.now(), receipt, redirectUrl: initial.redirectUrl ?? initial.successUrl, credit: null, details: record.details, ...(record.unlockKey && { unlockKey: record.unlockKey }) }, null);
  }, [paid, initial.redirectUrl, initial.successUrl]);

  /** Paid in the window that this frame opened, or, for a session, anywhere else. */
  const paidElsewhere = useCallback(async (receiptId: string) => {
    const receipt = await getReceipt(receiptId, null);
    if (receipt.order.checkoutId !== initial.id) throw new CheckoutError('invalid_receipt', 'The receipt is for another checkout.', 'unknown');
    // The window that paid made the key. This one has it only if the browser lets both read the same storage.
    const unlockKey = receipt.order.fulfillmentKey ? keptUnlockKey(receipt.order.fulfillmentKey) : null;
    paid({ v: 1, state: 'paid', at: Date.now(), receipt, redirectUrl: initial.redirectUrl ?? initial.successUrl, credit: null, details: null, ...(unlockKey && { unlockKey }) }, null);
  }, [paid, initial.id, initial.redirectUrl, initial.successUrl]);
  const setAway = useCallback((away: boolean) => link.current?.busy(away), []);

  const qr = <QrPay checkout={view} preview={preview} readOrder={() => readOrder()} shown={shown} onPaid={qrPaid} onPending={setPhone} />;
  const locked = busy || phase.kind === 'unknown';
  let content: ReactNode;
  if (phase.kind === 'paid') {
    content = <Done record={phase.paid} ms={phase.ms} embed={embed} back={!preview && openingFrame() !== null} merchantName={view.merchantName} again={view.kind === 'link' && view.status === 'active' ? () => { forget(initial.id); setPromo(null); setCode(''); setPhase({ kind: 'ready' }); } : undefined} />;
  } else if (phase.kind === 'working') {
    content = <Working phase={phase} amount={money(total)} />;
  } else if (phase.kind === 'unknown') {
    content = (
      <div className={css.state} role="alert">
        <h2 className="subtitle">Don’t pay again yet</h2>
        <p>{phase.message}</p>
        <p>You can check it as often as you like. It can’t charge you twice.</p>
        {off && <TestNetworkNotice brief>{testNetwork === 'ended' ? 'PQ402 can’t confirm this payment without the network. It’s still kept here, and test SOL has no value.' : 'Your signed payment is kept here. Check it again when the network answers.'}</TestNetworkNotice>}
        <div className={page.actions}><button type="button" className={page.button} onClick={() => void checkAgain(phase.sent)}>Check payment</button></div>
        <dl className={css.facts}><div><dt>Transaction</dt><dd><code>{phase.sent.payment.transaction}</code></dd></div></dl>
        <p className={css.small}>Keep this tab open. The signed payment is stored only here.</p>
      </div>
    );
  } else if (phone && view.kind === 'session' && !payable) {
    content = <div className={css.method}>{qr}</div>;
  } else if (!payable) {
    content = <Blocked view={view} status={status} embed={embed} />;
  } else {
    content = (
      <>
        {(view.customerFields.email || view.customerFields.reference) && (
          <div className={css.customer}>
            {view.customerFields.email && <Field id={`${id}email`} label="Email" type="email" inputMode="email" autoComplete="email" maxLength={254} optional={view.customerFields.email === 'optional'} value={customer.email} error={missing.email}
              onChange={(email) => { setCustomer({ ...customer, email }); setMissing({}); }} />}
            {view.customerFields.reference && <Field id={`${id}reference`} label="Order or account ID" maxLength={100} optional={view.customerFields.reference === 'optional'} value={customer.reference} error={missing.reference}
              onChange={(reference) => { setCustomer({ ...customer, reference }); setMissing({}); }} />}
            <p className={css.small}>Shared with the seller. PQ402 deletes it 90 days after you pay, and the public receipt has only a salted hash.</p>
          </div>
        )}
        <Tabs id={id} human={network === EDGENET ? (
          <div className={css.method}>
            {off && !preview && <TestNetworkNotice brief>You haven’t paid.</TestNetworkNotice>}
            <button type="button" className={css.pay} aria-disabled={preview || off} onPointerEnter={preview ? undefined : warm} onFocus={preview ? undefined : warm} onClick={() => void payEdgenet()}>Pay {money(total)}</button>
            <p className={css.small}>One click creates a temporary ML-DSA-44 wallet in this tab, funds it with free test SOL and settles the payment.</p>
          </div>
        ) : (
          <MainnetPay preview={preview} view={view} paused={phone} total={money(total)} pay={(wallet) => void payMainnet(wallet)} review={review} onReview={setChosen} onAway={setAway} onPaid={paidElsewhere}>
            {/* A phone wallet can’t give a review. The code stays loaded, so a payment that is under way is still noticed. */}
            {!view.requireQavviCapsule && <div hidden={chosen && !phone}><div className={css.method}>{qr}</div></div>}
          </MainnetPay>
        )} agent={<AgentPay checkout={view} preview={preview} />} />
        {view.fulfillment && <p className={css.small}>Your purchase opens in this browser right after the payment, encrypted to a key that this browser makes.</p>}
        {phase.problem && <p className={page.error} role="alert">{phase.problem}</p>}
      </>
    );
  }

  const Title = preview ? 'h2' : 'h1';
  const cancel = safeUrl(view.cancelUrl);
  const shares = view.splits && shareAmounts(total, view.splits);
  const trust = (
    <div className={css.trust}>
      <p><Shield />You pay the seller’s wallet directly. PQ402 never holds the money, so refunds come from the seller.</p>
      {view.mode === 'agent-credits' && <p><Shield />Only the seller can accept or refund this credit. PQ402 doesn’t hold it.</p>}
      <p><Shield /><span>{unbroken(network === EDGENET ? 'Both transaction signatures are ML-DSA-44. The receipt is signed with ML-DSA-65.' : MAINNET_NOTICE)}</span></p>
    </div>
  );
  return (
    <div className={css.checkout} data-stack={stack || embed || undefined} data-embed={embed || undefined} data-preview={preview || undefined}>
      <section className={css.summary} aria-label="Order">
        <div className={css.inner}>
          <div className={css.top}>
            {cancel && phase.kind === 'ready' && !embed ? <a href={cancel.href} rel="noreferrer">Back to {cancel.host}</a> : <span />}
            <span className={css.network} data-test={network === EDGENET || undefined}>{network === EDGENET ? EDGENET_LABEL : MAINNET_LABEL}</span>
          </div>
          <div className={css.seller}>
            <p data-empty={view.merchantName ? undefined : ''}>{view.merchantName || 'Your business name'}</p>
            <small>{NOT_VERIFIED}</small>
          </div>
          <div className={css.head}>
            <Title data-empty={view.title ? undefined : ''}>{view.title || 'What you’re selling'}</Title>
            <p className={css.amount}>{money(total)}</p>
            {view.invoiceNumber && <p className={css.small}>Invoice {view.invoiceNumber}</p>}
            {view.description && <p className={css.about}>{view.description}</p>}
            {view.fulfillment && <p className={css.access}><strong>Instant access</strong><span>{UNLOCK_KINDS[view.fulfillment.kind]}{view.fulfillment.label && `: ${view.fulfillment.label}`}</span></p>}
          </div>
          <dl className={css.items}>
            {view.lineItems.map((item, i) => (
              <div key={i}><dt>{item.description || (view.mode === 'invoice' ? `Line ${i + 1}` : view.title || 'Item')}{item.quantity !== 1 && <small>{item.quantity.toLocaleString('en-US')} × {money(item.unitAmount)}</small>}</dt><dd>{money(BigInt(item.unitAmount) * BigInt(item.quantity))}</dd></div>
            ))}
            {promo && <div data-sum><dt>Subtotal</dt><dd>{money(promo.order.subtotal)}</dd></div>}
            {promo && <div><dt>Discount, {promo.code}</dt><dd>−{money(promo.order.discount)}</dd></div>}
            <div data-total><dt>Total</dt><dd>{money(total)}</dd></div>
          </dl>
          {view.acceptsPromoCodes && payable && phase.kind === 'ready' && (promo ? (
            <button type="button" className={css.textButton} onClick={() => { setPromo(null); setCode(''); }}>Remove code {promo.code}</button>
          ) : (
            <form className={css.promo} onSubmit={(e) => { e.preventDefault(); void applyPromo(); }}>
              <Field id={`${id}promo`} label="Promo code" value={code} maxLength={32} error={promoState.error || undefined} disabled={locked} onChange={(value) => { setCode(value); setPromoState({ busy: false, error: '' }); }} />
              <button type="submit" className={page.button} data-quiet aria-disabled={preview || promoState.busy || !code.trim()}>{promoState.busy ? 'Checking' : 'Apply code'}</button>
            </form>
          ))}
          <div className={css.wallets}>
            <h3>{view.splits ? 'Paid straight to these wallets, in one transaction' : 'Paid straight to this wallet'}</h3>
            {(view.splits ?? [{ payTo: view.payTo, bps: 10_000 }]).map((share, i) => (
              <div key={i}>
                <code data-empty={share.payTo ? undefined : ''}>{share.payTo || (i === 0 ? 'Your wallet' : `Recipient ${i + 1}`)}</code>
                {view.splits && <span>{formatPercent(share.bps)}{shares && ` · ${money(shares[i]!)}`}</span>}
              </div>
            ))}
          </div>
          {!embed && trust}
        </div>
      </section>
      <section className={css.panel} aria-label="Payment">
        <div ref={panel} tabIndex={-1} className={css.inner}>
          {forgetful && (locked || (payable && phase.kind === 'ready')) && <ForgetfulNotice />}
          {content}
          {view.expiresAt && payable && phase.kind === 'ready' && <Expires at={view.expiresAt} />}
          {/* In the dialog of another site the way to pay comes first, so that it can be seen without scrolling. */}
          {embed && trust}
        </div>
        {!preview && (
          <footer className={css.foot}>
            <a href="/pay" target={embed ? '_blank' : undefined} rel={embed ? 'noopener' : undefined} aria-label="Checkout Links by PQ402"><Mark /><Wordmark /></a>
            <span>{[['Terms', '/terms'], ['Privacy', '/privacy']].map(([text, href]) => <a key={href} href={href} target="_blank" rel="noopener">{text}</a>)}</span>
          </footer>
        )}
      </section>
    </div>
  );
}

const Shield = () => <svg viewBox="0 0 16 16" aria-hidden><path d="M8 1.5 13.5 4v4c0 3.2-2.3 5.4-5.5 6.5C4.8 13.4 2.5 11.2 2.5 8V4ZM5.6 8l1.7 1.7 3.2-3.3" /></svg>;

function Tabs({ id, human, agent }: { id: string; human: ReactNode; agent: ReactNode }) {
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  function move(event: KeyboardEvent) {
    const next = { ArrowRight: 1 - active, ArrowLeft: 1 - active, Home: 0, End: 1 }[event.key];
    if (next === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    setActive(next);
    list.current?.querySelectorAll('button')[next]?.focus();
  }
  return (
    <div className={css.tabs}>
      <div ref={list} role="tablist" aria-label="How to pay" onKeyDown={move}>
        {['Pay here', 'Pay with an agent'].map((text, i) => <button key={text} id={`${id}tab${i}`} type="button" role="tab" aria-selected={active === i} aria-controls={`${id}panel${i}`} tabIndex={active === i ? 0 : -1} onClick={() => setActive(i)}>{text}</button>)}
      </div>
      {[human, agent].map((content, i) => <div key={i} id={`${id}panel${i}`} role="tabpanel" aria-labelledby={`${id}tab${i}`} hidden={active !== i}>{content}</div>)}
    </div>
  );
}

/** Keeps the names of the signature schemes on one line. */
const unbroken = (text: string) => text.split(/(ML-DSA-\d+)/).map((part, i) => (i % 2 ? <span key={i} className={css.name}>{part}</span> : part));

interface MainnetProps { preview: boolean; view: PublicCheckout; paused: boolean; total: string; pay: (wallet: StandardWallet) => void; /** Whether this payment gets one, and how the buyer changes that. */ review: boolean; onReview: (on: boolean) => void; onAway: (away: boolean) => void; onPaid: (receiptId: string) => Promise<void>; children: ReactNode }
function MainnetPay({ preview, view, paused, total, pay, review, onReview, onAway, onPaid, children }: MainnetProps) {
  const id = useId();
  const [wallets, setWallets] = useState<StandardWallet[] | null>(null);
  // Known only in the browser. Until then there is nothing to click.
  const [framed, setFramed] = useState<boolean | null>(null);
  useEffect(() => {
    if (preview) return;
    const inside = isFramed();
    setFramed(inside);
    return inside ? undefined : watchWallets(setWallets);
  }, [preview]);
  return (
    <div className={css.method}>
      {!paused && (
        <div className={css.option}>
          <label><input type="checkbox" checked={review} disabled={preview || view.requireQavviCapsule} aria-describedby={`${id}review`} onChange={(e) => onReview(e.target.checked)} /><span>Review this payment before signing</span></label>
          <p id={`${id}review`} className={css.small}>{view.requireQavviCapsule ? 'The seller requires this. ' : ''}Optional integration with @qavvi/capsules, a separate project. The payment terms go to qavvi.xyz, encrypted, and are reviewed through a stand-in transfer. PQ402 compares every instruction of the transaction with the order. If either check fails, nothing is signed.</p>
        </div>
      )}
      {preview && <button type="button" className={css.pay} aria-disabled>Pay {total} with your wallet</button>}
      {!paused && framed === true && <NewWindow view={view} total={total} review={review} onAway={onAway} onPaid={onPaid} />}
      {!paused && framed === false && wallets?.map((wallet, i) => {
        const icon = walletIcon(wallet);
        return <button key={i} type="button" className={css.pay} onPointerEnter={warm} onFocus={warm} onClick={() => pay(wallet)}>{icon && <i aria-hidden style={{ backgroundImage: `url("${icon}")` }} />}<span>Pay with {wallet.name.slice(0, 40)}</span></button>;
      })}
      {!paused && wallets?.length === 0 && <div className={css.none}><p>No Solana wallet was found in this browser. Install or open one, then reload this page.</p></div>}
      {(preview || (!paused && Boolean(wallets?.length))) && <p className={css.small}>Your wallet shows the transfer before you sign. PQ402 then checks the signed transaction and sends it to Mainnet.</p>}
      {children}
    </div>
  );
}

const WATCH_MS = 3_000;
/** The only way from a frame to a browser wallet. The window that opens is an ordinary checkout, and reports back when it is paid. */
function NewWindow({ view, total, review, onAway, onPaid }: Pick<MainnetProps, 'view' | 'total' | 'review' | 'onAway' | 'onPaid'>) {
  const [away, setAway] = useState(false);
  const [problem, setProblem] = useState('');
  const opened = useRef<Window | null>(null);
  const href = `/pay/${view.id}${review ? REVIEW_HASH : ''}`;
  useEffect(() => { onAway(away); }, [away, onAway]);
  useEffect(() => {
    if (!away) return;
    let done = false;
    const finish = async (receiptId: string) => {
      if (done) return;
      done = true;
      try { await onPaid(receiptId); } catch (error) { done = false; setProblem(`${explain(error, true)} Look at the receipt in the other window.`); }
    };
    const onMessage = (event: MessageEvent) => {
      const receiptId = readResult(event, opened.current, view.id, window.location.origin);
      if (receiptId) void finish(receiptId);
    };
    window.addEventListener('message', onMessage);
    const timer = setInterval(async () => {
      const closed = opened.current?.closed;
      // A session is paid once, so its status says it even if the window couldn't.
      if (view.kind === 'session') {
        const body = await api<{ session: PublicCheckout }>(`/checkout/sessions/${view.id}`).catch(() => null);
        if (body?.session.receiptId) { await finish(body.session.receiptId); return; }
      }
      if (closed && !done) setAway(false);
    }, WATCH_MS);
    return () => { window.removeEventListener('message', onMessage); clearInterval(timer); };
  }, [away, view.id, view.kind, onPaid]);
  return (
    <div className={css.none}>
      <p role="status">{away ? 'Finish the payment in the other window. This page updates when you have paid.' : 'Browser wallets open in their own window, so you can check the address before you pay.'}</p>
      <a className={page.button} href={href} target="_blank" rel="noopener" onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey) return;
        // With `opener`, which the link itself leaves out. If the browser refuses, the link still works.
        const next = window.open(href, '_blank');
        if (!next) return;
        event.preventDefault();
        opened.current = next;
        setProblem('');
        setAway(true);
      }}>{away ? 'Open the window again' : `Pay ${total} in a new window`}</a>
      {problem && <p className={page.error} role="alert">{problem}</p>}
    </div>
  );
}

function Working({ phase, amount }: { phase: Extract<Phase, { kind: 'working' }>; amount: string }) {
  const at = phase.steps.indexOf(phase.step);
  const text = (step: Step) => (step === 'sign' && phase.wallet ? `Approve ${amount} in ${phase.wallet}` : step === 'order' && phase.wallet ? `Connect ${phase.wallet} and confirm the order` : STEP_TEXT[step]);
  return (
    <div className={css.state}>
      <h2 className="subtitle">{phase.step === 'settle' ? 'Confirming the payment' : 'Preparing the payment'}</h2>
      <ol className={css.steps}>{phase.steps.map((step, i) => <li key={step} data-state={i < at ? 'done' : i === at ? 'now' : 'next'} aria-current={i === at ? 'step' : undefined}>{text(step)}</li>)}</ol>
      <p className="sr-only" role="status">{phase.review && phase.step === 'sign' ? 'The review passed. ' : ''}{text(phase.step)}</p>
      {phase.review && <div className={css.reviewed}><h3>Review passed</h3><ReviewSummary {...phase.review} /></div>}
      <p className={css.small}>{phase.step === 'settle' ? 'Keep this tab open, and don’t pay again.' : 'You haven’t paid yet.'}</p>
    </div>
  );
}

/** Shown before the wallet is asked, and for as long as the payment is open. The buyer can go on. */
export const ForgetfulNotice = () => <p className={page.error} role="note">This browser can’t save your payment. Keep this tab open until you see your receipt. If you reload or close it after you sign, ask the seller before you pay again.</p>;

const BLOCKED: Record<string, [title: string, text: string]> = {
  paused: ['This link is paused', 'The seller has paused payments. Nothing was charged.'],
  expired: ['This checkout has expired', 'Ask the seller for a new one. If you already paid, your receipt is still valid.'],
  replaced: ['There is a newer checkout for this order', 'Go back to the seller and use the new one.'],
  processing: ['A payment is being confirmed', 'This order may already be paid, so don’t pay again. This page updates when the result is in.'],
  paid: ['This order is paid', 'The payment has settled, so there is nothing left to pay.'],
};
function Blocked({ view, status, embed }: { view: PublicCheckout; status: string; embed: boolean }) {
  const [title, text] = BLOCKED[status] ?? ['This checkout can’t be paid now', 'Reload the page to check it again.'];
  const back = safeUrl(view.cancelUrl);
  return (
    <div className={css.state} role="status">
      <h2 className="subtitle">{title}</h2>
      <p>{text}</p>
      <div className={page.actions}>
        {status === 'paid' && view.receiptId && <a className={page.button} href={`/receipt/${view.receiptId}`} target={embed ? '_blank' : undefined} rel={embed ? 'noopener' : undefined}>View receipt</a>}
        {back && status !== 'paid' && !embed && <a className={page.button} data-quiet href={back.href} rel="noreferrer">Back to {back.host}</a>}
      </div>
    </div>
  );
}

function Expires({ at }: { at: string }) {
  const [text, setText] = useState('');
  useEffect(() => { setText(new Date(at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })); }, [at]);
  return text ? <p className={css.small}>This checkout expires on <time dateTime={at}>{text}</time>.</p> : null;
}
