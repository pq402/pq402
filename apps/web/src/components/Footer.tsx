import sdk from '../../../../packages/sdk/package.json';
import { site } from '@/config/site';
import { EMAIL, footer, GITHUB, legal, X } from '@/content/site-map';
import { BackToTop } from './BackToTop';
import { Mark, Wordmark } from './ui';
import { icons, type SocialIcon } from './social-icons';
import css from './Footer.module.css';

const Social = ({ href, label, icon }: { href: string; label: string; icon: SocialIcon }) => (
  <a href={href} aria-label={label}><svg viewBox="0 0 16 16" aria-hidden fillRule="evenodd"><path d={icons[icon]} /></svg></a>
);

/** /llms.txt and the discovery document are files, not pages. They open beside the site, with a plain link: next/link would ask for a page that isn't there. */
const beside = (href: string) => (/^\/.*\.(?:txt|json)$/.test(href) ? { target: '_blank', rel: 'noopener noreferrer' } : {});

export function Footer() {
  return (
    <footer className={css.footer} data-footer>
      <Mark className={css.ghost} />
      <div className={css.main}>
        <div className={css.brand}>
          <a href="/" className={css.logo} aria-label={`${site.name} home`}><Mark /><Wordmark /></a>
          <p>Post-quantum payment rails for Solana.</p>
          <a href={`mailto:${EMAIL}`} className={css.link}>{EMAIL}</a>
          <a href="/status#feed" className={css.pill}><i aria-hidden /><span className="sr-only">Live feed, </span>Edgenet · v{sdk.version}</a>
          <div className={css.socials}>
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
      <p className={css.note}>Beta. Native payments settle on Solana Edgenet, where SOL has no value. Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.</p>
      <div className={css.bottom}>
        <small>© {new Date().getFullYear()} {site.name}</small>
        <nav aria-label="Legal" className={css.legal}>
          {legal.map((l) => <a key={l.href} href={l.href} className={css.link}>{l.label}</a>)}
          <BackToTop className={css.link} />
        </nav>
      </div>
    </footer>
  );
}
