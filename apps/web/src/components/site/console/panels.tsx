'use client';
import { useEffect, useId, useRef, useState } from 'react';
import type { SignedDeliveryReceipt } from '@pq402xyz/sdk';
import { RECEIPT_KEY } from '@/lib/live-payment';
import type { Check, ReceiptProof, TransactionProof } from '@/lib/verify-proof';
import { Unbroken } from '../../ui';
import css from './console.module.css';
import { Box, CopyButton, Head, n, short } from './parts';
import type { Payment } from './use-live-run';

/** The visitor's own receipt, or a real one that pq402.com returned for a test payment. Loaded when a tab needs it. */
type Shown = { receipt: SignedDeliveryReceipt; own: boolean };
function useReceipt(mine?: Payment): Shown | null {
  const [sample, setSample] = useState<SignedDeliveryReceipt | null>(null);
  useEffect(() => {
    if (mine || sample) return;
    let live = true;
    import('@/lib/sample-receipt').then((m) => { if (live) setSample(m.SAMPLE_RECEIPT); }, () => {});
    return () => { live = false; };
  }, [mine, sample]);
  return mine ? { receipt: mine.receipt, own: true } : sample && { receipt: sample, own: false };
}
const label = (own: boolean) => (own ? 'Your receipt' : 'Sample receipt');
const date = (iso: string) => `${iso.slice(0, 10)}, ${iso.slice(11, 16)} UTC`;
/** /verify picks the receipt up from here, so it never goes into the address. */
const handOver = (receipt: SignedDeliveryReceipt) => { try { sessionStorage.setItem(RECEIPT_KEY, JSON.stringify(receipt, null, 2)); } catch { /* The verifier opens empty instead. */ } };
const VerifierLink = ({ receipt }: { receipt: SignedDeliveryReceipt }) => <a className={css.more} href="/verify" onClick={() => handOver(receipt)}>Open in the Receipt Verifier</a>;

/** `ended`: the test network is gone for good, so nothing here offers to ask it or to make a payment on it. */
export function VerifyPanel({ mine, ended }: { mine?: Payment; ended: boolean }) {
  const shown = useReceipt(mine);
  return shown ? <Verifier key={shown.receipt.hash} {...shown} ended={ended} /> : <Loading />;
}
const Loading = () => <p className={css.quiet}>Loading the receipt.</p>;
const verdicts: Record<ReceiptProof['status'], string> = { genuine: 'Valid. PQ402 signed this receipt.', foreign: 'The signature is valid, but the key isn’t the one PQ402 publishes.', invalid: 'Not valid. Don’t rely on this receipt.' };
const RESULT = { pass: 'passed', fail: 'failed', skip: 'not checked' };

function Verifier({ receipt, own, ended }: Shown & { ended: boolean }) {
  const [proof, setProof] = useState<ReceiptProof | null>(null);
  const [chain, setChain] = useState<TransactionProof | null>(null);
  const [busy, setBusy] = useState<'' | 'receipt' | 'chain'>('');
  const [error, setError] = useState('');
  const found = useRef<HTMLDivElement>(null);
  // The button goes once the test network has answered. If it had the focus, the answer takes it.
  useEffect(() => { if (chain && document.activeElement === document.body) found.current?.focus({ preventScroll: true }); }, [chain]);
  async function check(kind: 'receipt' | 'chain') {
    if (busy) return;
    setBusy(kind); setError('');
    try {
      const verifier = await import('@/lib/verify-proof');
      if (kind === 'receipt') setProof(verifier.verifyReceipt(receipt));
      else setChain(await verifier.checkOnEdgenet(receipt));
    } catch (caught) { setError(kind === 'chain' && caught instanceof Error ? caught.message : 'The verifier didn’t load. Check your connection and try again.'); }
    finally { setBusy(''); }
  }
  const checks: Pick<Check, 'label' | 'state'>[] = [...(proof?.checks ?? []), ...(chain?.checks ?? [])];
  return (
    <>
      <Head over={label(own)} aside={date(receipt.fields.settledAt)} title="Verify a signed receipt" sub="Checked in this browser, not on our server" />
      <Box name="ML-DSA-65 receipt" fact={proof ? `${checks.filter((c) => c.state === 'pass').length} of ${checks.length} passed` : 'not checked yet'}>
        <table className={css.wire}>
          <caption className="sr-only">Checks on this receipt</caption>
          <tbody>
            {(checks.length ? checks : ['Signature', 'Receipt hash', 'Signer'].map((name) => ({ label: name, state: null }))).map((c, i) => (
              <tr key={c.label} data-check={c.state ?? undefined}><td>{i + 1}</td><th scope="row">{c.label}</th><td>{c.state ? RESULT[c.state] : 'waiting'}</td></tr>
            ))}
          </tbody>
        </table>
      </Box>
      <div className={css.panel}>
        <div ref={found} role="status" tabIndex={-1}><p><strong>{proof ? verdicts[proof.status] : 'Run the check yourself'}</strong></p>
          {chain && <p>{chain.title}.</p>}
          {!proof && <p className={css.quiet}><Unbroken>It checks the ML-DSA-65 signature, computes the BLAKE3 hash again and compares the signer with the key PQ402 publishes.</Unbroken></p>}</div>
        {proof && <><p className={css.quiet}>BLAKE3 receipt hash, computed here</p><code className={css.id}>{proof.hash}</code></>}
        {error && <p role="alert">{error}</p>}
        {!proof
          ? <button type="button" className={css.small} aria-disabled={Boolean(busy)} onClick={() => void check('receipt')}>{busy ? 'Checking' : 'Verify receipt'}</button>
          : !chain && !ended && <button type="button" className={css.small} aria-disabled={Boolean(busy)} onClick={() => void check('chain')}>{busy ? 'Checking the test network' : 'Check the test network too'}</button>}
      </div>
      <VerifierLink receipt={receipt} />
    </>
  );
}

