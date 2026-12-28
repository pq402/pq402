'use client';
import { useId, useState } from 'react';
import { Check, Lock } from './icons';
import { Switch, Views } from './Switch';
import css from './Showcase.module.css';

/** Up to six decimals and a billion USDC, like /pay. */
const parse = (raw: string) => (/^\d{1,10}(\.\d{0,6})?$/.test(raw.trim()) && +raw > 0 && +raw <= 1e9 ? raw.trim().replace(/\.$/, '') : null);
const show = (price: string) => { const [whole, cents = ''] = price.split('.'); return `${BigInt(whole!).toLocaleString('en-US')}.${cents.padEnd(2, '0')}`; };

/** The visitor's own item and price, carried to the form on /pay. */
export function PayPreview() {
  const id = useId();
  const [view, setView] = useState(0);
  const [item, setItem] = useState('Pro plan');
  const [raw, setRaw] = useState('29');
  const price = parse(raw);
  const total = price ? `${show(price)} USDC` : 'Enter a price';
  const href = `/pay#title=${encodeURIComponent(item.trim())}&price=${price ?? ''}`;
  return (
    <div className={`${css.window} ${css.pay}`}>
      <div className={`${css.order} ${css.live}`}>
        <label className={css.field} htmlFor={`${id}item`}>You sell<input id={`${id}item`} value={item} maxLength={80} autoComplete="off" onChange={(e) => setItem(e.target.value)} /></label>
        <label className={css.field} htmlFor={`${id}price`}>You receive<span className={css.priced}><input id={`${id}price`} value={raw} inputMode="decimal" maxLength={16} autoComplete="off" aria-invalid={!price || undefined} onChange={(e) => setRaw(e.target.value)} /><small>USDC</small></span></label>
        <a href={href} className={css.create}>Create checkout link</a>
        <span className={css.badge}><Lock />Paid straight to your wallet</span>
      </div>
      <div className={css.checkout}>
        <Switch label="Who is paying" options={['Human', 'AI agent']} value={view} onChange={setView} />
        <Views value={view}>
          <>
            <dl className={css.rows}>
              <div><dt>Item</dt><dd className={css.clip}>{item.trim() || 'What you sell'}</dd></div>
              <div><dt>Network</dt><dd>Mainnet</dd></div>
              <div><dt>Total</dt><dd>{total}</dd></div>
            </dl>
            <span className={css.fakeButton}>{price ? `Pay ${total}` : total}</span>
          </>
          <ol className={css.exchange}>
            <li><i aria-hidden>→</i><span>Request {item.trim() || 'the item'}</span></li>
            <li data-accent><i aria-hidden>←</i><span>402 Payment Required<small>{total}</small></span></li>
            <li><i aria-hidden>→</i><span>Payment authorization<small>ML-DSA-65</small></span></li>
            <li><i aria-hidden>←</i><span>200 OK, with a receipt</span></li>
          </ol>
        </Views>
        <span className={css.receipt}><Check /><span>ML-DSA-65 receipt</span><b>Included</b></span>
      </div>
    </div>
  );
}
