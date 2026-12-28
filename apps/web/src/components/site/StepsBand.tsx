import type { CSSProperties } from 'react';
import { DotArt } from '../dot-matrix';
import { bubble } from '../dot-matrix/art/bubble';
import { eye } from '../dot-matrix/art/eye';
import { plug } from '../dot-matrix/art/plug';
import site from './site.module.css';
import css from './StepsBand.module.css';

/** The plug's dark dots turn orange, so it shows on the dark card. */
const litPlug = plug.map((row) => row.replaceAll('K', 'P'));

const steps = [
  { art: bubble, look: css.paper, title: 'The API sets a price', text: <>It answers with <span className={css.keep}>HTTP 402</span> and the amount.</> },
  { art: eye, look: css.pink, title: 'The agent signs', text: <>It signs with <span className={css.keep}>ML-DSA</span>, up to your limit. On Mainnet, your wallet approves the transfer.</> },
  { art: litPlug, look: css.dark, title: 'PQ402 settles', text: 'You both get a signed receipt.' },
];

export function StepsBand() {
  return (
    <section className={`${site.band} ${site.orange}`} aria-labelledby="steps-title">
      <div className={site.container}>
        <div className={`${site.centered} ${css.head}`} data-rise>
          <h2 id="steps-title" className={`${site.h2} ${site.large}`}><span>How <b className={site.pixel}>agents</b> pay,</span> <span>post-quantum</span></h2>
          <p className={site.sub}>HTTP 402 is the web’s code for “payment required”. Agents read the price and pay it.</p>
        </div>
        <ol className={`${site.three} ${css.cards}`} data-rise-each>
          {steps.map(({ art, look, title, text }) => (
            <li key={title} className={`${site.card} ${css.card} ${look}`}>
              <div className={css.art} style={{ '--cols': art[0]!.length } as CSSProperties}>{art === litPlug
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