export function ReceiptsPanel({ mine, ended }: { mine?: Payment; ended: boolean }) {
  const shown = useReceipt(mine);
  if (!shown) return <Loading />;
  const { receipt, own } = shown, { fields } = receipt;
  const rows: [string, string, string?][] = [
    ['transaction', short(fields.transaction, 12, 8), fields.transaction], ['payer', short(fields.payer, 12, 8), fields.payer], ['payTo', short(fields.payTo, 12, 8), fields.payTo],
    ['amount', `${n(Number(fields.amount))} lamports`], ['resource', fields.resource.replace(/^https?:\/\//, ''), fields.resource], ['settledAt', fields.settledAt],
    ['signature', `${n(atob(receipt.signature).length)} bytes`],
  ];
  return (
    <>
      <Head over={label(own)} aside={date(fields.settledAt)} title="ML-DSA-65 receipt" sub="Solana test network, test SOL" fact={own ? 'Verified here' : 'From pq402.com'} ok={own} />
      <Box name="receipt.json" fact={<CopyButton text={JSON.stringify(receipt, null, 2)} what="the receipt as JSON" />}>
        <dl className={css.fields}>{rows.map(([name, value, full]) => <div key={name}><dt>{name}</dt><dd title={full}>{value}</dd></div>)}</dl>
      </Box>
      <div className={css.panel}>
        <p className={css.pair}><strong>BLAKE3 receipt hash</strong><CopyButton text={receipt.hash} what="the receipt hash" /></p>
        <code className={css.id}>{receipt.hash}</code>
        {!own && <p className={css.quiet}>{ended ? 'PQ402 signed this receipt for a payment on Solana’s test network, which has ended.' : 'A real receipt for a test payment. Run live tx to get your own.'}</p>}
      </div>
      <VerifierLink receipt={receipt} />
    </>
  );
}

const SNIPPET = `<script src="https://pq402.com/embed.js" async></script>
<button type="button"
  data-pq402-link="pl_...">Pay</button>`;
/** Up to six decimals and a billion USDC, like /pay. */
const parse = (raw: string) => (/^\d{1,10}(\.\d{0,6})?$/.test(raw.trim()) && +raw > 0 && +raw <= 1e9 ? raw.trim().replace(/\.$/, '') : null);
const show = (price: string) => { const [whole, cents = ''] = price.split('.'); return `${BigInt(whole!).toLocaleString('en-US')}.${cents.padEnd(2, '0')}`; };

export function PayPanel() {
  const id = useId();
  const [item, setItem] = useState('Pro plan');
  const [raw, setRaw] = useState('29');
  const price = parse(raw);
  const total = price ? `${show(price)} USDC` : 'Enter a price';
  return (
    <>
      <Head over="Checkout Links" aside="SOL or USDC" title="Checkout link and embed" sub="Paid straight to your wallet" />
      <Box name="index.html" fact={<CopyButton text={SNIPPET} what="the embed code" />}>
        <pre className={css.code} tabIndex={0} aria-label="Embed code"><code>{SNIPPET}</code></pre>
      </Box>
      <p className={`${css.quiet} ${css.under}`}>Your link’s ID goes in place of <code>pl_...</code></p>
      <div className={`${css.panel} ${css.pay}`}>
        <div className={css.inputs}>
          <label htmlFor={`${id}item`}>Item<input id={`${id}item`} value={item} maxLength={80} autoComplete="off" onChange={(e) => setItem(e.target.value)} /></label>
          <label htmlFor={`${id}price`}>Price in USDC<input id={`${id}price`} value={raw} inputMode="decimal" maxLength={16} autoComplete="off" aria-invalid={!price || undefined} onChange={(e) => setRaw(e.target.value)} /></label>
        </div>
        <div className={css.checkout} role="group" aria-label="Checkout preview">
          <small>Preview</small><span>{item.trim() || 'Your item'}</span><strong>{total}</strong><i>{price ? `Pay ${total}` : 'Pay'}</i>
        </div>
      </div>
      <p className={css.quiet}><Unbroken>Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.</Unbroken></p>
      <a className={css.more} href={`/pay#title=${encodeURIComponent(item.trim())}&price=${price ?? ''}`}>Create this checkout link</a>
    </>
  );
}
