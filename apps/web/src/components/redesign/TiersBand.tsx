import { home } from '@/content/home-copy';
import { Unbroken } from '../ui';
import band from './band.module.css';
import { DotMatrix } from './DotMatrix';
import css from './TiersBand.module.css';

const art = ['tier-hosted', 'tier-sdk', 'tier-self'] as const;

export function TiersBand() {
  const { title, lead, items } = home.tiers;
  return (
    <section id="pricing" className={`${band.band} ${band.light} ${css.root}`}>
      <div className={band.split}>
        <h2 className={`${band.title} ${css.title}`}>{title}</h2>
        <p className={band.lead}>{lead}</p>
      </div>
      <div className={css.cards}>
        {items.map((tier, i) => (
          <article key={tier.name} className={`${band.card} ${tier.featured ? band.ink : band.white} ${css.card}`}>
            <h3>{tier.name}</h3>
            <DotMatrix art={art[i] ?? art[0]} className={css.art} />
            <p className={css.scope}>{tier.scope}</p>
            <p className={css.price}><span>{tier.price}</span> <small>{tier.unit}</small></p>
            <ul className={css.points}>{tier.points.map((point) => <li key={point}><Unbroken>{point}</Unbroken></li>)}</ul>
            <a href={tier.action.href} className={`${band.button} ${tier.featured ? band.accent : ''} ${css.action}`}>{tier.action.label}</a>
          </article>
        ))}
      </div>
    </section>
  );
}
