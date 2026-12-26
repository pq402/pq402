'use client';
import { useEffect, useState } from 'react';
import type { CheckoutReceipt } from '@pq402xyz/sdk';
import { formatDate } from '@/lib/pay-money';
import type { CheckoutProof } from '@/lib/pay-receipt-check';
import { loadChecker, localReceiptKey } from '@/lib/pay-receipt-client';
import { saveFile } from '@/lib/pay-export';
import { Copy } from '../Code';
import css from '../page.module.css';
import own from './Receipt.module.css';

const VERDICT: Record<CheckoutProof['status'], { title: string; body: string }> = {
  genuine: { title: 'PQ402 signed this receipt', body: 'Every check passed.' },
  local: { title: 'Signed by this local server', body: 'The contents check out, but the key isn’t the one PQ402 publishes. This is a receipt from a development server.' },
  foreign: { title: 'Not signed by PQ402', body: 'Someone signed these contents with a key that PQ402 doesn’t publish. Don’t treat this as a receipt from PQ402.' },
  invalid: { title: 'This receipt is not valid', body: 'It didn’t pass every check, so don’t rely on anything it says.' },
};
const STATE = { pass: 'Passed', fail: 'Failed', note: 'Local key' } as const;

type Result = { proof: CheckoutProof; at: string } | { error: string } | null;

/** Checks exactly the object that the page shows, in this browser. Until that is done, it says so. */
export function ReceiptProof({ data }: { data: CheckoutReceipt }) {
  const [result, setResult] = useState<Result>(null);
  useEffect(() => {
    let gone = false;
    Promise.all([loadChecker(), localReceiptKey()]).then(
      ([checker, localKey]) => { if (!gone) setResult({ proof: checker.checkCheckoutReceipt(data, { localKey }), at: new Date().toISOString() }); },
      (error: unknown) => { if (!gone) setResult({ error: error instanceof Error ? error.message : 'The check couldn’t run.' }); },
    );
    return () => { gone = true; };
  }, [data]);
  const proof = result && 'proof' in result ? result.proof : null;
  const verdict = proof && VERDICT[proof.status];

  return (
    <aside className={own.proof} aria-label="Proof">
      <div className={own.actions}>
        <button type="button" className={css.button} onClick={() => window.print()}>Print or save as PDF</button>
        <button type="button" className={css.button} data-quiet onClick={() => saveFile(`pq402-receipt-${data.id.slice(0, 16)}.json`, `${JSON.stringify(data, null, 2)}\n`)}>Download JSON receipt</button>
      </div>
      <div role="status" className={own.verdict} data-status={proof?.status}>
        <h2 className="subtitle">{verdict ? verdict.title : result ? 'Not checked' : 'Checking the receipt'}</h2>
        <p>{verdict ? verdict.body : result && 'error' in result ? result.error : 'Your browser is checking the signature by itself.'}</p>
      </div>
      <noscript><p className={css.note}>The check runs in your browser and needs JavaScript, so nothing has been checked here. You can verify the JSON receipt with @pq402xyz/sdk instead.</p></noscript>
      {proof && (
        <dl className={own.checks}>
          {proof.checks.map((check) => (
            <div key={check.id} data-state={check.state}><dt>{check.label}</dt><dd><span className={css.state}>{STATE[check.state]}.</span> {check.detail}</dd></div>
          ))}
        </dl>
      )}
      <dl className={own.keys}>
        <div><dt>Receipt ID, the proof’s BLAKE3 hash</dt><dd><code>{data.id}</code></dd></div>
        <div><dt>Order digest, SHA-256</dt><dd><code>{data.receipt.fields.order ?? 'None'}</code></dd></div>
        {proof && <div><dt>Fingerprint of the signing key, BLAKE3</dt><dd><code>{proof.fingerprint ?? 'The key can’t be read'}</code></dd></div>}
      </dl>
      {proof && result && 'at' in result && <p className={css.note}>Checked in this browser on {formatDate(result.at)}. It doesn’t look at the chain, or show that anything was delivered.</p>}
      <div className={own.actions} data-screen>
        <Copy text={data.id} label="Copy receipt ID" />
        <a className={own.link} href="/verify">Verify a JSON receipt yourself</a>
      </div>
    </aside>
  );
}
