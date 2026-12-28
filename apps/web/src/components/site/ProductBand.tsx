import { Console } from './console/Console';
import css from './site.module.css';

export function ProductBand() {
  return (
    <section id="product" aria-labelledby="product-title" className={`${css.band} ${css.paper}`}>
      <div className={css.container}>
        <Console>
          <h2 id="product-title" className={`${css.h2} ${css.large}`}><span>Open it and the</span><span>proof is already there</span></h2>
          <p className={css.sub}>One console for every payment. Wire bytes, dual signatures, and a live settle button.</p>
        </Console>
      </div>
    </section>
  );
}
