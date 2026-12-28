import sdk from '../../../../../packages/sdk/package.json';
import { BackToTop } from '@/components/BackToTop';
import { DotWordmark } from '@/components/dot-matrix';
import { icons, type SocialIcon } from '@/components/social-icons';
import { Unbroken, Mark } from '@/components/ui';
import { site as brand } from '@/config/site';
import { home } from '@/content/home-copy';
import { EMAIL, footer, GITHUB, legal, X } from '@/content/site-map';
import site from './site.module.css';
import css from './SiteFooter.module.css';

const Social = ({ href, label, icon }: { href: string; label: string; icon: SocialIcon }) => (
  <a href={href} aria-label={label}><svg viewBox="0 0 16 16" aria-hidden fillRule="evenodd"><path d={icons[icon]} /></svg></a>
);

/** /llms.txt and the discovery document are files, not pages. They open beside the site, with a plain link: next/link would ask for a page that isn't there. */
const beside = (href: string) => (/^\/.*\.(?:txt|json)$/.test(href) ? { target: '_blank', rel: 'noopener noreferrer' } : {});

export function SiteFooter() {
  return (
    <footer className={`${site.band} ${site.dark} ${css.root}`} data-footer>
      <div className={`${site.container} ${css.top}`}>
        <div className={css.brand}>
          <a href="/" className={css.logo} aria-label={home.nav.home}><span><Mark /></span>{brand.name}</a>
          <p>Post-quantum HTTP 402 payment rails for Solana.</p>
        </div>
        <nav aria-label="Footer" className={css.columns}>
          {footer.map((group) => (
            <div key={group.title}>
              <h2>{group.title}</h2>
              <ul>{group.links.map((l) => <li key={l.label}><a href={l.href} {...beside(l.href)}>{l.label}</a></li>)}</ul>
            </div>
          ))}
        </nav>
      </div>
      <div className={css.wordmark} data-floor><DotWordmark /></div>
      <div className={`${site.container} ${css.small}`}>
        <p className={css.note}><Unbroken>{home.footer.note}</Unbroken></p>
        <div className={css.bottom}>
          <small>© {new Date().getFullYear()} {brand.name}</small>
          <div className={css.contact}>
            <a href="/status#feed"><span className="sr-only">Live feed, </span>Edgenet · v{sdk.version}</a>
            <a href={`mailto:${EMAIL}`}>{EMAIL}</a>
            <Social href={X} label="PQ402 on X" icon="x" />
            <Social href={GITHUB} label="PQ402 on GitHub" icon="github" />
          </div>
          <nav aria-label="Legal" className={css.legal}>
            {legal.map((l) => <a key={l.href} href={l.href}>{l.label}</a>)}
            <BackToTop />
          </nav>
        </div>
      </div>
    </footer>
  );
}
