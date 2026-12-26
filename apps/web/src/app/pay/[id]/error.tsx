'use client';
import page from '@/components/page.module.css';

/** The store or the server didn't answer. A checkout never looks missing or paid because of that. */
export default function CheckoutProblem() {
  return (
    <div className={page.section} role="alert">
      <h1 className="title">This checkout can’t be loaded now</h1>
      <p>PQ402 couldn’t read it. This page charged nothing. If you have already paid, don’t pay again: look at your receipt or ask the seller.</p>
      <div className={page.actions}><button type="button" className={page.button} onClick={() => window.location.reload()}>Try again</button></div>
    </div>
  );
}
