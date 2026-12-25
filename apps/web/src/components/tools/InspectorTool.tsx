'use client';
import { useEffect, useId, useState } from 'react';
import type { Inspection } from '@/lib/inspect';
import css from '../page.module.css';
import bar from './InspectorTool.module.css';

const n = (value: number) => value.toLocaleString('en-US');
const states = { valid: 'Valid', invalid: 'Not valid', unsigned: 'Not signed yet', unchecked: 'Not checked here' };

export function InspectorTool() {
  const id = useId();
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState<'' | 'decode' | 'sample'>('');
  const [error, setError] = useState('');
  const [result, setResult] = useState<Inspection | null>(null);

  // The live feed links here with a transaction ID.
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('tx') ?? '';
    if (!/^[0-9a-f]{64}$/i.test(id)) return;
    setInput(id);
    void run('decode', id);
  }, []);

  async function run(kind: 'decode' | 'sample', value: string) {
    setBusy(kind); setError(''); setResult(null);
    try {
      const lib = await import('@/lib/inspect');
      let wire: Uint8Array;
      if (kind === 'sample') {
        const status = (await (await fetch('/api/v1/status')).json()) as { facilitator: { address: string } };
        const latest = await lib.findLatestPayment(status.facilitator.address);
        if (!latest) throw new Error('There is no recent PQ402 transaction on Edgenet. Run the demo on the home page, then try again.');
        wire = latest;
        const { bytesToBase64 } = await import('@pq402xyz/sdk');
        setInput(bytesToBase64(latest));
      } else if (lib.isTransactionId(value)) {
        const found = await lib.fetchTransaction(value);
        if (!found) throw new Error('Edgenet has no confirmed transaction with this ID.');
        wire = found.wire;
      } else wire = lib.decodeWire(value);
      setResult(lib.inspectTransaction(wire));
    } catch (e) { setError(e instanceof RangeError ? 'The transaction is cut short.' : e instanceof Error ? e.message : 'Could not decode that.'); }
    finally { setBusy(''); }
  }

  return (
    <div className={css.row}>
      <form className={css.side} style={{ justifyItems: 'stretch' }} onSubmit={(e) => { e.preventDefault(); void run('decode', input); }}>
        <div className={css.field}>
          <label htmlFor={id}>Transaction as base64 or hex, or its ID</label>
          <textarea id={id} className={css.input} value={input} onChange={(e) => { setInput(e.target.value); setResult(null); setError(''); }} spellCheck={false} autoCapitalize="off" autoCorrect="off" placeholder="ggIAAQwAAAB…" data-lenis-prevent />
        </div>
        <div className={css.actions}>
          <button className={css.button} disabled={Boolean(busy)}>{busy === 'decode' ? 'Decoding' : 'Decode'}</button>
          <button type="button" className={css.button} data-quiet disabled={Boolean(busy)} onClick={() => void run('sample', '')}>{busy === 'sample' ? 'Fetching' : 'Load a live transaction'}</button>
        </div>
        <p className={css.note}>Loads the latest PQ402 transaction from Edgenet. Decoding and signature checks run in this browser.</p>
      </form>
      <div className={css.main} aria-live="polite">
        {error && <p className={css.error} role="alert">{error}</p>}
        {!result && !error && (
          <>
            <h2 className="title">Where a PQ402 transaction’s bytes go</h2>
            <Bar message={164} signatures={[3734, 3734]} limit={8192} />
            <dl className={css.rows}>
              <div><dt>Message</dt><dd>164 bytes: who pays whom, how much, and until when</dd></div>
              <div><dt>Two ML-DSA-44 signers</dt><dd>7,468 bytes: 3,734 each, public key included</dd></div>
              <div><dt>Total</dt><dd>7,632 of the 8,192 bytes Edgenet allows</dd></div>
            </dl>
            <p className={css.note}>This is the layout when the facilitator is also the recipient, as in the live demo. A separate recipient adds one 32-byte address, for 7,664.</p>
          </>
        )}
        {result && (
          <>
            <h2 className="title">{n(result.total)} bytes, {result.ed25519Signers === 0 ? 'no' : result.ed25519Signers} Ed25519 signer{result.ed25519Signers === 1 ? '' : 's'}</h2>
            <Bar message={result.messageBytes} signatures={result.signatures.map((s) => s.bytes)} limit={result.limit} />
            <dl className={css.rows}>
              <div><dt>BLAKE3 ID</dt><dd data-mono>{result.id}</dd></div>
              <div><dt>Size</dt><dd>{n(result.messageBytes)} message + {n(result.signatureBytes)} signatures = {n(result.total)} of {n(result.limit)} bytes</dd></div>
              {result.transfer && <div><dt>Transfer</dt><dd>{n(Number(result.transfer.lamports))} lamports<br /><code>{result.transfer.from}</code><br />to <code>{result.transfer.to}</code></dd></div>}
              {result.signatures.map((s, i) => <div key={i} data-state={s.state === 'valid' ? 'pass' : 'warn'}><dt>{i === 0 ? 'Fee payer' : `Signer ${i}`}</dt><dd><span className={css.state}>{states[s.state]}.</span> {s.scheme}, {n(s.bytes)} bytes<br /><code>{s.address}</code></dd></div>)}
            </dl>
            <div className={css.tableWrap} tabIndex={0} role="region" aria-label="Byte breakdown">
              <table className={`${css.table} ${bar.table}`}>
                <thead><tr><th scope="col" data-num>Offset</th><th scope="col" data-num>Bytes</th><th scope="col">Field</th><th scope="col">Value</th></tr></thead>
                <tbody>{result.segments.map((s) => <tr key={s.offset + s.label}><td data-num>{n(s.offset)}</td><td data-num>{n(s.length)}</td><td>{s.label}</td><td><code>{s.value}</code></td></tr>)}</tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** One strip, to scale: message, each signature, then what is left under the cap. */
function Bar({ message, signatures, limit }: { message: number; signatures: number[]; limit: number }) {
  const left = limit - message - signatures.reduce((a, b) => a + b, 0);
  return (
    <div className={bar.bar} role="img" aria-label={`Message ${n(message)} bytes, ${signatures.length} signatures of ${signatures.map(n).join(' and ')} bytes, ${n(left)} bytes unused`}>
      <i data-kind="message" style={{ flexGrow: message }} />
      {signatures.map((s, i) => <i key={i} data-kind="signature" style={{ flexGrow: s }}><span>{n(s)}</span></i>)}
      <i data-kind="free" style={{ flexGrow: left }}><span>{n(left)}</span></i>
    </div>
  );
}
