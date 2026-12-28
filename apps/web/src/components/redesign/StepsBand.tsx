import { home } from '@/content/home-copy';
import band from './band.module.css';
import { DotMatrix } from './DotMatrix';
import css from './StepsBand.module.css';

const cards = [
  { art: 'step-price', ground: band.orange },
  { art: 'step-sign', ground: band.tint },
  { art: 'step-receipt', ground: band.white },
] as const;

/** Plain shapes that set the names apart. They are not anyone's logo. */
const glyphs = [
  'M4 4h16v16H4z',
  'M12 3l9 9-9 9-9-9z',
  'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z',
  'M12 4l9 16H3z',
  'M7.5 4h9l4.5 8-4.5 8h-9L3 12z',
  'M4 4h7v7H4zM13 13h7v7h-7z',
];

export function StepsBand() {
  const { steps } = home;
  return (
    <section className={`${band.band} ${band.ink} ${css.steps}`}>
      <div className={css.stack}>
        <p className={band.copy}>{steps.stackLabel}</p>
        <ul>
          {steps.stack.map((name, i) => (
            <li key={name}><svg viewBox="0 0 24 24" aria-hidden><path d={glyphs[i % glyphs.length]} /></svg>{name}</li>
          ))}
        </ul>
      </div>
      <header className={`${band.center} ${css.head}`}>
        <h2 className={band.title}>{steps.title}</h2>
        <p className={band.lead}>{steps.lead}</p>
      </header>
      <ol className={css.cards}>
        {cards.map(({ art, ground }, i) => (
          <li key={art} className={`${band.card} ${ground} ${css.card}`}>
            <DotMatrix art={art} className={css.art} />
            <h3 className={band.name}>{steps.items[i]?.title}</h3>
            <p className={band.copy}>{steps.items[i]?.body}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}
