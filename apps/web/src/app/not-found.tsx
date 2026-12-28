import band from '@/components/redesign/band.module.css';
import { DotMatrix } from '@/components/redesign/DotMatrix';
import { NearestRoute } from '@/components/redesign/NearestRoute';
import css from '@/components/redesign/NotFoundView.module.css';
import { home } from '@/content/home-copy';
import { notFoundMetadata } from '@/lib/metadata';

export const metadata = notFoundMetadata;

export default function Page() {
  const { code, title, lead, suggestion, links } = home.notFound;
  return (
    <section className={`${band.band} ${band.pink} ${css.page}`}>
      <DotMatrix art="not-found" className="desktop-only" />
      <DotMatrix art="not-found-phone" className="mobile-only" />
      <p className={`${band.mono} ${css.code}`}>{code}</p>
      <h1 className={band.title}>{title}</h1>
      <p className={`${band.lead} ${css.lead}`}>{lead}</p>
      <div className={css.near}><NearestRoute label={suggestion} className={band.mono} /></div>
      <nav aria-label="Where to go next" className={css.links}>
        {links.map(({ label, href }, i) => <a key={href} href={href} className={`${band.button} ${i ? band.outline : band.accent}`}>{label}</a>)}
      </nav>
    </section>
  );
}
