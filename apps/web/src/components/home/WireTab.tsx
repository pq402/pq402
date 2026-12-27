'use client';
import { useEffect, useState } from 'react';
import { budget, MESSAGE_BYTES, SCALE } from '@/lib/budget';
import type { Feed } from '@/lib/feed';
import { useLive } from '../tools/use-live';
import css from './ProductCard.module.css';

const n = (value: number) => value.toLocaleString('en-US');
const { perSigner, signatures } = budget('mldsa', 'v2');

function ago(iso: string, now: number) {
  const s = Math.max(0, Math.floor((now - Date.parse(iso)) / 1000));
  return s < 60 ? `${s} s ago` : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86_400 ? `${Math.floor(s / 3600)} h ago` : `${Math.floor(s / 86_400)} d ago`;
}

/** The latest Edgenet settlement in the public feed. Without one, the bar shows the standard payment and says so. */
export function WireTab({ active }: { active: boolean }) {
  const { data, failed } = useLive<Feed>('/api/v1/feed', active, 10_000);
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (!active) return;
    const tick = () => setNow(Date.now());
    tick();
    const timer = setInterval(tick, 1_000);
    return () => clearInterval(timer);
  }, [active]);

  const latest = data?.items.find((item) => item.mode === 'solana-edgenet-pq' && item.bytes! > signatures && item.bytes! <= SCALE);
  const total = latest?.bytes ?? signatures + MESSAGE_BYTES;
  const message = total - signatures, left = SCALE - total;
  const parts = [{ kind: 'message', bytes: message }, { kind: 'signer', bytes: perSigner }, { kind: 'signer', bytes: perSigner }, { kind: 'free', bytes: left }];
  return (
    <>
      <div className={css.bar}><span>TxV2 · 0x82 · SIMD-0759</span><span>{latest ? 'Latest settlement' : 'Standard payment'}</span></div>
      <div className={css.fill}>
        <p className={css.amount}>{n(total)} <small>/ {n(SCALE)} B</small></p>
        <p className={css.quiet}>Two ML-DSA-44 signers · 0 Ed25519</p>
        <svg className={css.wire} viewBox={`0 0 ${SCALE} 100`} preserveAspectRatio="none" role="img" aria-label={`${n(message)} bytes of message, two ML-DSA-44 signatures of ${n(perSigner)} bytes, ${n(left)} bytes free`}>
          {parts.map(({ kind, bytes }, i) => <rect key={i} data-kind={kind} x={parts.slice(0, i).reduce((sum, p) => sum + p.bytes, 0)} width={bytes} height="100" />)}
        </svg>
        <dl className={css.rows}>
          <div><dt data-kind="message">Message</dt><dd>{n(message)} B</dd></div>
          <div><dt data-kind="signer">Payer, ML-DSA-44</dt><dd>{n(perSigner)} B</dd></div>
          <div><dt data-kind="signer">Facilitator, ML-DSA-44</dt><dd>{n(perSigner)} B</dd></div>
          <div><dt data-kind="free">Free</dt><dd>{n(left)} B</dd></div>
        </dl>
        <div className={css.settled}>
          {latest ? <p className={css.hash}><span>{now ? `Settled ${ago(latest.settledAt, now)}` : 'Settled'}</span><code>{latest.id}</code></p>
            : <p className={css.quiet}>{failed || data ? 'The live feed can’t be read right now. These are the sizes of a standard payment.' : 'Reading the live feed.'}</p>}
        </div>
        <div className={css.end}><a href={latest?.link ?? '/inspector'} className={css.button}>Inspect bytes →</a><a href="/status#feed">See the live feed</a></div>
      </div>
    </>
  );
}
