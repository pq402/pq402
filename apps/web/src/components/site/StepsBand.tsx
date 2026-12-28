import type { CSSProperties } from 'react';
import { DotArt } from '../dot-matrix';
import { bubble } from '../dot-matrix/art/bubble';
import { eye } from '../dot-matrix/art/eye';
import { plug } from '../dot-matrix/art/plug';
import site from './site.module.css';
import { StackCarousel } from './StackCarousel';
import css from './StepsBand.module.css';

const steps = [
  { art: bubble, look: css.paper, title: 'The API answers with a price', text: <>An unpaid request gets an <span className={css.keep}>HTTP 402</span> with the amount, the recipient and the network.</> },
  { art: eye, look: css.pink, title: 'The agent signs that payment', text: <>On Edgenet its <span className={css.keep}>ML-DSA-44</span> key signs the exact amount, inside any spending limit you set.</> },
  { art: plug, look: css.orange, title: 'PQ402 settles it on Solana', text: 'The facilitator co-signs, pays the Edgenet network fee and returns a receipt signed with ML-DSA-65.' },
];

export function StepsBand() {
  return (
    <section className={`${site.band} ${site.dark} ${css.band}`} aria-labelledby="steps-title">
      <div className={site.container}>
        <p className={css.label}>Built for the Solana and AI agent stack</p>
        <StackCarousel />
        <div className={`${site.centered} ${css.head}`} data-rise>
          <h2 id="steps-title" className={`${site.h2} ${site.large}`}><span>How an <b className={site.pixel}>agent</b></span> <span>pays for a request</span></h2>
          <p className={`${site.sub} ${css.sub}`}>The API names its price, the agent signs for it and both sides keep the receipt.</p>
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
