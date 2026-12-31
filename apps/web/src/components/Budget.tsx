'use client';
import { useId, useRef, useState, type CSSProperties } from 'react';
import { budget as copy } from '@/content/home';
import { budget, envelopes, MESSAGE_BYTES, SCALE, schemes, type Envelope, type Signers } from '@/lib/budget';
import { useProgress } from '@/lib/scroll';
import { Heading, Unbroken } from './ui';
import css from './Budget.module.css';

const n = (value: number) => value.toLocaleString('en-US');
const pct = (bytes: number) => `${(bytes / SCALE) * 100}%`;

export function Budget() {
  return (
    <section aria-label={copy.eyebrow} id="budget" className={`section ${css.section}`}>
      <div className="grid">
        <div className={css.head}><Heading {...copy} /></div>
        <p className={css.lead}><Unbroken>{copy.body}</Unbroken> <a href={copy.more.href}>{copy.more.label}</a></p>
      </div>
      <div className={css.wide}><BudgetBar /></div>
    </section>
  );
}

/** Pick one signer or two, and a size limit. Everything is drawn to one scale: full width is 8,192 bytes. */
export function BudgetBar() {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const [signers, setSigners] = useState<Signers>(2);
  const [envelope, setEnvelope] = useState<Envelope>('v2');
  // The bar is drawn from the start. It is only emptied, to fill as it arrives, while still off screen.
  const [seen, setSeen] = useState(true);
  const played = useRef(false);
  useProgress(root, (p) => {
    if (p > 0) played.current = true;
    if (p > 0) setSeen(true);
    else if (!played.current && root.current && root.current.getBoundingClientRect().top > window.innerHeight) setSeen(false);
  }, 0.85, 0.4);

  const b = budget('mldsa', envelope, signers);
  const { label: name, parts } = schemes.mldsa;
  const segments = [
    { key: 'message', from: 0, bytes: MESSAGE_BYTES },
    { key: 'sender', from: MESSAGE_BYTES, bytes: b.perSigner },
    { key: 'payer', from: MESSAGE_BYTES + b.perSigner, bytes: signers === 2 ? b.perSigner : 0 },
  ];
  const verdict = b.fits ? `Fits, with ${n(b.left)} bytes to spare` : `${n(-b.left)} bytes too big`;

  return (
    <div ref={root} className={css.tool} data-seen={seen || undefined} data-fits={b.fits || undefined}>
      <div className={css.top}>
        <p className={css.readout} aria-live="polite">
          <strong>{n(b.total)}</strong>
          <span><b>bytes with {signers === 2 ? 'two' : 'one'} <Unbroken>{`${name} ${signers === 2 ? 'signers' : 'signer'}`}</Unbroken></b><em>{verdict}</em></span>
        </p>
        <fieldset className={css.schemes}>
          <legend className="sr-only">ML-DSA-44 signers</legend>
          {([1, 2] as const).map((count) => (
            <label key={count}><input type="radio" name={`${id}s`} checked={signers === count} onChange={() => setSigners(count)} /><span>{count === 1 ? '1 signer' : '2 signers'}</span></label>
          ))}
        </fieldset>
      </div>

      <div className={css.track} role="img" aria-label={`To scale: a ${n(MESSAGE_BYTES)}-byte message and ${signers === 2 ? 'two' : 'one'} ${name} ${signers === 2 ? 'signers' : 'signer'} of ${n(b.perSigner)} bytes${signers === 2 ? ' each' : ''}, ${n(b.total)} in total, against a limit of ${n(b.limit)} bytes. ${verdict}.`}>
        <i className={css.envelope} style={{ width: pct(b.limit) }} />
        {segments.map((s) => (
          <i key={s.key} className={css.segment} data-kind={s.key} style={{ left: pct(s.from), width: pct(s.bytes) }}>
            {/* No label where the limit would cut through it. */}
            {s.bytes > 1000 && <span data-cut={b.limit - s.from < 1400 || undefined}><b>{s.key === 'sender' ? 'Buyer' : 'Facilitator'}</b>{n(s.bytes)}</span>}
          </i>
        ))}
        {[envelopes.legacy, envelopes.v1].map((e) => <i key={e.label} className={css.tick} data-inside={e.bytes < b.total || undefined} style={{ left: pct(e.bytes) }} />)}
        <i className={css.over} style={{ left: pct(b.limit), width: pct(Math.max(0, b.total - b.limit)) }} />
        <i className={css.limit} style={{ left: pct(b.limit) }} />
      </div>

      <fieldset className={css.envelopes}>
        <legend className="sr-only">Transaction size limit</legend>
        {(Object.keys(envelopes) as Envelope[]).map((key) => (
          <label key={key} style={{ '--at': pct(envelopes[key].bytes) } as CSSProperties} data-key={key}>
            <input type="radio" name={`${id}e`} checked={envelope === key} onChange={() => setEnvelope(key)} />
            <span><b>{n(envelopes[key].bytes)}</b><em>{envelopes[key].label}<i> limit</i></em></span>
          </label>
        ))}
      </fieldset>

      <dl className={css.legend}>
        <div data-kind="message"><dt>Message</dt><dd>{n(MESSAGE_BYTES)}<small>who pays whom, how much, until when</small></dd></div>
        <div data-kind="sender"><dt>Buyer</dt><dd>{n(b.perSigner)}<small>{parts}</small></dd></div>
        <div data-kind="payer"><dt>Facilitator</dt><dd>{signers === 2 ? n(b.perSigner) : 0}<small>{signers === 2 ? parts : 'the buyer pays its own fee'}</small></dd></div>
        <div data-kind="total"><dt>Total</dt><dd>{n(b.total)}<small>of {n(b.limit)} bytes allowed</small></dd></div>
      </dl>
      <p className={css.point}>{signers === 2
        ? 'Two post-quantum signers can’t fit under v1’s 4,096 bytes. That is why PQ402 needs the larger limit of 8,192, which the test network already has.'
        : 'One signer would fit in 4,096 bytes. Add a facilitator that also signs with ML-DSA-44, and it no longer does.'}</p>
      <p className={css.note}><Unbroken>{copy.note}</Unbroken></p>
    </div>
  );
}
