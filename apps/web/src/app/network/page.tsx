import type { ReactNode } from 'react';
import { notFound } from 'next/navigation';
import { DotArt } from '@/components/dot-matrix';
import { coin, numeral, ring } from '@/components/dot-matrix/art/coin';
import { PageIntro } from '@/components/Page';
import { TokenAddresses } from '@/components/TokenAddresses';
import { TreasuryTool } from '@/components/tools/TreasuryTool';
import { launchedWithQavvi, tokenConfig, tokenShown, walletConfig } from '@/config/token';
import { EMAIL } from '@/content/site-map';
import { pageMetadata } from '@/lib/metadata';
import { checkRateLimiter, settleRateLimiter, verifyRateLimiter } from '@/lib/rate-limit';
import css from './network.module.css';

export const metadata = pageMetadata('network');

/** Name, amount to hold, and the same amount in millions. */
const tiers = [
  ['Member', '1,000,000', '1M'],
  ['Pro', '5,000,000', '5M'],
  ['Partner', '10,000,000', '10M'],
] as const;
/** Free limits come from the limiters themselves. Each one counts over a minute. */
const benefits = [
  ['Wallet exposure checker', `${checkRateLimiter.limit} requests a minute`, 'Higher limit'],
  ['Hosted facilitator, verify', `${verifyRateLimiter.limit} requests a minute`, 'Higher limit'],
  ['Hosted facilitator, settle', `${settleRateLimiter.limit} requests a minute`, 'Higher limit'],
  ['Developer support', 'Email', 'Priority replies'],
];
const fees = [
  { share: 40, ink: 'P', name: 'Ecosystem and buyback reserve', use: 'Ecosystem work, and buying back and burning $PQPAY.' },
  { share: 40, ink: 'L', name: 'Network, RPC and gas', use: 'Mainnet RPC access, facilitator capacity, and transaction fees once Solana 3.0 supports post-quantum signing on Mainnet.' },
  { share: 20, ink: 'K', name: 'Operations', use: 'Hosting, Redis, security and audits.' },
] as const;

function Section({ id, title, intro, children }: { id: string; title: string; intro: ReactNode; children: ReactNode }) {
  return (
    <section id={id} className={css.section} aria-labelledby={`${id}-title`}>
      <div className={css.head}><h2 id={`${id}-title`} className="headline">{title}</h2><div className={css.lead}>{intro}</div></div>
      {children}
    </section>
  );
}

export default function Page() {
  if (!tokenShown()) notFound();
  const { treasury, reserve } = walletConfig();
  const { address } = tokenConfig();
  return (
    <>
      <PageIntro page="network" eyebrow="$PQPAY" stage={coin('K')}>What the token is planned to do, and where creator fees are meant to go. For the contract address, use the <a className={css.link} href="/token">official token page</a>.</PageIntro>
      <TokenAddresses contract className={css.published} />

      <Section id="tiers" title="Planned holder tiers" intro={<p>Three tiers, set by how much $PQPAY you hold in your own wallet. None of them is active, so holding $PQPAY currently unlocks nothing.</p>}>
        <div className={css.board}>
          <fieldset className={css.picker}>
            <legend className="sr-only">Choose a tier</legend>
            {tiers.map(([name, , short], i) => <label key={name}><input type="radio" name="tier" value={name} defaultChecked={i === 0} /><b>{name}</b><span>{short}</span></label>)}
          </fieldset>
          <ul className={css.tiers}>
            {tiers.map(([name, amount, short]) => (
              <li key={name}>
                <h3 className="sr-only">{name}</h3>
                <DotArt rows={numeral(short, 'L', 'P')} pitch={10} className={css.number} />
                <p>Hold {amount} $PQPAY in your own wallet</p>
              </li>
            ))}
          </ul>
          <table className={css.table}>
            <caption><span className={css.badge}>Planned, not active yet</span></caption>
            <thead><tr><th scope="col">Service</th><th scope="col">Free, today</th><th scope="col">Every tier, planned</th></tr></thead>
            <tbody>{benefits.map(([what, free, holder]) => <tr key={what}><th scope="row">{what}</th><td>{free}</td><td>{holder}</td></tr>)}</tbody>
          </table>
        </div>

        <div className={css.notes}>
          <div><h3>Numbers come first</h3><p>We’ll publish the exact higher limits, and how holding is checked, before any tier opens.</p></div>
          <div><h3>Your tokens stay with you</h3><p>Tiers are non-custodial, with no staking, lockup or deposit. Never send tokens to anyone to activate&nbsp;a&nbsp;tier.</p></div>
          <div><h3>Free stays free</h3><p>The open-source SDK and the basic tools stay free for everyone. Free limits are per visitor.</p></div>
        </div>
      </Section>

      <Section id="fees" title="Creator fee allocation" intro={<>
        <p>How we intend to use verified $PQPAY creator fees.</p>
        <p className={css.disclosure}><strong>These shares are discretionary.</strong> We set them, no program enforces them, and they can change. They aren’t a promise of buybacks, payments or returns&nbsp;to&nbsp;holders.</p>
      </>}>
        <div className={css.split}>
          <div className={css.ring}>
            <DotArt rows={ring([...fees])} pitch={8} label={`To scale: ${fees.map((f) => `${f.share}% ${f.name.replace(',', '')}`).join(', ')}.`} />
          </div>
          <dl className={css.uses}>
            {fees.map((f) => <div key={f.name} data-ink={f.ink}><dt><b>{f.share}<i>%</i></b>{f.name}</dt><dd>{f.use}</dd></div>)}
          </dl>
        </div>
        {address && launchedWithQavvi(address) && <p className={css.after}>These shares divide 90% of creator fees. $PQPAY was created on pump.fun with Qavvi’s Launchpad, which sets aside the other 10% to buy and burn $QAVVI, a different token. That split can’t change after launch.</p>}
        <p className={css.after}>Once the wallets are published, anyone can verify on-chain what goes in and out of them. The blockchain shows each transfer, not the reason for it.</p>
      </Section>

      <Section id="treasury" title="Treasury" intro={<p>{reserve ? 'Two public wallets on Solana Mainnet. What the reserve buys and burns is tracked' : 'One public wallet on Solana Mainnet. The buyback reserve is a separate wallet, tracked'} on the <a className={css.link} href="/buybacks">buybacks and burns page</a>.</p>}>
        <TreasuryTool treasury={treasury} reserve={reserve} />
        <p className={css.after}>Mainnet doesn’t support post-quantum signatures yet, so neither wallet is quantum-safe. Nothing on this page is financial advice. Questions: <a className={css.link} href={`mailto:${EMAIL}`}>{EMAIL}</a>.</p>
      </Section>
    </>
  );
}
