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
        <label><input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} /><span className={own.toggle}><i aria-hidden /> Require a review before signing</span></label>
      </div>
      <Code label={on ? 'Bridge Mode payment, with a review' : 'Bridge Mode payment'}>{on ? withReview : withoutReview}</Code>
      <p className={css.note} role="status">
        {on
          ? 'Optional integration with @qavvi/capsules, a separate project. Requires Node.js 22.13 or later. Qavvi reviews the payment’s terms through a stand-in transfer. The review is tied to the digest of the transaction your wallet signs, and PQ402 refuses any other bytes. If the review fails, nothing is signed. The ML-DSA-65 authorization and the receipt record the review’s digest.'
          : 'Optional integration with @qavvi/capsules, a separate project. Turn it on to review a payment’s terms before your wallet signs.'}
      </p>
    </div>
  );
}
