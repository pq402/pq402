import type { CSSProperties } from 'react';
import { DotArt } from '../dot-matrix';
import { bubble } from '../dot-matrix/art/bubble';
import { eye } from '../dot-matrix/art/eye';
import { plug } from '../dot-matrix/art/plug';
import site from './site.module.css';
import css from './StepsBand.module.css';

/** Each brand's own artwork, from its site or public repository. x402 is a wordmark, so it carries no text beside them.
 *  Colors are the brands' own: npm asks that its red is never changed. */
const stack = [
  { name: 'Solana', width: 25, height: 22 },
  { name: 'x402', width: 65, height: 25, wordmark: true },
  { name: 'MCP', width: 22, height: 24 },
  { name: 'Qavvi', width: 29, height: 29 },
  { name: 'npm', width: 22, height: 22 },
];

const steps = [
  { art: plug, look: css.orange, title: 'Add the SDK or payment link', text: <>Drop <span className={css.keep}>@pq402xyz/sdk</span> middleware on any route or share a hosted /pay link.</> },
  { art: eye, look: css.pink, title: 'Agents sign every 402 request', text: <>On Edgenet, clients generate <span className={css.keep}>ML-DSA-44</span> keys and authorize payment without touching Ed25519.</> },
  { art: bubble, look: css.paper, title: 'Verified on Solana in seconds', text: 'The hosted facilitator settles TxV2 on Edgenet and returns a verifiable receipt.' },
];

export function StepsBand() {
  return (
    <section className={`${site.band} ${site.dark} ${css.band}`} aria-labelledby="steps-title">
      <div className={site.container}>
        <p className={css.label}>Built for the Solana and AI agent stack</p>
        <ul className={css.stack}>
          {stack.map(({ name, width, height, wordmark }) => (
            <li key={name}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`/brands/${name.toLowerCase()}.svg`} width={width} height={height} alt={wordmark ? name : ''} />
              {!wordmark && name}
            </li>
          ))}
        </ul>
        <div className={`${site.centered} ${css.head}`} data-rise>
          <h2 id="steps-title" className={`${site.h2} ${site.large}`}><span>Ready before the</span> <span>quantum shift</span></h2>
          <p className={`${site.sub} ${css.sub}`}>Three steps, and agents can pay your endpoint on their own.</p>
        </div>
        <ol className={`${site.three} ${css.cards}`} data-rise-each>
          {steps.map(({ art, look, title, text }) => (
            <li key={title} className={`${site.card} ${css.card} ${look}`}>
              <div className={css.art} style={{ '--cols': art[0]!.length } as CSSProperties}>{art === plug
                ? (['left', 'right'] as const).map((half) => <div key={half} className={css[half]}><div data-half={half}><DotArt rows={art} pitch={12} /></div></div>)
                : <div data-open-eye={art === eye || undefined}><DotArt rows={art} pitch={12} pulse /></div>}</div>
              <h3 className={site.cardTitle}>{title}</h3>
              <p className={`${site.cardText} ${css.text}`}>{text}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
