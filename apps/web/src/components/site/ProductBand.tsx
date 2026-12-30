import * as sdk from '@pq402xyz/sdk';
import { checkPayment } from '@/components/proof/check-payment.mjs';
import { facts, FILE, record } from '@/content/proof';
import { ByNetwork } from './ByNetwork';
import { Console } from './console/Console';
import css from './site.module.css';

/** The payment on /proof, which the window shows when the test network has ended. The browser loads and checks the file itself. */
const saved = {
  file: FILE, day: facts.day, settledAt: new Date(record.transaction.blockTime * 1000).toISOString(), amount: facts.amount, transaction: facts.transaction,
  bytes: sdk.base64ToBytes(record.transaction.wire).length, checks: checkPayment(record, sdk).map(({ id, name }) => ({ id, name })),
};

export function ProductBand() {
  return (
    <section id="product" aria-labelledby="product-title" className={`${css.band} ${css.paper}`}>
      <div className={css.container}>
        <Console saved={saved}>
          <h2 id="product-title" className={`${css.h2} ${css.large}`}><span>Give an <b className={css.pixel}>agent</b> a task</span> <span>and watch it pay</span></h2>
          <p className={css.sub}><ByNetwork up="Pay from your wallet or with test SOL. Every receipt is post-quantum." ended="Approve each payment in your own wallet. Every receipt is post-quantum." /></p>
        </Console>
      </div>
    </section>
  );
}
