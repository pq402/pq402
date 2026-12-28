import { notFound } from 'next/navigation';
import { fire } from '@/components/dot-matrix/art/coin';
import { PageIntro, Prose, Row, Sections } from '@/components/Page';
import css from '@/components/page.module.css';
import { BuybackTool } from '@/components/tools/BuybackTool';
import { tokenConfig, tokenShown, walletConfig } from '@/config/token';
import { pageMetadata } from '@/lib/metadata';
import own from './record.module.css';

export const metadata = pageMetadata('buybacks');

export default function Page() {
  if (!tokenShown()) notFound();
  const reserve = tokenConfig().address ? walletConfig().reserve : null;
  return (
    <>
      <PageIntro page="buybacks" eyebrow="$PQPAY" stage={fire('K')}>What the public reserve wallet has received, bought back and burned, read from finalized Solana Mainnet transactions.</PageIntro>
      <Sections>
        <BuybackTool reserve={reserve} />
        <Row title="How to verify" intro="You don’t have to trust this page.">
          <Prose><p>Buybacks and burns are carried out manually by the PQ402 team. There is no schedule, no automatic program and no guaranteed amount.</p></Prose>
          <dl className={`${css.rows} ${own.rows}`}>
            <div><dt>Check the wallet</dt><dd>Open the reserve address in Solana Explorer and compare its history with this page.</dd></div>
            <div><dt>Check a purchase</dt><dd>SOL leaves the reserve and $PQPAY arrives in the same transaction.</dd></div>
            <div><dt>Check a burn</dt><dd>The transaction has a burn instruction for $PQPAY, and the token’s total supply falls. Sending tokens to a dead address is not counted as a burn here.</dd></div>
            <div><dt>Check the token</dt><dd>Its address must match the one on the <a className={own.link} href="/token">official token page</a>.</dd></div>
          </dl>
        </Row>
        <Row title="What gets counted">
          <dl className={`${css.rows} ${own.rows}`}>
            <div><dt>SOL received</dt><dd>Anyone can send SOL to a public wallet, so “SOL received” is not proof that it came from creator fees. SOL from selling $PQPAY isn’t included.</dd></div>
            <div><dt>Purchases</dt><dd>A purchase counts only if the reserve paid at least 0.01 SOL in the same transaction.</dd></div>
            <div><dt>Everything else</dt><dd>Other SOL and $PQPAY leaving the reserve is listed too.</dd></div>
          </dl>
          <Prose><p>Buybacks are discretionary and may not affect the token’s price. See the <a href="/network#fees">creator fee allocation</a>.</p></Prose>
        </Row>
      </Sections>
    </>
  );
}
