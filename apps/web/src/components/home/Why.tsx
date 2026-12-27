import { why } from '@/content/home';
import { Accordion } from '../Accordion';
import { Button, Heading, Unbroken } from '../ui';
import { help } from './content';
import css from './Why.module.css';

export const Why = () => (
  <section aria-label={why.eyebrow} id="why-now" className="section grid">
    <div className={css.head}><Heading eyebrow={why.eyebrow} title={why.title} /></div>
    <div className={`half ${css.body}`}><p><Unbroken>{why.body}</Unbroken></p><Button href={why.action.href}>{why.action.label}</Button></div>
  </section>
);

export const Audience = () => (
  <section aria-label={help.eyebrow} id="who-we-help" className="section grid">
    <div className={css.head}><Heading eyebrow={help.eyebrow} title={help.title} /></div>
    <div className={`half ${css.list}`}><Accordion items={help.items} /></div>
  </section>
);
