import { home } from '@/content/home-copy';
import { Unbroken } from '../ui';
import band from './band.module.css';
import { DotField, DotMatrix } from './DotMatrix';
import css from './SecurityBand.module.css';

const cardLook = [{ art: 'lock', ground: 'orange' }, { art: 'key', ground: 'tint' }, { art: 'stamp', ground: 'white' }] as const;
const itemArt = ['micro-reserve', 'micro-verify', 'micro-limit', 'micro-encrypt'] as const;

export function SecurityBand() {
  const { title, lead, cards, items, links, action } = home.security;
  return (
    <section id="security" className={`${band.band} ${band.ink} ${css.root}`}>
      <div className={band.split}>
        <h2 className={`${band.title} ${css.title}`}>{title}</h2>
        <p className={band.lead}>{lead}</p>
      </div>
      <div className={css.cards}>
        {cards.map((card, i) => {
          const { art, ground } = cardLook[i] ?? cardLook[2];
          return (
            <article key={card.title} className={`${band.card} ${band[ground]} ${css.card}`}>
              <div className={css.art} aria-hidden>
                <DotField from="center" className={css.field} />
                <DotMatrix art={art} />
              </div>
              <h3 className={band.name}>{card.title}</h3>
              <p className={band.copy}><Unbroken>{card.body}</Unbroken></p>
            </article>
          );
        })}
      </div>
      <ul className={css.items}>
        {items.map((item, i) => (
          <li key={item.title}>
            <DotMatrix art={itemArt[i] ?? itemArt[0]} className={css.micro} />
            <div><h3>{item.title}</h3><p><Unbroken>{item.body}</Unbroken></p></div>
          </li>
        ))}
      </ul>
      <div className={css.links}>
        <ul>{links.map((link) => <li key={link.href}><a href={link.href}>{link.label}</a></li>)}</ul>
        <a href={action.href} className={band.arrow}>{action.label}</a>
      </div>
    </section>
  );
}
