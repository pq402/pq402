import { benchmarks } from '@/content/home';
import { Eyebrow, Unbroken } from './ui';
import css from './Benchmarks.module.css';

type Data = { eyebrow: string; title: string; items: { value: string; unit: string; label: string; detail: string }[]; note: string; action: { label: string; href: string } };

/** Four measured figures. test/home.test.ts checks them against benchmarks/README.md. */
export const Benchmarks = () => <Figures id="benchmarks" data={benchmarks} />;

/** Four figures under a heading, with a note and a link. `lead` is for a page that opens with them: closer to the header, and room for six digits. */
export function Figures({ id, data, lead }: { id: string; data: Data; lead?: boolean }) {
  return (
    <section aria-labelledby={`${id}-title`} id={id} className={`section ${css.section}`} data-lead={lead ? '' : undefined}>
      <div className={css.head}><Eyebrow>{data.eyebrow}</Eyebrow><h2 id={`${id}-title`} className="title">{data.title}</h2></div>
      <dl className={css.figures} data-rise-each>
        {data.items.map((m) => (
          <div key={m.label}>
            <dt><Unbroken>{m.label}</Unbroken><small>{m.detail}</small></dt>
            <dd>{m.value}{m.unit && <i>{m.unit}</i>}</dd>
          </div>
        ))}
      </dl>
      <p className={css.foot}><span>{data.note}</span><a href={data.action.href}>{data.action.label}</a></p>
    </section>
  );
}
