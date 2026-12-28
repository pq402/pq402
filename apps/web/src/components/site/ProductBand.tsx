import { Console } from './console/Console';
import css from './site.module.css';

export function ProductBand() {
  return (
    <section id="product" aria-labelledby="product-title" className={`${css.band} ${css.paper}`}>
      <div className={css.container}>
        <Console>
          <h2 id="product-title" className={`${css.h2} ${css.large}`}><span>Watch an agent payment</span><span>settle on Solana</span></h2>
          <p className={css.sub}>Run one from your browser with test SOL, then read its bytes, both signatures and the receipt.</p>
        </Console>
      </div>
    </section>
  );
}
