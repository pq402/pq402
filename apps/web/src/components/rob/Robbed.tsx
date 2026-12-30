import { useId } from 'react';
import { EMAIL } from '@/content/site-map';
import { PLACE } from '@/content/rob-agent';
import type { Cluster } from '@/lib/rob-agent/types';
import site from '../site/site.module.css';
import css from './Rob.module.css';

/** Takes the place of the attacks once somebody has really robbed the vault. */
export function Robbed({ cluster }: { cluster: Cluster }) {
  const id = useId();
  return (
    <section className={`${site.pink} ${css.hero}`} aria-labelledby={id}>
      <p className={css.place}>{PLACE[cluster].label}</p>
      <div className={css.claim} style={{ paddingBottom: 96, alignSelf: 'center' }}>
        <h1 id={id}><span>Someone robbed</span> <span>this <b className={site.pixel}>agent</b>.</span></h1>
        <p className={css.lead}>Test SOL left this vault past the agent’s limits, and it wasn’t the owner. So the attacks here are closed. We’re finding out how it was done, and we’ll write about it here.</p>
        <p className={css.lead}>Was it you? Please write to <a style={{ color: 'inherit', textDecoration: 'underline', textUnderlineOffset: 4 }} href={`mailto:${EMAIL}`}>{EMAIL}</a> and tell us how you did it. If you want, we’ll credit you by name.</p>
      </div>
    </section>
  );
}
