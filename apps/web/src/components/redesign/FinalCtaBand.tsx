import { home } from '@/content/home-copy';
import { Unbroken } from '../ui';
import band from './band.module.css';
import { DotField, DotMatrix } from './DotMatrix';
import css from './FinalCtaBand.module.css';

export function FinalCtaBand() {
  const { title, lead, primary, secondary, checks } = home.final;
  return (
    <section className={`${band.band} ${band.orange} ${css.root}`}>
      <DotField from="right" className={css.field} />
      <div className={css.text}>
        <h2 className={band.hero}><Unbroken>{title}</Unbroken></h2>
        <p className={band.lead}>{lead}</p>
        <div className={css.actions}>
          <a href={primary.href} className={band.button}>{primary.label}</a>
          <a href={secondary.href} className={`${band.button} ${band.outline}`}>{secondary.label}</a>
        </div>
        <ul className={css.checks}>
          {checks.map((check) => (
            <li key={check}><svg viewBox="0 0 16 16" aria-hidden><path d="M3 8.5 6.5 12 13 4.5" /></svg>{check}</li>
          ))}
        </ul>
      </div>
      <DotMatrix art="hex-lock" className={css.art} />
    </section>
  );
}
