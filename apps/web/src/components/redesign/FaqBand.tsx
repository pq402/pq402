import { home } from '@/content/home-copy';
import band from './band.module.css';
import { DotMatrix } from './DotMatrix';
import css from './FaqBand.module.css';
import { FaqBandList } from './FaqBandList';

export function FaqBand() {
  const { title, lead, action, items } = home.faq;
  return (
    <section id="faq" className={`${band.band} ${band.pink} ${css.root}`}>
      <div className={css.intro}>
        <h2 className={band.title}>{title}</h2>
        <p className={band.lead}>{lead}</p>
        <a href={action.href} className={`${band.button} ${css.action}`}>{action.label}</a>
        <DotMatrix art="question" className={css.art} />
      </div>
      <FaqBandList items={items} />
    </section>
  );
}
