'use client';
import page from '@/components/page.module.css';
import css from '@/components/pay/Checkout.module.css';

/** The store or the server didn't answer. A checkout never looks missing or paid because of that. */
export default function CheckoutProblem() {
  return (
    <div className={`${page.section} ${css.problem}`} role="alert">
      <h1 className="title">This checkout didn’t load</h1>
      <p>This page charged nothing. If you have already paid, don’t pay again: open your receipt or ask the seller.</p>
      <div className={page.actions}><button type="button" className={page.button} onClick={() => window.location.reload()}>Reload checkout</button></div>
    </div>
  );
}
