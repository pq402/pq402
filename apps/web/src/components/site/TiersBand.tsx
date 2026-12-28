import { DotArt } from '@/components/dot-matrix';
import { meter } from '@/components/dot-matrix/art/meter';
import { GITHUB } from '@/content/site-map';
import site from './site.module.css';
import css from './TiersBand.module.css';
import { Whole } from './Whole';

/** The meters are drawings, not usage: a few dots, a share and the whole board. */
const tiers = [
  {
    name: 'Open SDK', art: meter(5, 'K'), scope: 'For apps and agents', price: '$0 forever',
    points: ['Paywalls for Next.js, Hono and Express', 'ML-DSA-44 keys and TransactionV2', 'MCP server for Claude and Cursor'],
    action: { label: 'Install @pq402xyz/sdk', href: '/docs' },
  },
  {
    name: 'Hosted Facilitator', art: meter(24, 'P'), scope: 'For the fastest start', price: 'Free beta', featured: true,
    points: ['No account or API key to call it', 'Edgenet network fees paid by PQ402', 'SOL and USDC through Mainnet Bridge'],
    action: { label: 'Launch PQ402 Pay', href: '/pay' },
  },
  {
    name: 'Self-Hosted', art: meter(96, 'K'), scope: 'For your own servers', price: 'MIT License',
    points: ['Your own facilitator and signing keys', 'Replay protection in your own Redis', 'Verification in Rust with pq402-wire'],
    action: { label: 'View on GitHub', href: GITHUB },
  },
];

export function TiersBand() {
  return (
    <section id="pricing" className={`${site.band} ${site.paper}`}>
      <div className={site.container}>
        <div className={`${site.split} ${css.split}`} data-rise>
          <h2 className={site.h2}><span>Open source forever,</span> <span>hosted when you want</span></h2>
          <p className={site.sub}>Run the SDK and Rust wire crate yourself, or use the hosted Edgenet facilitator and payment links out of the box.</p>
        </div>
        <div className={`${site.three} ${css.cards}`} data-rise-each>
          {tiers.map((tier) => (
            <article key={tier.name} className={`${site.card} ${tier.featured ? site.dark : site.white} ${css.card}`}>
              <h3 className={css.name}>{tier.name}</h3>
              <div className={css.meter}><div data-dot-fill><DotArt rows={tier.art} pitch={24} /></div></div>
              <p className={css.scope}>{tier.scope}</p>
              <p className={css.price}>{tier.price}</p>
              <ul className={css.points}>{tier.points.map((point) => <li key={point}><span><Whole>{point}</Whole></span></li>)}</ul>
              <a href={tier.action.href} className={`${site.button} ${tier.featured ? site.accent : ''}`}>{tier.action.label}</a>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
