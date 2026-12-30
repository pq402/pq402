'use client';
import { useCallback, useEffect, useEffectEvent, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { CheckoutOrder, PublicCheckout } from '@pq402xyz/sdk';
import { connectEmbed, type EmbedLink } from '@/lib/pay-embed';
import { EDGENET, EDGENET_LABEL, formatAmount, formatPercent, MAINNET, MAINNET_LABEL, MAINNET_NOTICE, NOT_VERIFIED, safeUrl, shareAmounts, UNLOCK_KINDS } from '@/lib/pay-client';
import { api, askAgainIn, CheckoutError, explain, getQuote, getReceipt, mainnetSteps, orderInput, prepareEdgenet, prepareMainnet, REVIEW_HASH, submit, type OrderInput, type ReviewShown, type Shown, type Step } from '@/lib/pay-client-flow';
import { canSave, dropCode, dropUnlockKey, forget, forgetOnly, forgetWindow, keepCode, keptUnlockKey, newWindowName, readCodes, readSaved, readWindow, save, saveWindow, type OpenedWindow, type SavedCode, type SavedPayment } from '@/lib/pay-client-store';
import { askWindow, connectFrame, hasLeft, isFramed, openingFrame, readOpen, readQr, readResult, readSent, type FrameLink } from '@/lib/pay-client-window';
import { connectWallet, watchWallets, walletIcon, type StandardWallet } from '@/lib/wallet-standard';
import { loadSdk } from '@/lib/live-payment';
import { recheckTestNetwork, useTestNetwork } from '@/lib/test-network-client';
import { Mark, Wordmark } from '../ui';
import { TestNetworkNotice } from '../tools/TestNetworkNotice';
import { AgentPay } from './CheckoutAgent';
import { Done } from './CheckoutDone';
import { QrCode, QrStart, type Code } from './CheckoutQr';
import { Field } from './fields';
import { ReviewSummary } from './ReviewSummary';
import page from '../page.module.css';
import css from './Checkout.module.css';
import { ByNetwork } from '../site/ByNetwork';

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
/** A payment that began in time still counts after the session has expired, so the page keeps watching it. */
export const shownStatus = (status: string, expired: boolean, underWay: boolean) => (expired && status === 'open' && !underWay ? 'expired' : status);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Whether the panel takes the focus: when work starts, and when it ends in any way. */
export const focusesPanel = (from: Phase['kind'], to: Phase['kind']) => from !== to && (from === 'working' || to === 'working');
/** What was kept or sent says nothing about how the code is now. */
const unseen = (code: SavedCode): Code => ({ ...code, qr: undefined, waived: false, clear: false });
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
  /** Another window may be paying this checkout. */
  const [windowOpen, setWindowOpen] = useState(false);
  /** Every QR code that a phone may still pay: this page's own, also from before a reload, and those of the window it opened. */
  const [codes, setCodes] = useState<Code[]>([]);
  /** A window was opened before this frame was loaded again, so nobody here knows how it ended. */
  const [doubt, setDoubt] = useState(false);
  /** The window looks at its own codes while it is open. */
  const watched = codes.filter((one) => one.qr || !windowOpen);
  /** A code may be paid already. Then nothing else can be paid here. */
  const pending = watched.some((one) => !one.clear);
  /** Receipts that this page has shown. A code that turns out to be one of them isn't news. */
  const receipts = useRef(new Set<string>());
  /** The buyer's own choice, off by default. What the seller requires comes on top. */
  const [chosen, setChosen] = useState(false);
  /** This browser keeps nothing, so a reload would forget a payment that may have gone through. */
  const [forgetful, setForgetful] = useState(false);
  const lock = useRef(false);
  const link = useRef<EmbedLink | null>(null);
  const frame = useRef<FrameLink | null>(null);
  const panel = useRef<HTMLDivElement>(null);

  const view = preview ? initial : checkout;
  const { network, asset } = view;
  const testNetwork = useTestNetwork().state;
  const off = network === EDGENET && testNetwork !== 'up';
  const money = (units: string | bigint) => formatAmount(units, asset, network);
  const total = promo?.order.total ?? view.subtotal;
  const shown: Shown = { total, payTo: view.payTo, splits: view.splits, unlocks: view.fulfillment };
  const status = shownStatus(view.status, expired, windowOpen || codes.length > 0 || doubt);
  const payable = status === 'active' || status === 'open';
  const busy = phase.kind === 'working';
  const review = network !== EDGENET && (view.requireQavviCapsule || chosen);

  const refresh = useCallback(async () => {
    const path = initial.kind === 'link' ? `/pay/links/${initial.id}` : `/checkout/sessions/${initial.id}`;
    const body = await api<{ link?: PublicCheckout; session?: PublicCheckout }>(path).catch(() => null);
    const next = body?.link ?? body?.session;
    if (next) setCheckout(next);
  }, [initial.kind, initial.id]);

  /** Nobody looks at the codes while something else is on the page, so what the last look found doesn't count after that. */
  const lookAgain = useCallback(() => setCodes((all) => all.map((one) => ({ ...one, clear: false }))), []);
  const paid = useCallback((record: Extract<SavedPayment, { state: 'paid' }>, ms: number | null) => {
    save(initial.id, record);
    setPhase({ kind: 'paid', paid: record, ms });
    receipts.current.add(record.receipt.id);
    lookAgain();
    link.current?.busy(false);
    link.current?.success(record.receipt);
    forgetWindow(initial.id);
    setDoubt(false);
    frame.current?.paid(record.receipt.id);
    requestAnimationFrame(() => { panel.current?.focus({ preventScroll: true }); if (embed) panel.current?.scrollIntoView({ block: 'nearest' }); });
  }, [initial.id, embed, lookAgain]);

  // What this tab was doing before a reload comes back first.
  useEffect(() => {
    if (preview) return;
    link.current = embed ? connectEmbed(initial.id) : null;
    setForgetful(!canSave());
    if (window.location.hash === REVIEW_HASH) setChosen(true);
    const saved = readSaved(initial.id);
    if (saved?.state === 'paid') { receipts.current.add(saved.receipt.id); setPhase({ kind: 'paid', paid: saved, ms: null }); }
    if (saved?.state === 'sent') setPhase({ kind: 'unknown', sent: saved, reloaded: true, message: 'This page was reloaded after your payment was signed. It may have gone through.' });
    const kept = readCodes(initial.id);
    setCodes(kept.map(unseen));
    if (isFramed()) setDoubt(readWindow(initial.id)?.open ?? false);
    else frame.current = connectFrame(initial.id, saved, kept);
    return () => { link.current?.stop(); link.current = null; frame.current?.stop(); frame.current = null; };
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
    const from = performance.now();
    frame.current?.sent(sent);
    for (;;) {
      try {
        const done = await submit(initial.id, sent);
        paid({ v: 1, state: 'paid', at: Date.now(), receipt: done.receipt, redirectUrl: done.redirectUrl ?? view.redirectUrl ?? view.successUrl, credit: sent.credit, details: sent.details, ...(sent.unlockKey && { unlockKey: sent.unlockKey }), ...(done.envelope && { envelope: done.envelope }), ...(sent.review && { review: sent.review }) }, started === null ? null : performance.now() - started);
        return;
      } catch (caught) {
        const error = caught instanceof CheckoutError ? caught : new CheckoutError('unexpected', explain(caught, true), 'unknown');
        if (error.charged === false) {
          forget(initial.id);
          frame.current?.sent(null);
          if (sent.unlockKey) dropUnlockKey(sent.unlockKey);
          link.current?.busy(false);
          setPhase({ kind: 'ready', problem: error.message });
          void refresh();
          return;
        }
        const wait = askAgainIn(error, performance.now() - from);
        if (wait !== null) { await sleep(wait); continue; }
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
    lookAgain();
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
  const endCode = (attemptId: string, problem: string) => {
    dropCode(initial.id, attemptId);
    frame.current?.ended(attemptId);
    setCodes((all) => all.filter((one) => one.attemptId !== attemptId));
    if (problem) setPhase((now) => (now.kind === 'ready' ? { kind: 'ready', problem } : now));
  };
  async function codePaid(receiptId: string, record: Code) {
    if (receipts.current.has(receiptId)) { endCode(record.attemptId, ''); return; }
    const receipt = await getReceipt(receiptId, record);
    endCode(record.attemptId, '');
    paid({ v: 1, state: 'paid', at: Date.now(), receipt, redirectUrl: initial.redirectUrl ?? initial.successUrl, credit: null, details: record.details, ...(record.unlockKey && { unlockKey: record.unlockKey }) }, null);
  }

  /** Paid in the window that this frame opened, or, for a session, anywhere else. */
  const paidElsewhere = useCallback(async (receiptId: string) => {
    const receipt = await getReceipt(receiptId, null);
    if (receipt.order.checkoutId !== initial.id) throw new CheckoutError('invalid_receipt', 'The receipt is for another checkout.', 'unknown');
    // The window that paid made the key. This one has it only if the browser lets both read the same storage.
    const unlockKey = receipt.order.fulfillmentKey ? keptUnlockKey(receipt.order.fulfillmentKey) : null;
    paid({ v: 1, state: 'paid', at: Date.now(), receipt, redirectUrl: initial.redirectUrl ?? initial.successUrl, credit: null, details: null, ...(unlockKey && { unlockKey }) }, null);
  }, [paid, initial.id, initial.redirectUrl, initial.successUrl]);
  const setAway = useCallback((away: boolean) => { setWindowOpen(away); link.current?.busy(away); if (away) lookAgain(); }, [lookAgain]);
  const windowCode = useCallback((code: SavedCode) => {
    keepCode(initial.id, code);
    setCodes((all) => (all.some((one) => one.attemptId === code.attemptId) ? all : [...all, unseen(code)]));
  }, [initial.id]);

  const showCode = (one: Code) => <QrCode key={one.attemptId} attempt={one} onPaid={codePaid} onEnd={(problem) => endCode(one.attemptId, problem)}
    onChange={(change) => setCodes((all) => all.map((other) => (other.attemptId === one.attemptId ? { ...other, ...change } : other)))} />;
  const locked = busy || phase.kind === 'unknown';
  let content: ReactNode;
  if (phase.kind === 'paid') {
    content = <Done record={phase.paid} ms={phase.ms} embed={embed} back={!preview && openingFrame() !== null} merchantName={view.merchantName} again={view.kind === 'link' && view.status === 'active' ? () => { forget(initial.id); frame.current?.reset(); setPromo(null); setCode(''); setPhase({ kind: 'ready' }); } : undefined} />;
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
        <dl className={css.facts}><div><dt>Transaction</dt><dd><a href={transactionHref(phase.sent.payment.transaction, network)} target="_blank" rel="noopener"><code>{phase.sent.payment.transaction}</code><span className="sr-only"> (opens a new tab)</span></a></dd></div></dl>
        <p className={css.small}>Keep this tab open until you see your receipt. If you close it, you may not be able to check the payment here.</p>
      </div>
    );
  } else {
    // An earlier payment may have landed, also when nothing can be paid now. So what may still be paid is watched in both cases, and any doubt about it comes first.
    // Both share one place for the window that was opened. A second one would start without it, and offer everything while it is still open.
    const asking = watched.some((one) => one.qr && !one.clear) || (!pending && (doubt || windowOpen) && status !== 'paid');
    content = (
      <>
        {payable && (view.customerFields.email || view.customerFields.reference) && (
          <div className={css.customer}>
            {view.customerFields.email && <Field id={`${id}email`} label="Email" type="email" inputMode="email" autoComplete="email" maxLength={254} optional={view.customerFields.email === 'optional'} value={customer.email} error={missing.email}
              onChange={(email) => { setCustomer({ ...customer, email }); setMissing({}); }} />}
            {view.customerFields.reference && <Field id={`${id}reference`} label="Order or account ID" maxLength={100} optional={view.customerFields.reference === 'optional'} value={customer.reference} error={missing.reference}
              onChange={(reference) => { setCustomer({ ...customer, reference }); setMissing({}); }} />}
            <p className={css.small}>Shared with the seller. PQ402 deletes it 90 days after you pay, and the public receipt has only a salted hash.</p>
          </div>
        )}
        {/* Above both ways to pay, because the buyer has to see it before either. */}
        {watched.some((one) => !one.qr) && <div className={css.method}>{watched.filter((one) => !one.qr).map(showCode)}</div>}
        {/* While something may be paying already, there is no second way to pay next to it. */}
        {(payable || network !== EDGENET) && <Tabs id={id} hidden={!payable && !asking} alone={!payable || windowOpen || doubt || pending} human={network === EDGENET ? (
          <div className={css.method}>
            {off && !preview && <TestNetworkNotice brief>You haven’t paid.</TestNetworkNotice>}
            <button type="button" className={css.pay} aria-disabled={preview || off} onPointerEnter={preview ? undefined : warm} onFocus={preview ? undefined : warm} onClick={() => void payEdgenet()}>Pay {money(total)}</button>
            <ByNetwork ended={null} up={<p className={css.small}>One click creates a temporary ML-DSA-44 wallet in this tab, funds it with free test SOL and settles the payment.</p>} />
          </div>
        ) : (
          <MainnetPay preview={preview} view={view} paused={pending} blocked={!payable} paid={status === 'paid'} doubt={doubt} total={money(total)} pay={(wallet) => void payMainnet(wallet)} review={review} onReview={setChosen} onAway={setAway} onDoubt={setDoubt} onQr={windowCode} onPaid={paidElsewhere} onLeft={(sent) => void checkAgain(sent)}>
            {/* A phone wallet can’t give a review. The code stays loaded, so a payment that is under way is still noticed. */}
            {watched.filter((one) => one.qr).map((one) => <div key={one.attemptId} hidden={one.clear && (!payable || chosen || windowOpen || doubt || pending)}>{showCode(one)}</div>)}
            {payable && !view.requireQavviCapsule && <div hidden={chosen || windowOpen || doubt || pending || codes.some((one) => one.qr)}><div className={css.method}><QrStart checkout={view} preview={preview} readOrder={() => readOrder()} shown={shown} onCode={(saved, image) => { frame.current?.qr(saved); setCodes((all) => [...all, { ...saved, qr: image, clear: true }]); }} /></div></div>}
          </MainnetPay>
        )} agent={payable && <AgentPay checkout={view} preview={preview} />} />}
        {!payable && !pending && <Blocked view={view} status={status} embed={embed} />}
        {payable && view.fulfillment && <p className={css.small}>Your purchase opens in this browser right after the payment, encrypted to a key that this browser makes.</p>}
        {payable && phase.problem && <p className={page.error} role="alert">{phase.problem}</p>}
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

/** `alone` leaves only the first panel. Both stay loaded, because the first one may be watching a payment. For the same reason `hidden` unloads nothing. */
function Tabs({ id, hidden, alone, human, agent }: { id: string; hidden: boolean; alone: boolean; human: ReactNode; agent: ReactNode }) {
  const [chosen, setActive] = useState(0);
  const active = alone ? 0 : chosen;
  const list = useRef<HTMLDivElement>(null);
  function move(event: KeyboardEvent) {
    const next = { ArrowRight: 1 - active, ArrowLeft: 1 - active, Home: 0, End: 1 }[event.key];
    if (next === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    setActive(next);
    list.current?.querySelectorAll('button')[next]?.focus();
  }
  return (
    <div className={hidden ? undefined : css.tabs} hidden={hidden}>
      {!alone && <div ref={list} role="tablist" aria-label="How to pay" onKeyDown={move}>
        {['Pay here', 'Pay with an agent'].map((text, i) => <button key={text} id={`${id}tab${i}`} type="button" role="tab" aria-selected={active === i} aria-controls={`${id}panel${i}`} tabIndex={active === i ? 0 : -1} onClick={() => setActive(i)}>{text}</button>)}
      </div>}
      {[human, agent].map((content, i) => <div key={i} id={`${id}panel${i}`} role={alone ? undefined : 'tabpanel'} aria-labelledby={alone ? undefined : `${id}tab${i}`} hidden={active !== i}>{content}</div>)}
    </div>
  );
}

/** Keeps the names of the signature schemes on one line. */
const unbroken = (text: string) => text.split(/(ML-DSA-\d+)/).map((part, i) => (i % 2 ? <span key={i} className={css.name}>{part}</span> : part));

interface MainnetProps { preview: boolean; view: PublicCheckout; paused: boolean; /** Nothing can be paid now, but what was opened before may still report a payment. */ blocked: boolean; paid: boolean; total: string; pay: (wallet: StandardWallet) => void; /** Whether this payment gets one, and how the buyer changes that. */ review: boolean; onReview: (on: boolean) => void; onAway: (away: boolean) => void; /** A window from before a reload, of which nothing is known. */ doubt: boolean; onDoubt: (doubt: boolean) => void; /** The window shows a QR code. */ onQr: (code: SavedCode) => void; onPaid: (receiptId: string) => Promise<void>; /** The window was closed, or went to another page, before it knew how its payment ended. */ onLeft: (sent: Sent) => void; children: ReactNode }
function MainnetPay({ preview, view, paused, blocked, paid, total, pay, review, onReview, onAway, doubt, onDoubt, onQr, onPaid, onLeft, children }: MainnetProps) {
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
  const offered = !paused && !blocked;
  return (
    <div className={css.method}>
      {offered && !doubt && (
        <div className={css.option}>
          <label><input type="checkbox" checked={review} disabled={preview || view.requireQavviCapsule} aria-describedby={`${id}review`} onChange={(e) => onReview(e.target.checked)} /><span>Review this payment before signing</span></label>
          <p id={`${id}review`} className={css.small}>{view.requireQavviCapsule ? 'The seller requires this. ' : ''}Optional integration with @qavvi/capsules, a separate project. The payment terms go to qavvi.xyz, encrypted, and are reviewed through a stand-in transfer. PQ402 compares every instruction of the transaction with the order. If either check fails, nothing is signed.</p>
        </div>
      )}
      {preview && <button type="button" className={css.pay} aria-disabled>Pay {total} with your wallet</button>}
      {/* It stays loaded, because the window it opened may still report a payment. */}
      {framed === true && !paid && <div hidden={paused}><NewWindow view={view} total={total} review={review} onAway={onAway} doubt={doubt} onDoubt={onDoubt} onQr={onQr} onPaid={onPaid} onLeft={onLeft} /></div>}
      {offered && framed === false && wallets?.map((wallet, i) => {
        const icon = walletIcon(wallet);
        return <button key={i} type="button" className={css.pay} onPointerEnter={warm} onFocus={warm} onClick={() => pay(wallet)}>{icon && <i aria-hidden style={{ backgroundImage: `url("${icon}")` }} />}<span>Pay with {wallet.name.slice(0, 40)}</span></button>;
      })}
      {offered && wallets?.length === 0 && <div className={css.none}><p>No Solana wallet was found in this browser. Install or open one, then reload this page.</p></div>}
      {(preview || (offered && Boolean(wallets?.length))) && <p className={css.small}>Your wallet shows the transfer before you sign. PQ402 then checks the signed transaction and sends it to Mainnet.</p>}
      {children}
    </div>
  );
}

const WATCH_MS = 3_000;
/** The only way from a frame to a browser wallet. The window that opens is an ordinary checkout, and reports back when it is paid. */
function NewWindow({ view, total, review, onAway, doubt, onDoubt, onQr, onPaid, onLeft }: Pick<MainnetProps, 'view' | 'total' | 'review' | 'onAway' | 'doubt' | 'onDoubt' | 'onQr' | 'onPaid' | 'onLeft'>) {
  const [away, setAway] = useState(false);
  const [problem, setProblem] = useState('');
  const opened = useRef<Window | null>(null);
  /** All that were opened here. One that went to another page can come back to the checkout and pay after all. */
  const windows = useRef<Window[]>([]);
  const sent = useRef<Sent | null>(null);
  const ended = useRef(false);
  /** Whether the window has said what it knows. One that was found again may close before it does. */
  const heard = useRef(true);
  const [missing, setMissing] = useState(false);
  /** Kept for the case that this frame is loaded again. */
  const note = (change: Partial<OpenedWindow>) => {
    const before = readWindow(view.id);
    if (before) saveWindow(view.id, { ...before, ...change });
  };
  /** Both at once, so that the page has no moment without a window or a doubt. It would stop watching then. */
  const known = () => { onAway(true); onDoubt(false); };
  const follow = useEffectEvent((one: Window) => { opened.current = one; note({ open: true }); setAway(true); known(); });
  const showsCode = useEffectEvent((code: SavedCode) => onQr(code));
  const isGone = useEffectEvent(() => {
    setAway(false);
    if (sent.current) { note({ open: false }); ended.current = true; onLeft(sent.current); }
    else if (heard.current) note({ open: false });
    else { setMissing(true); onDoubt(true); }
  });
  const finish = useEffectEvent(async (receiptId: string) => {
    if (ended.current) return;
    ended.current = true;
    try { await onPaid(receiptId); } catch (error) { ended.current = false; setProblem(`${explain(error, true)} Look at the receipt in the other window.`); }
  });
  const href = `/pay/${view.id}${review ? REVIEW_HASH : ''}`;
  useEffect(() => { onAway(away); }, [away, onAway]);
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const from = windows.current.find((one) => one === event.source);
      if (!from) return;
      if (readOpen(event, from, view.id, window.location.origin)) {
        heard.current = true;
        // It went to another page and has come back.
        if (!opened.current || opened.current === from || hasLeft(opened.current, view.id, window.location.origin)) follow(from);
      }
      const code = readQr(event, from, view.id, window.location.origin);
      if (code) { follow(from); showsCode(code); }
      const receiptId = readResult(event, from, view.id, window.location.origin);
      if (receiptId) void finish(receiptId);
      const payment = readSent(event, from, view.id, window.location.origin);
      if (payment) {
        follow(from);
        sent.current = payment;
        // This frame may be reloaded too, and then it must not ask for money again.
        save(view.id, payment);
      } else if (payment === null && from === opened.current) {
        sent.current = null;
        forgetOnly(view.id, 'sent');
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [view.id]);
  useEffect(() => {
    if (!away && !(doubt && view.kind === 'session')) return;
    let stopped = false;
    const gone = () => opened.current !== null && hasLeft(opened.current, view.id, window.location.origin);
    const timer = setInterval(async () => {
      const before = gone();
      // A session is paid once, so its status says it even if the window couldn't.
      if (view.kind === 'session') {
        const body = await api<{ session: PublicCheckout }>(`/checkout/sessions/${view.id}`, { ms: 10_000 }).catch(() => null);
        if (stopped) return;
        if (body?.session.receiptId) { await finish(body.session.receiptId); return; }
      }
      if (!before || !gone() || ended.current) return;
      isGone();
    }, WATCH_MS);
    return () => { stopped = true; clearInterval(timer); };
  }, [away, doubt, view.id, view.kind]);
  /** By its name. Without an address, a window that is there stays as it is, and an empty one opens if it isn't. */
  function goBack() {
    const name = readWindow(view.id)?.name;
    let found = name ? window.open('', name) : null;
    try { if (found?.location.href === 'about:blank') { found.close(); found = null; } } catch { /* It shows another site. */ }
    if (!found || hasLeft(found, view.id, window.location.origin)) { setMissing(true); return; }
    windows.current.push(found);
    opened.current = found;
    heard.current = false; ended.current = false;
    setMissing(false); setProblem(''); setAway(true); known();
    found.focus();
    askWindow(found, view.id, window.location.origin);
  }
  if (doubt && !away) return (
    <div className={css.none}>
      <p role="status">{missing ? 'That window is closed or doesn’t show this checkout any more, so this page can’t tell whether you paid there.' : 'You opened a payment window earlier, and this page can’t tell whether you paid there.'} If you approved a payment, don’t pay again. Your wallet shows it if you did.</p>
      <div className={page.actions}>
        {!missing && <button type="button" className={page.button} onClick={goBack}>Go back to that window</button>}
        <button type="button" className={page.button} data-quiet onClick={() => { note({ open: false }); setMissing(false); onDoubt(false); }}>I didn’t pay there</button>
      </div>
    </div>
  );
  return (
    <div className={css.none}>
      <p role="status">{away ? 'Finish the payment in the other window. This page updates when you have paid.' : 'Browser wallets open in their own window, so you can check the address before you pay.'}</p>
      <a className={page.button} href={href} target="_blank" rel="noopener" onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey) return;
        // It may be paying already, so there is never a second one next to it. One that shows another page can't pay.
        if (opened.current && !hasLeft(opened.current, view.id, window.location.origin)) { event.preventDefault(); opened.current.focus(); return; }
        if (sent.current) { event.preventDefault(); onLeft(sent.current); return; }
        // With `opener`, which the link itself leaves out. If the browser refuses, the link still works.
        const name = newWindowName();
        const next = window.open(href, name);
        if (!next) return;
        event.preventDefault();
        opened.current = next;
        windows.current.push(next);
        ended.current = false;
        heard.current = true;
        saveWindow(view.id, { name, open: true });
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

/** Where the buyer can look the payment up without PQ402. */
const transactionHref = (transaction: string, network: string) => (network === MAINNET ? `https://solscan.io/tx/${encodeURIComponent(transaction)}` : `/inspector?tx=${encodeURIComponent(transaction)}`);

/** Shown before the wallet is asked, and for as long as the payment is open. The buyer can go on. */
export const ForgetfulNotice = () => <p className={page.error} role="note">This browser can’t save your payment. Keep this tab open until you see your receipt. If you reload or close it after you sign, ask the seller before you pay again.</p>;

const BLOCKED: Record<string, [title: string, text: string]> = {
  paused: ['This link is paused', 'The seller has paused payments. If you already paid, don’t pay again: your payment still counts.'],
  expired: ['This checkout has expired', 'Ask the seller for a new one. If you already paid, your receipt is still valid.'],
  replaced: ['There is a newer checkout for this order', 'Go back to the seller and use the new one. If you already paid here, ask the seller before you pay again.'],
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
