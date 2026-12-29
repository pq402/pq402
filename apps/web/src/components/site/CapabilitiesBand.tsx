import { DotArt, type Matrix } from '../dot-matrix';
import { arrow } from '../dot-matrix/art/arrow';
import { cylinders } from '../dot-matrix/art/cylinders';
import { flag } from '../dot-matrix/art/flag';
import { plus } from '../dot-matrix/art/plus';
import { sliders } from '../dot-matrix/art/sliders';
import { socket } from '../dot-matrix/art/socket';
import { ByNetwork } from './ByNetwork';
import { CopyButton } from './console/parts';
import own from './CapabilitiesBand.module.css';
import css from './site.module.css';
import { Whole } from './Whole';

type Words = { title: string; text: string; href: string };
/** `ended` is for when the test network has ended. */
type Card = Words & { ground: 'dark' | 'pink' | 'paper'; art: Matrix; tag: string; code?: boolean; ended?: Words };
const cards: Card[] = [
  { ground: 'dark', art: plus, tag: '@pq402xyz/mcp', code: true, title: 'Let Claude or Cursor pay', text: 'Five MCP tools let an agent pay with test SOL under your cap.', href: '/docs/mcp',
    ended: { title: 'Connect Claude or Cursor', text: 'Five MCP tools let an agent check wallets and receipts, and pay in the local simulator.', href: '/docs/mcp#offline' } },
  { ground: 'pink', art: flag, tag: '@pq402xyz/sdk', code: true, title: 'Charge agents for your API', text: 'Answer any route with a 402 and your price.', href: '/docs/paywalls' },
  { ground: 'paper', art: sliders, tag: 'pq402.com/pay', code: true, title: 'Sell to people and agents', text: 'Share one checkout link and take SOL or USDC on Mainnet.', href: '/pay' },
  { ground: 'pink', art: cylinders, tag: 'Mainnet Bridge', title: 'ML-DSA-65 Receipts', text: 'Anyone can verify the signed record offline. Mainnet itself settles the transfer with Ed25519.', href: '/verify' },
  { ground: 'paper', art: socket, tag: '@qavvi/capsules', code: true, title: 'Optional Capsule Guard', text: 'Optional integration with @qavvi/capsules to review Mainnet Bridge terms before signing.', href: '/docs/review' },
  { ground: 'dark', art: arrow, tag: 'TxV2 0x82', title: 'Dual ML-DSA-44 TxV2', text: 'Pay test SOL with two post-quantum signers and zero Ed25519 keys.', href: '/inspector',
    ended: { title: 'Dual ML-DSA-44 TxV2', text: 'Check a saved test payment with two post-quantum signers and zero Ed25519 keys.', href: '/proof' } },
];

/** Makes a temporary wallet with test SOL, pays and checks the receipt. The quickstart has the same line. */
const TRY = 'npx @pq402xyz/sdk pay https://pq402.com/api/v1/demo/protected';
/** Starts the simulator, which needs no network. */
const SIMULATE = 'npx @pq402xyz/sdk dev';

const Command = ({ text }: { text: string }) => <div className={own.command}><code>{text}</code><CopyButton text={text} what="the command" /></div>;
const CardWords = ({ title, text, href }: Words) => (
  <div>
    <h3 className={css.cardTitle}><a href={href} className={own.link}><Whole>{title}</Whole></a></h3>
    <p className={css.cardText}><Whole>{text}</Whole></p>
  </div>
);

export function CapabilitiesBand() {
  return (
    <section id="capabilities" aria-labelledby="capabilities-title" className={`${css.band} ${css.orange}`}>
      <div className={css.container}>
        <header className={css.split} data-rise>
          <h2 id="capabilities-title" className={css.h2}><span>Tools for agents</span> <span>to pay and get paid</span></h2>
          <p className={`${css.sub} ${own.lead}`}><Whole>An MCP server, API paywalls and checkout links in one protocol.</Whole></p>
          <div className={own.start}>
            <ByNetwork up={<Command text={TRY} />} ended={<Command text={SIMULATE} />} />
            <a href="/docs/quickstart" className={css.arrow}>Quickstart</a>
          </div>
        </header>
        <ul className={`${css.three} ${own.cards}`} data-rise-each="3-2">
          {cards.map(({ ground, art, tag, code, ended, ...words }) => (
            <li key={words.title} className={`${css.card} ${css[ground]} ${own.card}`}>
              <div className={own.top}>
                <div className={own.icon}><DotArt rows={art} pitch={12} pulse /></div>
                <p className={`${own.tag} ${code ? css.mono : ''}`}>{tag}</p>
              </div>
              {ended ? <ByNetwork up={<CardWords {...words} />} ended={<CardWords {...ended} />} /> : <CardWords {...words} />}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
