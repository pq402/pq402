import { trust } from '@/content/compare';
import { Unbroken } from './ui';
import css from './SchemeTable.module.css';

/** Shares its layout with the scheme table: rows become cards on phones. */
export function TrustTable() {
  const [, ...labels] = trust.columns;
  return (
    <table className={css.table} data-even>
      <caption className="sr-only">Who holds the keys, and what PQ402 sees</caption>
      <thead><tr>{trust.columns.map((c) => <th key={c} scope="col">{c}</th>)}</tr></thead>
      <tbody>
        {trust.rows.map((r) => (
          <tr key={r.name}>
            <th scope="row"><b>{r.name}</b><small><Unbroken>{r.detail}</Unbroken></small></th>
            {r.cells.map((c, i) => <td key={i} data-label={labels[i]}><span><Unbroken>{c}</Unbroken></span></td>)}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
