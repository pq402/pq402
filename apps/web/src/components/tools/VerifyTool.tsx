'use client';
import { useEffect, useEffectEvent, useId, useRef, useState, type ChangeEvent } from 'react';
import { RECEIPT_KEY, runLivePayment } from '@/lib/live-payment';
import { decodeReceipt, fetchReceipt, jsonOf, MAX_INPUT_CHARS, parseReceiptInput, readVerifyLink, readVerifyRequest, receiptApiPath, type ReceiptInput, type VerifyRequest } from '@/lib/receipt-link';
import { getLenis } from '@/lib/scroll';
import type { Check, Proof, ReceiptProof, ReceiptStatus, TransactionProof, VerdictProof } from '@/lib/verify-proof';
import type { SignedDeliveryReceipt } from '@pq402xyz/sdk';
import { Code, Copy } from '../Code';
import css from '../page.module.css';
import kit from './Tool.module.css';
import own from './VerifyTool.module.css';
import { ByNetwork } from '../site/ByNetwork';

type Verifier = typeof import('@/lib/verify-proof');
let loading: Promise<Verifier> | undefined;
/** Loaded once, as soon as the page mounts, so that a check still works if the connection drops later. */
const loadVerifier = () => (loading ??= import('@/lib/verify-proof').catch(() => {
  loading = undefined;
  throw new Error('The verifier didn’t load. Check your connection and reload the page.');
}));

const message = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);
/** Which request brought the result here, if any. Checking a receipt never makes one. */
type Network = { request: string; purpose: string } | null;
const EDGENET: Network = { request: 'getTransaction', purpose: 'to fetch the transaction from the test network' };
const pretty = (value: SignedDeliveryReceipt | ReceiptInput) => JSON.stringify(value, null, 2);

