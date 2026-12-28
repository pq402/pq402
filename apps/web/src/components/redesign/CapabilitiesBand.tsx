import { home } from '@/content/home-copy';
import band from './band.module.css';
import css from './CapabilitiesBand.module.css';
import { DotMatrix } from './DotMatrix';

const cards = [
  { art: 'icon-link', ground: 'ink' },
  { art: 'icon-paywall', ground: 'tint' },
  { art: 'icon-agent', ground: 'white' },
  { art: 'icon-wallet', ground: 'tint' },
  { art: 'icon-scan', ground: 'white' },
  { art: 'icon-server', ground: 'ink' },
] as const;

export function CapabilitiesBand() {
  const { capabilities } = home;
  return (
    <section id="products" className={`${band.band} ${band.orange}`}>
      <header className={band.split}>
        <h2 className={band.title}>{capabilities.title}</h2>
        <p className={`${band.lead} ${css.lead}`}>{capabilities.lead}</p>
      </header>
      <ul className={css.cards}>
        {cards.map(({ art, ground }, i) => {
          const item = capabilities.items[i];
          return item && (
            <li key={art} className={`${band.card} ${band[ground]} ${css.card}`}>
              <DotMatrix art={art} className={css.icon} />
              <p className={`${band.mono} ${css.tag}`}>{item.tag}</p>
              <h3 className={band.name}>{item.title}</h3>
              <p className={`${band.copy} ${css.body}`}>{item.body}</p>
              <a className={`${band.arrow} ${css.link}`} href={item.href}>{item.label}</a>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
