import { benchmarks } from '@/content/home';
import { Eyebrow, Unbroken } from './ui';
import css from './Benchmarks.module.css';

/** Four measured figures. test/home.test.ts checks them against benchmarks/README.md. */
export function Benchmarks() {
  return (
    <section aria-labelledby="benchmarks-title" id="benchmarks" className={`section ${css.section}`}>
      <div className={css.head}><Eyebrow>{benchmarks.eyebrow}</Eyebrow><h2 id="benchmarks-title" className="title">{benchmarks.title}</h2></div>
      <dl className={css.figures} data-rise-each>
        {benchmarks.items.map((m) => (
          <div key={m.label}>
            <dt><Unbroken>{m.label}</Unbroken><small>{m.detail}</small></dt>
            <dd>{m.value}{m.unit && <i>{m.unit}</i>}</dd>
          </div>
        ))}
      </dl>
      <p className={css.foot}><span>{benchmarks.note}</span><a href={benchmarks.action.href}>{benchmarks.action.label}</a></p>
    </section>
  );
}