export function VerifyTool() {
  const id = useId();
  const [input, setInput] = useState('');
  const [ready, setReady] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [busy, setBusy] = useState<'' | 'verify' | 'live'>('');
  const [error, setError] = useState('');
  const [proof, setProof] = useState<Proof | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const main = useRef<HTMLDivElement>(null);
  /** Counts what the visitor starts, so an answer that comes late can't replace a newer one. */
  const turn = useRef(0);
  const [network, setNetwork] = useState<Network>(null);
  const isId = /^\s*[0-9a-f]{64}\s*$/i.test(input);
  const isLink = !isId && /^\s*https?:\/\//i.test(input);

  function begin(kind: 'verify' | 'live') {
    setBusy(kind); setError(''); setProof(null); setNetwork(null);
    return (turn.current += 1);
  }
  function edit(value: string) {
    turn.current += 1;
    setInput(value); setBusy(''); setProof(null); setError('');
  }
  async function run(work: (verifier: Verifier) => Proof | Promise<Proof>, used: Network = null) {
    const mine = begin('verify');
    try {
      const verifier = await loadVerifier();
      setReady('ready');
      const result = await work(verifier);
      if (mine === turn.current) { setProof(result); setNetwork(used); }
    } catch (e) { if (mine === turn.current) setError(message(e, 'The receipt couldn’t be checked. Reload the page and try again.')); }
    finally { if (mine === turn.current) setBusy(''); }
  }
  /** Files, links and handed-over receipts come this way. It can't reach the network, whatever they hold. */
  const checkReceipt = (read: () => ReceiptInput & { json?: string }, used: Network = null) => run((verifier) => {
    const { json, ...given } = read();
    setInput(pretty(given.order ? given : given.receipt));
    return verifier.verifyReceipt(given.receipt, undefined, given.order, json);
  }, used);
  const checkText = (text: string, used: Network = null) => checkReceipt(() => ({ ...parseReceiptInput(text), json: jsonOf(text) }), used);
  const checkTransaction = (id: string) => run((verifier) => verifier.verifyTransaction(id), EDGENET);
  /** Fetches first, and only then checks: the check gets text, as if it had been pasted. */
  async function checkById(id: string) {
    const mine = begin('verify');
    try {
      const text = await fetchReceipt(id);
      if (mine === turn.current) await checkText(text, { request: `GET ${receiptApiPath(id)}`, purpose: 'to fetch the receipt from this site’s API' });
    } catch (e) { if (mine === turn.current) { setError(message(e, 'The receipt couldn’t be fetched. Try again in a moment.')); setBusy(''); } }
  }
  function submit() {
    let request: VerifyRequest;
    try { request = readVerifyRequest(input, window.location.host); } catch (e) { begin('verify'); setBusy(''); setError(message(e, 'That link couldn’t be read. Paste the receipt itself instead.')); return; }
    const { kind, value } = request;
    if (kind === 'id' || kind === 'receipt-id') void checkById(value);
    else if (kind === 'transaction') void checkTransaction(value);
    else if (kind === 'link') void checkReceipt(() => ({ receipt: decodeReceipt(value) }));
    else void run((verifier) => verifier.verifyInput(value));
  }
  const loadSample = () => run((verifier) => {
    setInput(pretty(verifier.SAMPLE_RECEIPT));
    return verifier.verifyReceipt(verifier.SAMPLE_RECEIPT);
  });

  async function openFile(event: ChangeEvent<HTMLInputElement>) {
    const picked = event.target.files?.[0];
    event.target.value = ''; // So the same file can be picked again.
    if (!picked) return;
    edit('');
    const mine = turn.current;
    if (picked.size > MAX_INPUT_CHARS) { setError('That file is too large to be a PQ402 receipt. Choose another file.'); return; }
    try {
      const text = await picked.text();
      if (mine === turn.current) await checkText(text);
    } catch { if (mine === turn.current) setError('Your browser couldn’t read that file. Try it again, or paste the receipt.'); }
  }

  async function live() {
    const mine = begin('live');
    try {
      const { receipt } = await runLivePayment();
      if (mine === turn.current) await checkReceipt(() => ({ receipt }), { request: 'a faucet request and a payment', purpose: 'to make the test payment through this site’s API' });
    } catch (e) { if (mine === turn.current) { setError(message(e, 'The test payment didn’t settle. Try again.')); setBusy(''); } }
  }

  const openAddress = useEffectEvent((handedOver: string | null) => {
    const link = readVerifyLink(window.location.search, window.location.hash);
    if (link?.kind === 'receipt') void checkReceipt(() => ({ receipt: decodeReceipt(link.value) }));
    else if (link) { setInput(link.value); void checkTransaction(link.value); }
    else if (handedOver) void checkText(handedOver);
  });
  useEffect(() => {
    loadVerifier().then(() => setReady('ready'), () => setReady('failed'));
    // The home page demo can hand its receipt over. It's removed even if a link comes first.
    let saved: string | null = null;
    try { saved = sessionStorage.getItem(RECEIPT_KEY); sessionStorage.removeItem(RECEIPT_KEY); } catch { /* Storage can be blocked. */ }
    openAddress(saved);
    // A second #receipt= link doesn't reload the page.
    const changed = () => { if (/^#(receipt|tx)=/.test(window.location.hash)) openAddress(null); };
    window.addEventListener('hashchange', changed);
    return () => window.removeEventListener('hashchange', changed);
  }, []);

  // On a phone the answer is below the form. Bring it up if it's out of sight.
  useEffect(() => {
    const target = main.current;
    if (!target || (!proof && !error) || target.getBoundingClientRect().top < window.innerHeight * 0.7) return;
    const lenis = getLenis();
    if (lenis) lenis.scrollTo(target);
    else target.scrollIntoView({ block: 'start' });
  }, [proof, error]);

  return (
    <div className={css.row}>
      <form className={`${css.side} ${kit.panel}`} onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <div className={css.field}>
          <label htmlFor={id}>Receipt JSON, pq402.com receipt link, or ID</label>
          <textarea id={id} className={`${css.input} ${own.paste}`} value={input} onChange={(e) => edit(e.target.value)} aria-describedby={`${id}-ready`} spellCheck={false} autoCapitalize="off" autoCorrect="off" placeholder={'{ "fields": { … }, "signature": "…" }\n\nor https://pq402.com/receipt/…\n\nor 64 hex characters'} data-lenis-prevent />
          <p id={`${id}-ready`} className={`${css.note} ${own.ready}`} data-state={isId || isLink ? 'online' : ready}>
            {isId ? 'This may be a receipt ID or a transaction ID. Choose one below, and it’s fetched before the check.' : isLink ? 'The receipt is fetched from pq402.com first, then checked in this browser.' : { loading: 'Loading the verifier.', ready: 'Ready. Works offline.', failed: 'The verifier didn’t load. Reload the page.' }[ready]}
          </p>
        </div>
        <div className={`${css.actions} ${kit.actions}`}>
          <button className={css.button} disabled={Boolean(busy)}>{busy === 'verify' ? 'Checking' : 'Verify receipt'}</button>
          {isId && <button type="button" className={css.button} data-quiet disabled={Boolean(busy)} onClick={() => void checkTransaction(input)}>Check transaction</button>}
          <button type="button" className={css.button} data-quiet disabled={Boolean(busy)} onClick={() => void loadSample()}>Load a sample receipt</button>
          <button type="button" className={css.button} data-quiet disabled={Boolean(busy)} onClick={() => file.current?.click()}>Open a receipt file</button>
          <input ref={file} type="file" accept=".json,application/json" hidden aria-label="Receipt file" onChange={(e) => void openFile(e)} />
        </div>
        <p className={css.note}>Receipts you paste or open stay in this browser. A receipt in a <code>?receipt=</code> link is part of the web address, so PQ402’s host receives it when the page loads.</p>
        <ByNetwork ended={null} up={<div className={own.second}>
          <button type="button" className={css.button} data-quiet disabled={Boolean(busy)} onClick={() => void live()}>{busy === 'live' ? 'Paying' : 'Make a test payment'}</button>
          <p className={css.note}>Solana test network · Test SOL. Settles a payment and verifies its receipt here, in a few seconds.</p>
        </div>} />
      </form>
      <div ref={main} className={`${css.main} ${own.main}`}>
        {error && <p className={css.error} role="alert">{error}</p>}
        {/* Only the verdict is announced. The details follow it in reading order. */}
        <div role="status" className={own.verdict}>
          {proof?.kind === 'receipt' && <ReceiptVerdict proof={proof} />}
          {proof?.kind === 'transaction' && <h2 className="title">{proof.title}</h2>}
        </div>
        {proof && <NetworkUse used={network} />}
        {proof?.kind === 'receipt' && <ReceiptDetails proof={proof} />}
        {proof?.kind === 'transaction' && <><Checks checks={proof.checks} /><Transfer proof={proof} /></>}
        {!proof && !error && <Explain />}
      </div>
    </div>
  );
}

/** Says exactly which step used the network. */
function NetworkUse({ used }: { used: Network }) {
  return (
    <dl className={`${css.rows} ${kit.sheet}`}>
      <div><dt>Network used</dt><dd>{used ? <>Used {used.purpose}: <span className={own.request}>{used.request}</span>. The checks then ran in this browser.</> : 'None for this check. It ran in this browser.'}</dd></div>
    </dl>
  );
}

function Explain() {
  return (
    <>
      <h2 className="title">What the verifier checks</h2>
      <dl className={`${css.rows} ${kit.sheet}`}>
        <div><dt>Signature</dt><dd>The ML-DSA-65 signature must match the receipt’s exact contents. One changed character makes it fail.</dd></div>
        <div><dt>Receipt hash</dt><dd>The BLAKE3 hash of the contents is computed again. It is the receipt’s ID.</dd></div>
        <div><dt>Signer</dt><dd>The key must be the one PQ402 publishes, which is built into this page. A receipt signed with any other key is marked.</dd></div>
        <div><dt>Order</dt><dd>A checkout receipt comes with its order. Each line, the total and the recipients must match what was signed.</dd></div>
        <div><dt>Links and IDs</dt><dd>A receipt link or ID is fetched from pq402.com, then goes through the same checks.</dd></div>
        <div><dt>Test network</dt><dd><ByNetwork up="For a test payment, you can also fetch the transaction, compute its BLAKE3 ID again and verify both ML-DSA-44 signatures." ended="Solana’s test network has ended, so its transactions can’t be fetched. The receipt of a test payment can still be checked." /></dd></div>
      </dl>
    </>
  );
}

const verdicts: Record<ReceiptStatus, { badge: string; title: string; body: string; mark: string }> = {
  genuine: { badge: 'Valid', title: 'PQ402 signed this receipt', body: 'Its contents haven’t changed since they were signed, and the key is the one PQ402 publishes.', mark: 'M1.5 6.5 4.5 9.5 10.5 2.5' },
  foreign: { badge: 'Not PQ402’s key', title: 'Not signed by PQ402', body: 'The signature is valid, but it was made with another key. Don’t accept this as a PQ402 receipt.', mark: 'M6 1.5v6M6 9v1.5' },
  invalid: { badge: 'Invalid', title: 'This receipt is not valid', body: 'A check failed, so don’t rely on anything it says.', mark: 'M2 2l8 8M10 2l-8 8' },
};

function ReceiptVerdict({ proof }: { proof: ReceiptProof }) {
  const view = verdicts[proof.status];
  return (
    <>
      <p className={own.badge} data-status={proof.status}><svg viewBox="0 0 12 12" aria-hidden><path d={view.mark} /></svg>{view.badge}</p>
      <h2 className="title">{view.title}</h2>
      <p>{view.body}</p>
    </>
  );
}

const shortKey = (key: string) => (key.length > 40 ? `${key.slice(0, 20)}…${key.slice(-12)}` : key);

function amountOf({ amount, asset }: SignedDeliveryReceipt['fields'], network: ReceiptProof['network']['id']): string {
  if (network === 'edgenet') return `${amount} lamports of test SOL`;
  if (network === 'local') return `${amount} simulated lamports`;
  if (network === 'bridge' && asset === 'USDC') return `${amount} millionths of a USDC, on Mainnet`;
  if (network === 'bridge' && asset === 'SOL') return `${amount} lamports, on Mainnet`;
  return `${amount} ${asset}, in its smallest unit`;
}

function ReceiptDetails({ proof }: { proof: ReceiptProof }) {
  const { receipt: { fields, publicKey }, network, status } = proof;
  return (
    <>
      <Checks checks={proof.checks} />
      <dl className={`${css.rows} ${kit.sheet}`}>
        <div><dt>Algorithm</dt><dd>ML-DSA-65</dd></div>
        <div><dt>Network</dt><dd>{network.label}</dd></div>
        <div><dt>Signer’s public key</dt><dd className={own.copyRow}><code>{shortKey(publicKey)}</code><Copy text={publicKey} what="the full public key" /></dd></div>
        <div><dt>BLAKE3 receipt hash</dt><dd data-mono>{proof.hash}</dd></div>
      </dl>
      <div className={own.group}>
        <h3 className="subtitle">{status === 'invalid' ? 'What it claims' : 'What was signed'}</h3>
        <dl className={`${css.rows} ${kit.sheet}`}>
          <div><dt>Transaction</dt><dd data-mono>{fields.transaction}</dd></div>
          <div><dt>Payer</dt><dd data-mono>{fields.payer}</dd></div>
          <div><dt>Paid to</dt><dd data-mono>{fields.payTo}</dd></div>
          <div><dt>Amount</dt><dd>{amountOf(fields, network.id)}</dd></div>
          <div><dt>Resource</dt><dd>{fields.resource}</dd></div>
          <div><dt>Settled</dt><dd>{fields.settledAt}</dd></div>
        </dl>
        {proof.order && <dl className={`${css.rows} ${kit.sheet}`}>
          <div><dt>Order</dt><dd>{proof.order.title}</dd></div>
          <div><dt>Seller’s name</dt><dd>{proof.order.merchantName}. Chosen by the seller, and not verified.</dd></div>
          {proof.order.lineItems.map((line, i) => <div key={i}><dt>Line {i + 1}</dt><dd>{line.quantity} × {line.description}, {line.unitAmount} each</dd></div>)}
          <div><dt>Total</dt><dd>{proof.order.total}{proof.order.discount !== '0' && `, after a discount of ${proof.order.discount}`}</dd></div>
        </dl>}
        <Code label="Canonical payload" wrap>{proof.payload}</Code>
        <p className={css.note}>The signature and the hash both cover the text <code>pq402-delivery-receipt-v1</code>, a zero byte, then this JSON.</p>
      </div>
      {network.id === 'bridge' && <p className={css.note}>Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt. To see the transfer, look up the transaction on Solana Explorer.</p>}
      {status === 'genuine' && <p className={css.note}>A valid receipt shows that PQ402 signed these contents. It doesn’t show that anything was delivered. Receipts are public, so to confirm that the person who sent it is the payer, <a href="/docs/receipt-access">ask for a signed proof</a>.</p>}
      {(proof.review || proof.verdict) && (
        <section className={own.group} aria-label="Qavvi Capsule Review">
          <h3 className="subtitle">Qavvi Capsule Review</h3>
          {proof.verdict ? <Verdict verdict={proof.verdict} /> : <p className={css.note}>This receipt names the review’s digest and has no verdict.</p>}
          {proof.review && <ReviewCheck receipt={proof.receipt} digest={proof.review} />}
        </section>
      )}
      {status !== 'invalid' && network.id === 'edgenet' && <ByNetwork up={<EdgenetCheck receipt={proof.receipt} />} ended={null} />}
    </>
  );
}

const verdictTitles: Record<VerdictProof['status'], { badge: string; data: ReceiptStatus; body: string }> = {
  verified: { badge: 'Verdict verified', data: 'genuine', body: 'The verdict fits this payment, and it is part of what PQ402 signed.' },
  fits: { badge: 'Not verified', data: 'foreign', body: 'The verdict fits these terms, but the receipt around it didn’t pass every check above. Don’t rely on it.' },
  mismatch: { badge: 'Verdict doesn’t match', data: 'invalid', body: 'The verdict doesn’t fit this payment, so don’t rely on it.' },
};

/** Shown for every receipt that carries a verdict. It was compared with the receipt itself, with no request. */
function Verdict({ verdict: { status, checks, value } }: { verdict: VerdictProof }) {
  const view = verdictTitles[status];
  return (
    <>
      <div className={own.verdict}>
        <p className={own.badge} data-status={view.data}><svg viewBox="0 0 12 12" aria-hidden><path d={verdicts[view.data].mark} /></svg>{view.badge}</p>
        <p>{view.body}</p>
      </div>
      <Checks checks={checks} />
      {value && <dl className={`${css.rows} ${kit.sheet}`}>
        <div><dt>Verdict ID</dt><dd data-mono>{value.verdictId}</dd></div>
        <div><dt>Policy hash</dt><dd data-mono>{value.policyHash}</dd></div>
        <div><dt>Transaction digest</dt><dd data-mono>{value.txDigest}</dd></div>
        <div><dt>Reviewed</dt><dd>{value.reviewedAt}</dd></div>
      </dl>}
      <p className={css.note}>The payer’s client reports the verdict. This page checks that it fits the payment. Neither the page nor PQ402’s facilitator checks Qavvi’s own signature. To check it, use @qavvi/capsules with the evidence.</p>
    </>
  );
}

function ReviewCheck({ receipt, digest }: { receipt: SignedDeliveryReceipt; digest: string }) {
  const id = useId();
  const [input, setInput] = useState('');
  const [error, setError] = useState('');
  const [checks, setChecks] = useState<Check[] | null>(null);
  async function check() {
    setError(''); setChecks(null);
    try { setChecks((await loadVerifier()).checkReview(receipt, input)); }
    catch (e) { setError(message(e, 'That evidence couldn’t be checked. Paste it exactly as it was saved.')); }
  }
  return (
    <form className={own.group} onSubmit={(e) => { e.preventDefault(); void check(); }}>
      <dl className={`${css.rows} ${kit.sheet}`}><div><dt>Review digest</dt><dd data-mono>{digest}</dd></div></dl>
      <p className={css.note}>The payer’s authorization names this review digest. The facilitator copies it and doesn’t check the review. This is an optional integration with @qavvi/capsules, a separate project. It reviews the payment’s terms through a stand-in transfer and doesn’t review the exact transaction that the wallet signed.{receipt.fields.transactionDigest && ' The receipt also names the digest of the exact transaction, which the facilitator compared with the finalized bytes.'}</p>
      <div className={css.field}>
        <label htmlFor={id}>Review evidence as JSON, if you have it</label>
        <textarea id={id} className={`${css.input} ${own.evidence}`} value={input} onChange={(e) => { setInput(e.target.value); setChecks(null); setError(''); }} aria-describedby={`${id}-note`} spellCheck={false} autoCapitalize="off" autoCorrect="off" data-lenis-prevent />
      </div>
      <div className={css.actions}><button className={css.button} data-quiet>Check the evidence</button></div>
      <p id={`${id}-note`} className={css.note}>Compared in this browser and never sent. To also check which payment the review was for, paste <code>{'{ "evidence": …, "authorization": … }'}</code>. To check Qavvi’s own signature, use @qavvi/capsules.</p>
      {error && <p className={css.error} role="alert">{error}</p>}
      <div role="status">{checks && <Checks checks={checks} />}</div>
    </form>
  );
}

function EdgenetCheck({ receipt }: { receipt: SignedDeliveryReceipt }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [proof, setProof] = useState<TransactionProof | null>(null);
  async function check() {
    setBusy(true); setError(''); setProof(null);
    try { setProof(await (await loadVerifier()).checkOnEdgenet(receipt)); }
    catch (e) { setError(message(e, 'The test network couldn’t be checked. Try again in a moment.')); }
    finally { setBusy(false); }
  }
  return (
    <div className={own.online}>
      <button type="button" className={css.button} data-quiet disabled={busy} onClick={() => void check()}>{busy ? 'Checking the test network' : 'Check the test network too'}</button>
      <p className={css.note}>Looks up the transaction on the test network by its ID. The receipt isn’t sent.</p>
      {error && <p className={css.error} role="alert">{error}</p>}
      <div role="status" className={own.verdict}>{proof && <h3 className="subtitle">{proof.title}</h3>}</div>
      {proof && <Checks checks={proof.checks} />}
    </div>
  );
}

const STATES = { pass: 'Passed.', fail: 'Failed.', skip: 'Not checked.' };
const Checks = ({ checks }: { checks: Check[] }) => (
  <dl className={`${css.rows} ${kit.sheet}`}>
    {checks.map((c) => <div key={c.label} data-state={c.state}><dt>{c.label}</dt><dd><span className={css.state}>{STATES[c.state]}</span> {c.detail}</dd></div>)}
  </dl>
);

function Transfer({ proof: { inspection } }: { proof: TransactionProof }) {
  if (!inspection?.transfer) return null;
  const { from, to, lamports } = inspection.transfer;
  return (
    <dl className={`${css.rows} ${kit.sheet}`}>
      <div><dt>Transaction</dt><dd data-mono>{inspection.id}</dd></div>
      <div><dt>Payer</dt><dd data-mono>{from}</dd></div>
      <div><dt>Paid to</dt><dd data-mono>{to}</dd></div>
      <div><dt>Amount</dt><dd>{lamports} lamports of test SOL</dd></div>
    </dl>
  );
}
