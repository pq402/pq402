import { Mark } from '../ui';
import css from './HubBand.module.css';
import { HubIcon, type HubIconName } from './HubIcons';
import { HubWires } from './HubWires';
import site from './site.module.css';

const accepts: [HubIconName, string, string][] = [
  ['agent', 'AI Agents', 'SDK or plain HTTP'],
  ['route', 'Next.js', 'Route handlers'],
  ['layers', 'Express & Hono', 'Middleware'],
  ['plug', 'MCP Clients', '@pq402xyz/mcp'],
  ['flask', 'Solana Edgenet', 'Dual ML-DSA-44'],
  ['globe', 'Solana Mainnet', 'Bridge Mode'],
  ['capsule', '@qavvi/capsules', 'Optional integration'],
  ['plus', 'Any HTTP API', 'Answer with a 402'],
];
/** Kinds of event, not a log: nothing here is a live value. 7,632 bytes is the size of a whole dual-signature transaction. */
const gets: [HubIconName, string, string, string][] = [
  ['open', 'Paid request', 'HTTP 200 Unlocked', '402 to 200'],
  ['block', 'Edgenet settlement', 'TxV2 0x82 Confirmed', '7,632 B'],
  ['receipt', 'Delivery proof', 'ML-DSA-65 Receipt', 'Signed'],
  ['link', 'Hosted checkout', 'Checkout Link Paid', '/pay'],
];

export function HubBand() {
  return (
    <section id="ecosystem" className={`${site.band} ${site.pink} ${css.root}`}>
      <div className={site.container}>
        <div className={site.centered} data-rise>
          <h2 className={site.h2}><span>Works with the agents</span> <span>and APIs you run</span></h2>
          <p className={site.sub}>Connect any agent client or HTTP route and settle through one open facilitator.</p>
        </div>
        <div className={css.diagram}>
          <p className={`${css.label} ${css.labelIn}`} id="hub-in"><span>It accepts</span></p>
          <ul className={css.accepts} data-rise aria-labelledby="hub-in">
            {accepts.map(([icon, title, text]) => (
              <li key={title} className={icon === 'plus' ? css.other : undefined}><HubIcon name={icon} /><h3>{title}</h3><p>{text}</p></li>
            ))}
          </ul>
          <HubWires side="in" />
          <span className={`${css.link} ${css.linkIn}`} aria-hidden />
          <div className={css.hub}>
            <Mark className={css.mark} />
            <p className={css.name}>PQ402</p>
            <p>Verifies in milliseconds</p>
          </div>
          <span className={`${css.link} ${css.linkOut}`} aria-hidden />
          <HubWires side="out" />
          <p className={`${css.label} ${css.labelOut}`} id="hub-out"><span>Your app gets</span><span>Example events</span></p>
          <ul className={css.gets} data-rise aria-labelledby="hub-out">
            {gets.map(([icon, kind, title, badge]) => (
              <li key={title}><HubIcon name={icon} /><p>{kind}</p><h3>{title}</h3><span className={`${site.mono} ${css.badge}`}>{badge}</span></li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
