import { comparison } from '@/content/compare';
import { Heading, Unbroken } from './ui';
import css from './Compare.module.css';

/** A table that scrolls inside its own frame on small screens. The first column stays put. */
export function Compare() {
  return (
    <section aria-label={comparison.eyebrow} id="compare" className={`section ${css.section}`}>
      <div className={css.head}><Heading {...comparison} id="compare-title" /><p><Unbroken>{comparison.body}</Unbroken></p></div>
      <div className={css.frame} tabIndex={0} role="region" aria-labelledby="compare-title" data-lenis-prevent-touch>
        <table className={css.table}>
          <thead><tr><th scope="col"><span className="sr-only">Feature</span></th>{comparison.products.map((p) => <th key={p.name} scope="col"><a href={p.href}>{p.name}</a></th>)}</tr></thead>
          <tbody>
            {comparison.rows.map((r) => (
              <tr key={r.name}>
                <th scope="row"><Unbroken>{r.name}</Unbroken></th>
                {r.cells.map((c, i) => <td key={i} data-mark={c.mark}><span className={css.mark}><span className="sr-only">{c.mark === 'yes' ? 'Yes: ' : c.mark === 'no' ? 'No: ' : ''}</span>{c.text}</span></td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className={css.note}>{comparison.note} <a href={comparison.more.href}>{comparison.more.label}</a></p>
    </section>
  );
}
