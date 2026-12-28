import { Console } from './console/Console';
import css from './site.module.css';

export function ProductBand() {
  return (
    <section id="product" aria-labelledby="product-title" className={`${css.band} ${css.paper}`}>
      <div className={css.container}>
        <Console>
          <h2 id="product-title" className={`${css.h2} ${css.large}`}><span>Give an <b className={css.pixel}>agent</b> a task</span> <span>and watch it pay</span></h2>
          <p className={css.sub}>Pay from your wallet or with test SOL. Every receipt is post-quantum.</p>
        </Console>
      </div>
    </section>
  );
}
