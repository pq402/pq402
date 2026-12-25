import { schemeTable } from '@/content/schemes';
import { Unbroken } from './ui';
import css from './SchemeTable.module.css';

/** Four signature schemes. A table on wide screens; on phones each row becomes a card with its own labels. */
export function SchemeTable() {
  const [, ...labels] = schemeTable.columns;
  return (
    <table className={css.table}>
      <caption className="sr-only">Signature schemes compared</caption>
      <thead><tr>{schemeTable.columns.map((c) => <th key={c} scope="col">{c}</th>)}</tr></thead>
      <tbody>
        {schemeTable.rows.map((r) => (
          <tr key={r.name} data-state={r.state}>
            <th scope="row"><b><Unbroken>{r.name}</Unbroken></b><small>{r.standard}</small></th>
            <td data-label={labels[0]}><span className={css.safe} data-safe={r.safe !== 'No' || undefined}>{r.safe}</span></td>
            <td data-label={labels[1]}><span>{r.size}{r.sizeNote && <small>{r.sizeNote}</small>}</span></td>
            <td data-label={labels[2]}><span><Unbroken>{r.role}</Unbroken></span></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
