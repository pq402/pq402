import { CRATE, GITHUB, NPM } from '@/content/site-map';
import { DotArt } from '../dot-matrix';
import { bridge, flask, key, wire } from '../dot-matrix/art/mini';
import { padlock } from '../dot-matrix/art/padlock';
import { stamp } from '../dot-matrix/art/stamp';
import { vault } from '../dot-matrix/art/vault';
import { Unbroken } from '../ui';
import css from './SecurityBand.module.css';
import site from './site.module.css';

const cards = [
  { art: padlock, ground: site.orange, title: ['Zero Ed25519', 'signers on Edgenet'] },
  { art: vault, ground: site.pink, title: ['We never see', 'your private keys'] },
  { art: stamp, ground: site.paper, title: ['Every payment carries', 'a signed receipt'] },
];
const items = [
  { art: key, title: 'Client-side signing', text: 'Keys stay in the agent or browser.' },
  { art: bridge, title: 'Honest Mainnet Bridge', text: 'Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.' },
  { art: wire, title: 'Open wire format', text: <><a href={CRATE}>pq402-wire</a> on crates.io, <span className={site.whole}>the <a href={NPM}>SDK</a> on npm.</span></> },
  { art: flask, title: 'Beta software', text: 'MIT licensed and currently unaudited.' },
];

export function SecurityBand() {
  return (
    <section id="security" className={`${site.band} ${site.dark}`}>
      <div className={site.container}>
        <div className={`${site.split} ${css.head}`} data-rise>
          <h2 className={`${site.h2} ${css.title}`}><span>You set the budget,</span> <span>your agent keeps its key</span></h2>
          <p className={site.sub}>Sign a limit for each payment and a total for the agent. PQ402 refuses any payment above them, and never sees the agent’s private key.</p>
        </div>
        <div className={site.three} data-rise-each>
          {cards.map(({ art, ground, title }) => (
            <article key={title[0]} className={`${site.card} ${ground} ${css.card}`}>
              <div className={css.art} data-sheets>{art.map(({ rows, dark }, i) => <DotArt key={i} rows={rows} pitch={6} className={dark ? css.dark : ''} />)}</div>
              <h3 className={site.cardTitle}><span>{title[0]}</span> <span>{title[1]}</span></h3>
            </article>
          ))}
        </div>
        <ul className={css.items} data-rise-each="4-2">
          {items.map(({ art, title, text }) => (
            <li key={title}>
              <div className={css.icon}><DotArt rows={art} pitch={4} /></div>
              <div><h3>{title}</h3><p>{typeof text === 'string' ? <Unbroken>{text}</Unbroken> : text}</p></div>
            </li>
          ))}
        </ul>
        <div className={css.bar}>
          <ul>
            <li><a href={`${GITHUB}/blob/main/LICENSE`}>MIT Open Source</a></li>
            <li><a href="https://scorecard.dev/viewer/?uri=github.com/pq402/pq402">OpenSSF 6.7/10</a></li>
            <li><a href={`${GITHUB}/actions/workflows/codeql.yml`}>CodeQL Active</a></li>
            <li>Non-custodial payments</li>
          </ul>
          <a href="/docs" className={`${site.arrow} ${css.spec}`}>Read the technical spec</a>
        </div>
      </div>
    </section>
  );
}
