'use client';
import { useState } from 'react';
import { Check, Lock } from './icons';
import { Switch, Views } from './Switch';
import css from './Showcase.module.css';

export function PayPreview() {
  const [view, setView] = useState(0);
  return (
    <div className={`${css.window} ${css.pay}`}>
      <div className={css.order}>
        <span className={css.quiet}>Example checkout</span>
        <span className={css.product}>Pro Plan</span>
        <span className={css.amount}>$29.00 <small>USDC</small></span>
        <span className={css.badge}><Lock />Non-custodial</span>
        <span className={css.quiet}>Paid straight to the merchant’s wallet</span>
      </div>
      <div className={css.checkout}>
        <Switch label="Who is paying" options={['Human Wallet', 'AI Agent 402']} value={view} onChange={setView} />
        <Views value={view}>
          <>
            <dl className={css.rows}>
              <div><dt>Pay with</dt><dd>Solana wallet</dd></div>
              <div><dt>Network</dt><dd>Mainnet</dd></div>
              <div><dt>Total</dt><dd>29.00 USDC</dd></div>
            </dl>
            <span className={css.fakeButton}>Pay 29.00 USDC</span>
          </>
          <ol className={css.exchange}>
            <li><i aria-hidden>→</i><span>Request the plan</span></li>
            <li data-accent><i aria-hidden>←</i><span>402 Payment Required<small>29.00 USDC</small></span></li>
            <li><i aria-hidden>→</i><span>Payment authorization<small>ML-DSA-65</small></span></li>
            <li><i aria-hidden>←</i><span>200 OK, with a receipt</span></li>
          </ol>
        </Views>
        <span className={css.receipt}><Check /><span>ML-DSA-65 receipt</span><b>Included</b></span>
      </div>
    </div>
  );
}
