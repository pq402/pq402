import { PLAN_TITLE, planFor } from '@/lib/check-plan';
import type { Exposure } from '@/lib/exposure';
import css from '../page.module.css';
import card from './CheckTool.module.css';

/** What the holder of one address can do, now and later. */
export function CheckPlan({ verdict, backupKey }: Pick<Exposure, 'verdict' | 'backupKey'>) {
  const { summary, stages } = planFor(verdict, backupKey);
  return (
    <section className={`${card.part} ${card.plan}`}>
      <h3>{PLAN_TITLE}</h3>
      <p>{summary}</p>
      <dl className={css.rows}>
        {stages.map(({ when, steps }) => (
          <div key={when}>
            <dt>{when}</dt>
            <dd><ul>{steps.map(({ title, body, link }) => <li key={title}><b>{title}</b>{body}{link && <> <a href={link.href}>{link.text}</a></>}</li>)}</ul></dd>
          </div>
        ))}
      </dl>
      <p className={css.note}>General information, not financial advice.</p>
    </section>
  );
}
