'use client';
import { useState } from 'react';
import { withoutReview, withReview } from '@/content/qavvi-option';
import { Code } from '../Code';
import css from '../page.module.css';
import own from './QavviReviewOption.module.css';

/** Switches a Bridge Mode code sample between without and with the optional review by @qavvi/capsules. */
export function QavviReviewOption() {
  const [on, setOn] = useState(false);
  return (
    <div className={own.option}>
      <div className={css.choices}>
        <label><input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} /><span className={own.toggle}><i aria-hidden /> Require Qavvi Capsule review</span></label>
      </div>
      <Code label={on ? 'Bridge Mode payment, with a review' : 'Bridge Mode payment'}>{on ? withReview : withoutReview}</Code>
      <p className={css.note} role="status">
        {on
          ? 'Needs @qavvi/capsules and Node.js 22.13 or later. Qavvi reviews the payment’s terms through a stand-in transfer, not the exact transaction your wallet signs. The review’s challenge commits to that transaction’s digest, so it can’t be used for another one, and PQ402 refuses any other bytes. If the review fails, nothing is signed. Your ML-DSA-65 authorization and the receipt then name the review’s digest.'
          : 'Optional integration with @qavvi/capsules, a separate project. PQ402 works the same without it.'}
      </p>
      <p className={css.note}>Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.</p>
    </div>
  );
}
