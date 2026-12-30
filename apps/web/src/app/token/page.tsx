import { notFound } from 'next/navigation';
import { DotArt } from '@/components/dot-matrix';
import { coin, fire, numeral } from '@/components/dot-matrix/art/coin';
import { vault } from '@/components/dot-matrix/art/vault';
import { PageIntro, Row, Sections } from '@/components/Page';
import { icons } from '@/components/social-icons';
import { TokenAddresses } from '@/components/TokenAddresses';
import { explorerLinks, tokenConfig, tokenShown, walletConfig } from '@/config/token';
import { GITHUB, NPM, X } from '@/content/site-map';
import { tokenPages as pages } from '@/content/token-pages';
import { pageMetadata } from '@/lib/metadata';
import { AddressBar } from './AddressBar';
import { Arrow } from './Arrow';
import { NotYet } from './NotYet';
import css from './official.module.css';
import { ByNetwork } from '@/components/site/ByNetwork';

export const metadata = pageMetadata('token');

const Social = ({ icon }: { icon: 'x' | 'github' }) => <svg viewBox="0 0 16 16" aria-hidden fillRule="evenodd"><path d={icons[icon]} /></svg>;
const links = [
  { href: X, icon: 'x', name: '@usepqpay', purpose: 'Announcements. Our only account on X.' },
  { href: GITHUB, icon: 'github', name: 'pq402/pq402', purpose: 'The project’s source code.' },
] as const;

export default function Page() {
  if (!tokenShown()) notFound();
  // Launch slot. Filled by NEXT_PUBLIC_PQ402_CA and NEXT_PUBLIC_PQ402_PUMP_URL: see src/config/token.ts.
  const { address, pumpUrl } = tokenConfig();
  const { treasury, reserve } = walletConfig();
  return (
    <>
      <PageIntro page="token" eyebrow="Official token page" stage={coin('K')}>{address ? 'This is the official $PQPAY contract address on Solana.' : 'The official place to find the $PQPAY contract address.'}</PageIntro>
      <div className={css.slot} data-lift>{address ? <AddressBar address={address} pumpUrl={pumpUrl} explorers={explorerLinks(address)} /> : <NotYet />}</div>
      <section className={css.explore} aria-labelledby="explore">
        <h2 id="explore" className="headline">Explore $PQPAY</h2>
        <div className={css.tiles}>
          <a href={`${pages.network.path}#tiers`} className={css.tile} data-tone="pink" data-dots>
            <span className={css.tileArt}><DotArt rows={numeral('1M', 'P', 'K')} pitch={7} pulse /></span>
            <b>Holder tiers</b><span>Three planned tiers, from 1M $PQPAY. Not active yet.</span><Arrow />
          </a>
          <a href={`${pages.network.path}#treasury`} className={css.tile} data-tone="dark" data-dots>
            <span className={`${css.tileArt} ${css.stacked}`}>{vault.map(({ rows, dark }, i) => <DotArt key={i} rows={rows} pitch={4} className={dark ? css.shadow : ''} />)}</span>
            <b>Treasury</b><span>{treasury ? 'The public wallet and its live SOL balance.' : 'The public wallet. Its address isn’t published yet.'}</span><Arrow />
          </a>
          <a href={pages.buybacks.path} className={css.tile} data-tone="orange" data-dots>
            <span className={css.tileArt}><DotArt rows={fire('D', 'K')} pitch={4} pulse /></span>
            <b>Buybacks and burns</b><span>{reserve ? 'What the reserve buys and burns, read from the chain.' : 'What the reserve will buy and burn. Its address isn’t published yet.'}</span><Arrow />
          </a>
          <div className={css.tile} data-tone="paper">
            <b>Official accounts</b>
            <ul className={css.links}>
              {links.map((l) => <li key={l.href}><a href={l.href}><i><Social icon={l.icon} /></i><span className={css.name}><b>{l.name}</b><span>{l.purpose}</span></span><Arrow out /></a></li>)}
            </ul>
            <p>The <a href={NPM}>SDK on npm</a> is ours too. If pq402.com doesn’t link to an account or site, don’t assume it is ours.</p>
          </div>
        </div>
      </section>
      <Sections>
        {address && (treasury || reserve) && (
          <Row title="Public wallets" intro="On Solana Mainnet, so anyone can check what goes in and out. Never send anything to them."><TokenAddresses /></Row>
        )}
        <Row title="Before you buy anything">
          <dl className={css.facts}>
            <div><dt>Names can be copied</dt><dd>Tokens with the same name are easy to make. {address ? 'Only the address above tells you which one is ours.' : 'Only the address will tell you which one is ours.'}</dd></div>
            <div><dt>You could lose it all</dt><dd>Crypto tokens can lose all their value. Nothing on this page is financial advice.</dd></div>
            <div><dt>You don’t need it</dt><dd>The SDK, the facilitator API and every tool on this site work without $PQPAY. <ByNetwork up={<>Payments are made in SOL or USDC, or in free test SOL. <a href="/#product">Run a live transaction</a></>} ended={<>Payments are made in SOL or USDC. <a href="/#product">Check a saved payment</a></>} /> or read the <a href="/docs">documentation</a>.</dd></div>
            <div><dt>Holder tiers aren’t active</dt><dd>They are planned. Holding $PQPAY unlocks nothing today. <a href={pages.network.path}>See the plan</a>.</dd></div>
          </dl>
        </Row>
      </Sections>
    </>
  );
}
