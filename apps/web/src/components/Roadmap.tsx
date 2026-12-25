import { roadmap } from '@/content/home';
import { Heading, Unbroken } from './ui';
import css from './Roadmap.module.css';

/** Solid for what works today, dashed for plans, dotted for what depends on Solana. */
export function Roadmap() {
  return (
    <section aria-label={roadmap.eyebrow} id="roadmap" className={`section ${css.section}`}>
      <Heading {...roadmap} />
      <ol className={css.stages}>
        {roadmap.stages.map((s) => (
          <li key={s.version} data-state={s.state}>
            <header><span className={css.state}>{s.label}</span><span>{s.when}</span></header>
            <h3>{s.version}</h3>
            <p className={css.lead}><Unbroken>{s.lead}</Unbroken></p>
            <ul>{s.points.map((p) => <li key={p}><Unbroken>{p}</Unbroken></li>)}</ul>
          </li>
        ))}
      </ol>
      <p className={css.note}><Unbroken>{roadmap.note}</Unbroken> See {roadmap.more.map((l, i) => <span key={l.href}>{i > 0 && ' and '}<a href={l.href}>{l.label}</a></span>)}.</p>
    </section>
  );
}
