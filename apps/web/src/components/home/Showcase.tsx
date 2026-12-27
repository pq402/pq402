import type { ReactNode } from 'react';
import { Chevron, Heading } from '../ui';
import { showcase } from './content';
import { EnvelopePreview } from './EnvelopePreview';
import { PayPreview } from './PayPreview';
import { ProofPreview } from './ProofPreview';
import { SessionPreview } from './SessionPreview';
import { Text } from './Text';
import css from './Showcase.module.css';

type Link = { label: string; href: string };

/** The title's link covers the whole card. Controls inside the preview sit above it. */
function Card({ label, href, body, tag, more, wide, children }: Link & { body: string; tag: string; more?: Link; wide?: boolean; children: ReactNode }) {
  return (
    <li className={css.card} data-wide={wide || undefined}>
      <div className={css.stage}>{children}</div>
      <div className={css.info}>
        <h3 className="link-type"><a href={href} className={css.cover}>{label}<Chevron className={css.chevron} /></a></h3>
        <p><Text>{body}</Text></p>
        <div className={css.foot}><span>{tag}</span>{more && <a href={more.href} className={css.live}>{more.label}</a>}</div>
      </div>
    </li>
  );
}

export function Showcase() {
  return (
    <section aria-labelledby="products-title" id="products" className={`section ${css.section}`}>
      <Heading eyebrow={showcase.eyebrow} title={showcase.title} id="products-title" />
      <ul className={css.grid}>
        <Card {...showcase.pay} wide><PayPreview /></Card>
        <Card {...showcase.agent}><SessionPreview /></Card>
        <Card {...showcase.encrypted}><EnvelopePreview /></Card>
        <Card {...showcase.proof} wide><ProofPreview /></Card>
      </ul>
    </section>
  );
}
