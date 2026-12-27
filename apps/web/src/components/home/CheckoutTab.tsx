'use client';
import { useEffect, useState } from 'react';
import { useReducedMotion } from '@/lib/media';
import { Code } from '../Code';
import { Check, Lock, Unlock } from './icons';
import { Switch, Views } from './Switch';
import css from './ProductCard.module.css';

const EMBED = `<script src="https://pq402.com/embed.js"></script>`;
const BUTTON = `<button data-pq402-link="pl_YOUR_LINK_ID">Buy</button>`;

/** Paying goes through these in turn. The last one stays. */
type Step = 'ready' | 'settling' | 'settled' | 'done';
const NEXT = { settling: ['settled', 1100], settled: ['done', 600] } as const;
const LABEL: Record<Step, string> = { ready: 'Simulate payment', settling: 'Settling', settled: 'Settled', done: 'Start again' };

/** An example, and labelled as one. Paying in it changes the picture and nothing else. */
export function CheckoutTab() {
  const [view, setView] = useState(0);
  const [step, setStep] = useState<Step>('ready');
  const reduced = useReducedMotion();
  useEffect(() => {
    if (step !== 'settling' && step !== 'settled') return;
    const [next, after] = NEXT[step];
    const timer = setTimeout(() => setStep(next), after);
    return () => clearTimeout(timer);
  }, [step]);
  const paid = step === 'done', busy = step === 'settling' || step === 'settled';
  const press = () => { if (!busy) setStep(paid ? 'ready' : reduced ? 'done' : 'settling'); };
  return (
    <>
      <div className={css.bar}><span>Example checkout</span><Switch label="Show the checkout or its code" options={['Preview', 'Embed']} value={view} onChange={setView} /></div>
      <Views value={view}>
        <div className={css.fill} data-step={step}>
          <p className={css.product}>Research library</p>
          <p className={css.amount}>0.5 <small>SOL</small></p>
          <dl className={`${css.rows} ${css.progress}`}>
            <div><dt>Seller <i>90%</i></dt><dd>0.45 SOL</dd></div>
            <div><dt>Affiliate <i>10%</i></dt><dd>0.05 SOL</dd></div>
            <div><dt>Protocol fee</dt><dd>None in beta</dd></div>
          </dl>
          <p className={css.quiet}>One transaction, straight to both wallets. PQ402 never holds the money.</p>
          <ul className={css.badges} role="status">
            <li data-on={paid || undefined}>{paid ? <Unlock /> : <Lock />}<span>Instant Access Vault</span><b>{paid ? 'Unlocked' : 'Opens when paid'}</b></li>
            <li data-on={paid || undefined}><Check /><span>ML-DSA-65 receipt</span><b>{paid ? 'Signed' : 'Signed when paid'}</b></li>
          </ul>
          <div className={css.end}>
            <button type="button" className={`${css.button} ${css.pay}`} aria-disabled={busy} onClick={press}>
              {/* The longest label holds the width. */}
              <i aria-hidden>{LABEL.ready}</i><span key={step}>{step === 'settled' && <Check />}{LABEL[step]}</span>
            </button>
            <a href="/pay">Build your own</a>
          </div>
        </div>
        <div className={css.fill}>
          <p className={css.product}>One script, one button</p>
          <div className={css.codes}><Code label="Script" wrap>{EMBED}</Code><Code label="Button" wrap>{BUTTON}</Code></div>
          <p className={css.quiet}>The button opens your checkout in a dialog. Create a link first, then use its ID.</p>
          <dl className={`${css.rows} desktop-only`}>
            <div><dt>In React</dt><dd>Pq402CheckoutButton</dd></div>
            <div><dt>When it is paid</dt><dd>pq402:success</dd></div>
          </dl>
          <div className={css.end}><a href="/pay">Create a payment link</a></div>
        </div>
      </Views>
    </>
  );
}
