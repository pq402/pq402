import { home } from '@/content/home-copy';
import band from './band.module.css';
import { DotMatrix } from './DotMatrix';
import css from './HeroBand.module.css';

/** Keeps a name such as ML-DSA-65 on one line. */
const whole = (text: string) => text.split(/(ML-DSA-\d+)/).map((part, i) => i % 2 ? <span key={i} className={css.whole}>{part}</span> : part);

export function HeroBand() {
  const { hero } = home;
  return (
    <section className={`${band.band} ${band.pink} ${css.hero}`}>
      <div className={css.words}>
        <h1 className={`${band.hero} ${css.title}`}>{hero.title}</h1>
        <p className={`${band.lead} ${css.lead}`}>{whole(hero.lead)}</p>
        <div className={css.actions}>
          <a className={band.button} href={hero.primary.href}>{hero.primary.label}</a>
          <a className={band.arrow} href={hero.secondary.href}>{hero.secondary.label}</a>
        </div>
        <p className={`${band.small} ${css.note}`}>{whole(hero.note)}</p>
      </div>
      <div className={css.stage} role="img" aria-label={hero.artLabel}>
        <div className={css.art}>
          <DotMatrix art="hero-flow" className={css.wide} />
          <DotMatrix art="hero-flow-phone" className={css.phone} />
          <span className={`${band.mono} ${css.chip} ${css.from}`}>{hero.from}</span>
          <span className={`${band.mono} ${css.chip} ${css.via}`}>{hero.via}</span>
          <span className={`${band.mono} ${css.chip} ${css.to}`}>{hero.to}</span>
          <div className={css.status}>
            <i className={css.dot} />
            <p className={css.pill}><b>{hero.pill.title}</b><span>{hero.pill.detail}</span></p>
          </div>
        </div>
      </div>
    </section>
  );
}
