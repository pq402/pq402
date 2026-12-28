import sdk from '../../../../../packages/sdk/package.json';
import { site } from '@/config/site';
import { home } from '@/content/home-copy';
import { EMAIL, footer, GITHUB, legal, X } from '@/content/site-map';
import { BackToTop } from '../BackToTop';
import { icons, type SocialIcon } from '../social-icons';
import { Mark, Wordmark } from '../ui';
import band from './band.module.css';
import { DotMatrix } from './DotMatrix';
import css from './ProductFooter.module.css';

const Social = ({ href, label, icon }: { href: string; label: string; icon: SocialIcon }) => (
  <a href={href} aria-label={label}><svg viewBox="0 0 16 16" aria-hidden fillRule="evenodd"><path d={icons[icon]} /></svg></a>
);

/** /llms.txt and the discovery document are files, not pages. They open beside the site, with a plain link: next/link would ask for a page that isn't there. */
const beside = (href: string) => (/^\/.*\.(?:txt|json)$/.test(href) ? { target: '_blank', rel: 'noopener noreferrer' } : {});

export function ProductFooter() {
  return (
    <footer className={`${band.band} ${band.ink} ${css.footer}`} data-footer>
      <div className={css.main}>
        <div className={css.brand}>
          <a href="/" className={css.logo} aria-label={home.nav.home}><span><Mark /></span><Wordmark /></a>
          <p>{home.footer.tagline}</p>
          <a href={`mailto:${EMAIL}`} className={css.link}>{EMAIL}</a>
          <div className={css.meta}>
            <a href="/status#feed" className={css.pill}><i aria-hidden /><span className="sr-only">Live feed, </span>Edgenet · v{sdk.version}</a>
            <Social href={X} label="PQ402 on X" icon="x" />
            <Social href={GITHUB} label="PQ402 on GitHub" icon="github" />
          </div>
        </div>
        <nav aria-label="Footer" className={css.columns}>
          {footer.map((group) => (
            <div key={group.title}>
              <h2>{group.title}</h2>
              <ul>{group.links.map((l) => <li key={l.label}><a href={l.href} {...beside(l.href)} className={css.link}>{l.label}</a></li>)}</ul>
            </div>
          ))}
        </nav>
      </div>
      <p className={css.note}>{home.footer.note}</p>
      <div className={css.bottom}>
        <small>© {new Date().getFullYear()} {site.name}</small>
        <nav aria-label="Legal" className={css.legal}>
          {legal.map((l) => <a key={l.href} href={l.href} className={css.link}>{l.label}</a>)}
          <BackToTop className={css.link} />
        </nav>
      </div>
      <div className={css.art} aria-hidden>
        <DotMatrix art="wordmark" className="desktop-only" />
        <DotMatrix art="wordmark-phone" className="mobile-only" />
      </div>
    </footer>
  );
}
