'use client';
import { useId, useState } from 'react';
import type { HomeCopy } from '../types';
import css from '../ProductShowcaseBand.module.css';
import { Bar, Head } from './Head';

/** Up to six decimals and a billion USDC, like /pay. */
const parse = (raw: string) => (/^\d{1,10}(\.\d{0,6})?$/.test(raw.trim()) && +raw > 0 && +raw <= 1e9 ? raw.trim().replace(/\.$/, '') : null);
const show = (price: string) => { const [whole, cents = ''] = price.split('.'); return `${BigInt(whole!).toLocaleString('en-US')}.${cents.padEnd(2, '0')}`; };

const buyers = ['Human', 'AI agent'] as const;

/** The visitor's own item and price, as a buyer will see them. The button takes both to the form on /pay. */
export function Checkout({ copy, note }: { copy: HomeCopy['showcase']['tabs']['checkout']; note: string }) {
  const id = useId();
  const [buyer, setBuyer] = useState(0);
  const [item, setItem] = useState('Pro plan');
  const [raw, setRaw] = useState('29');
  const price = parse(raw);
  const name = item.trim() || 'Your item';
  const total = price ? `${show(price)} USDC` : 'Enter a price';
  const events = buyer
    ? [['Requests the checkout', 'GET'], ['Reads the price', '402 Payment Required', total], ['Signs the payment authorization', 'ML-DSA-65'], ['Gets the answer with its receipt', '200 OK']]
    : [['Opens the link', 'No account'], ['Reviews the order', name, total], ['Approves the transfer in a wallet', 'Ed25519'], ['Gets a signed receipt', 'ML-DSA-65']];

  return (
    <>
      <Head copy={copy} href={`/pay#title=${encodeURIComponent(item.trim())}&price=${price ?? ''}`} />
      <div className={css.panes}>
        <section>
          <Bar title="New checkout">Not created yet</Bar>
          <label className={css.field} htmlFor={`${id}item`}>Item<input id={`${id}item`} value={item} maxLength={80} autoComplete="off" onChange={(e) => setItem(e.target.value)} /></label>
          <label className={css.field} htmlFor={`${id}price`}>Price<span><input id={`${id}price`} value={raw} inputMode="decimal" maxLength={16} autoComplete="off" aria-invalid={!price || undefined} onChange={(e) => setRaw(e.target.value)} />USDC</span></label>
          <dl className={css.facts}>
            <div><dt>Network</dt><dd>Solana Mainnet</dd></div>
            <div><dt>Paid to</dt><dd>Your wallet</dd></div>
            <div><dt>Receipt signature</dt><dd>ML-DSA-65</dd></div>
          </dl>
          <p className={css.note}>{note}</p>
        </section>
        <section>
          <Bar title="What the buyer sees">Preview</Bar>
          <div className={css.order}>
            <span>{name}</span>
            <strong>{total}</strong>
            <span className={css.pay} data-off={!price || undefined}>{price ? `Pay ${total}` : total}</span>
          </div>
          <div className={css.bar}>
            <h4>Order of events</h4>
            <div role="group" aria-label="Who is paying" className={css.switch}>
              {buyers.map((option, i) => <button key={option} type="button" aria-pressed={buyer === i} onClick={() => setBuyer(i)}>{option}</button>)}
            </div>
          </div>
          <ol className={css.events}>
            {events.map(([title, fact, more]) => <li key={title} data-on={more ? '' : undefined}><span>{title}</span><code>{fact}</code>{more && <b>{more}</b>}</li>)}
          </ol>
        </section>
      </div>
    </>
  );
}
