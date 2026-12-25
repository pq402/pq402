'use client';
import { useEffect, useId, useState } from 'react';
import { RECEIPT_KEY, runLivePayment } from '@/lib/live-payment';
import type { Proof } from '@/lib/verify-proof';
import css from '../page.module.css';

export function VerifyTool() {
  const id = useId();
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState<'' | 'verify' | 'sample'>('');
  const [error, setError] = useState('');
  const [proof, setProof] = useState<Proof | null>(null);

  async function check(value: string) {
    setBusy('verify'); setError(''); setProof(null);
    try { setProof(await (await import('@/lib/verify-proof')).verifyInput(value)); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not check that.'); }
    finally { setBusy(''); }
  }
  async function sample() {
    setBusy('sample'); setError(''); setProof(null);
    try {
      const text = JSON.stringify((await runLivePayment()).receipt, null, 2);
      setInput(text);
      await check(text);
    } catch (e) { setError(e instanceof Error ? e.message : 'The test payment failed.'); }
    finally { setBusy(''); }
  }
  // The home page demo can hand its receipt over.
  useEffect(() => {
    let saved: string | null = null;
    try { saved = sessionStorage.getItem(RECEIPT_KEY); sessionStorage.removeItem(RECEIPT_KEY); } catch { /* Storage can be blocked. */ }
    if (saved) { setInput(saved); void check(saved); }
  }, []);

  return (
    <div className={css.row}>
      <form className={css.side} style={{ justifyItems: 'stretch' }} onSubmit={(e) => { e.preventDefault(); void check(input); }}>
        <div className={css.field}>
          <label htmlFor={id}>Receipt JSON or BLAKE3 transaction ID</label>
          <textarea id={id} className={css.input} value={input} onChange={(e) => { setInput(e.target.value); setProof(null); setError(''); }} spellCheck={false} autoCapitalize="off" autoCorrect="off" placeholder={'{ "fields": { … }, "signature": "…" }\n\nor 64 hex characters'} data-lenis-prevent />
        </div>
        <div className={css.actions}>
          <button className={css.button} disabled={Boolean(busy)}>{busy === 'verify' ? 'Checking' : 'Verify'}</button>
          <button type="button" className={css.button} data-quiet disabled={Boolean(busy)} onClick={() => void sample()}>{busy === 'sample' ? 'Making a test payment' : 'Get a live receipt'}</button>
        </div>
        <p className={css.note}>“Get a live receipt” settles a real test payment on Edgenet, then checks its receipt. It takes a few seconds.</p>
      </form>
      <div className={css.main} aria-live="polite">
        {error && <p className={css.error} role="alert">{error}</p>}
        {proof ? <Result proof={proof} /> : !error && <Explain />}
      </div>
    </div>
  );
}

function Explain() {
  return (
    <>
      <h2 className="title">What gets checked</h2>
      <dl className={css.rows}>
        <div><dt>Signature</dt><dd>The ML-DSA-65 signature on a receipt, or both ML-DSA-44 signatures on a transaction. Your browser does the maths.</dd></div>
        <div><dt>Issuer</dt><dd>The receipt’s key against the one PQ402 publishes. Anyone can sign a receipt with a key of their own, so this matters.</dd></div>
        <div><dt>Transaction</dt><dd>Edgenet’s copy is fetched and hashed again with BLAKE3. The payer, recipient and amount have to match the receipt.</dd></div>
      </dl>
    </>
  );
}

function Result({ proof }: { proof: Proof }) {
  const { receipt, inspection } = proof;
  const transfer = inspection?.transfer;
  return (
    <>
      <h2 className="title">{proof.title}</h2>
      <dl className={css.rows}>
        {proof.checks.map((c) => <div key={c.label} data-state={c.state}><dt>{c.label}</dt><dd><span className={css.state}>{{ pass: 'Passed', fail: 'Failed', warn: 'Not checked' }[c.state]}.</span> {c.detail}</dd></div>)}
      </dl>
      {(receipt || transfer) && (
        <dl className={css.rows}>
          <div><dt>Transaction</dt><dd data-mono>{receipt?.fields.transaction ?? inspection?.id}</dd></div>
          <div><dt>Payer</dt><dd data-mono>{receipt?.fields.payer ?? transfer?.from}</dd></div>
          <div><dt>Paid to</dt><dd data-mono>{receipt?.fields.payTo ?? transfer?.to}</dd></div>
          <div><dt>Amount</dt><dd>{receipt?.fields.amount ?? transfer?.lamports} {receipt?.fields.network === 'solana-mainnet-bridge' ? (receipt.fields.asset === 'USDC' ? 'millionths of a USDC, on Mainnet' : 'lamports, on Mainnet') : 'lamports of Edgenet test SOL'}</dd></div>
          {receipt && <div><dt>Resource</dt><dd>{receipt.fields.resource}</dd></div>}
          {receipt && <div><dt>Settled</dt><dd>{receipt.fields.settledAt}</dd></div>}
        </dl>
      )}
    </>
  );
}
