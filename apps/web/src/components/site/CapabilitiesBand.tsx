import { DotArt, type Matrix } from '../dot-matrix';
import { arrow } from '../dot-matrix/art/arrow';
import { cylinders } from '../dot-matrix/art/cylinders';
import { flag } from '../dot-matrix/art/flag';
import { plus } from '../dot-matrix/art/plus';
import { sliders } from '../dot-matrix/art/sliders';
import { socket } from '../dot-matrix/art/socket';
import own from './CapabilitiesBand.module.css';
import css from './site.module.css';
import { Whole } from './Whole';

type Card = { ground: 'dark' | 'pink' | 'paper'; art: Matrix; tag: string; code?: boolean; title: string; text: string; href: string };
const cards: Card[] = [
  { ground: 'dark', art: plus, tag: '@pq402xyz/mcp', code: true, title: 'Let Claude or Cursor pay', text: 'Five MCP tools give an agent its own wallet and a way to pay with Edgenet test SOL, under a cap you set.', href: '/docs/mcp' },
  { ground: 'pink', art: flag, tag: '@pq402xyz/sdk', code: true, title: 'Charge agents for your API', text: 'Answer any route with a 402 and your price. Paid requests reach your handler after the payment settles.', href: '/docs/paywalls' },
  { ground: 'paper', art: sliders, tag: 'pq402.com/pay', code: true, title: 'Sell to people and agents', text: 'Share one checkout link that a customer or their agent can pay in SOL or USDC on Mainnet.', href: '/pay' },
  { ground: 'pink', art: cylinders, tag: 'Mainnet Bridge', title: 'ML-DSA-65 Receipts', text: 'Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.', href: '/verify' },
  { ground: 'paper', art: socket, tag: '@qavvi/capsules', code: true, title: 'Optional Capsule Guard', text: 'Optional integration with @qavvi/capsules to review Mainnet Bridge payment terms before anything is signed.', href: '/docs/review' },
  { ground: 'dark', art: arrow, tag: 'Edgenet 0x82', title: 'Dual ML-DSA-44 TxV2', text: 'Two post-quantum signers fit inside the 8,192-byte Solana TransactionV2 cap with zero Ed25519 keys.', href: '/inspector' },
];

export function CapabilitiesBand() {
  return (
    <section id="capabilities" aria-labelledby="capabilities-title" className={`${css.band} ${css.orange}`}>
      <div className={css.container}>
        <header className={css.split} data-rise>
          <h2 id="capabilities-title" className={css.h2}><span>Everything agents need</span><span>to pay and get paid</span></h2>
          <p className={`${css.sub} ${own.lead}`}><Whole>MCP tools for the agent that buys. Paywalls and checkout links for whoever sells to it.</Whole></p>
        </header>
        <ul className={`${css.three} ${own.cards}`} data-rise-each="3-2">
          {cards.map(({ ground, art, tag, code, title, text, href }) => (
            <li key={title} className={`${css.card} ${css[ground]} ${own.card}`}>
              <div className={own.top}>
                <div className={own.icon}><DotArt rows={art} pitch={12} pulse /></div>
                <p className={`${own.tag} ${code ? css.mono : ''}`}>{tag}</p>
              </div>
              <div>
                <h3 className={css.cardTitle}><a href={href} className={own.link}><Whole>{title}</Whole></a></h3>
                <p className={css.cardText}><Whole>{text}</Whole></p>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
