import { ByNetwork } from './ByNetwork';
import css from './HubBand.module.css';
import { HubMark } from './HubMark';
import { HubIcon, type HubIconName } from './HubIcons';
import { HubWires } from './HubWires';
import site from './site.module.css';

type In = [icon: HubIconName, title: string, text: string];
type Out = [icon: HubIconName, kind: string, title: string, badge: string];
/** Both need the test network. These take their places when it has ended. */
const SIMULATOR: In = ['flask', 'Local simulator', 'Dual ML-DSA-44'];
const BRIDGE: Out = ['block', 'Mainnet settlement', 'SOL or USDC Finalized', 'Bridge'];
const accepts: In[] = [
  ['agent', 'AI Agents', 'SDK or plain HTTP'],
  ['route', 'Next.js', 'Route handlers'],
  ['layers', 'Express & Hono', 'Middleware'],
  ['plug', 'MCP Clients', '@pq402xyz/mcp'],
  ['flask', 'Test network', 'Dual ML-DSA-44'],
  ['globe', 'Solana Mainnet', 'Bridge Mode'],
  ['capsule', '@qavvi/capsules', 'Optional integration'],
  ['plus', 'Any HTTP API', 'Answer with a 402'],
];
/** Kinds of event, not a log: nothing here is a live value. 7,632 bytes is the size of a whole dual-signature transaction. */
const gets: Out[] = [
  ['open', 'Paid request', 'HTTP 200 Unlocked', '402 to 200'],
  ['block', 'Test settlement', 'TxV2 0x82 Confirmed', '7,632 B'],
  ['receipt', 'Delivery proof', 'ML-DSA-65 Receipt', 'Signed'],
  ['link', 'Hosted checkout', 'Checkout Link Paid', '/pay'],
];

const Accepted = ({ one: [icon, title, text] }: { one: In }) => <><HubIcon name={icon} /><h3>{title}</h3><p>{text}</p></>;
const Got = ({ one: [icon, kind, title, badge] }: { one: Out }) => <><HubIcon name={icon} /><p>{kind}</p><h3>{title}</h3><span className={`${site.mono} ${css.badge}`}>{badge}</span></>;

export function HubBand() {
  return (
    <section id="ecosystem" className={`${site.band} ${site.pink} ${css.root}`}>
      <div className={site.container}>
        <div className={site.centered} data-rise>
          <h2 className={site.h2}><span>Charge any agent</span> <span>from any HTTP API</span></h2>
          <p className={site.sub}>PQ402 checks each payment before your code runs.</p>
        </div>
        <div className={css.diagram}>
          <p className={`${css.label} ${css.labelIn}`} id="hub-in"><span>It accepts</span></p>
          <ul className={css.accepts} data-rise aria-labelledby="hub-in">
            {accepts.map((one) => (
              <li key={one[1]} className={one[0] === 'plus' ? css.other : undefined}>{one[0] === 'flask' ? <ByNetwork up={<Accepted one={one} />} ended={<Accepted one={SIMULATOR} />} /> : <Accepted one={one} />}</li>
            ))}
          </ul>
          <HubWires side="in" />
          <span className={`${css.link} ${css.linkIn}`} aria-hidden />
          <div className={css.hub}>
            <HubMark />
            <p className={css.name}>PQ402</p>
            <p>Verifies in milliseconds</p>
          </div>
          <span className={`${css.link} ${css.linkOut}`} aria-hidden />
          <HubWires side="out" />
          <p className={`${css.label} ${css.labelOut}`} id="hub-out"><span>Your app gets</span><span>Example events</span></p>
          <ul className={css.gets} data-rise aria-labelledby="hub-out">
            {gets.map((one) => <li key={one[2]}>{one[0] === 'block' ? <ByNetwork up={<Got one={one} />} ended={<Got one={BRIDGE} />} /> : <Got one={one} />}</li>)}
          </ul>
        </div>
      </div>
    </section>
  );
}
