import { site } from '@/config/site';
import { CRATE, EMAIL, GITHUB, groups, legal, NPM, X } from '@/content/site-map';
import { Mark, Wordmark } from './ui';
import { Rule } from './Rule';
import { icons, type SocialIcon } from './social-icons';
import css from './Footer.module.css';

const Social = ({ href, label, icon, children }: { href: string; label?: string; icon: SocialIcon; children: string }) => (
  <a href={href} aria-label={label ? `${children}, ${label}` : children}><i><svg viewBox="0 0 16 16" aria-hidden fillRule="evenodd"><path d={icons[icon]} /></svg></i>{children}</a>
);

export function Footer() {
  return (
    <footer className={css.footer} data-footer>
      <div className={`grid ${css.main}`}>
        <div className={css.brand}>
          <a href="/" className={css.logo} aria-label={`${site.name} home`}><Mark /><Wordmark /></a>
          <a href={`mailto:${EMAIL}`} className={css.link}>{EMAIL}</a>
          <div className={css.socials}>
            <Social href={X} label="PQ402 on X" icon="x">@pq402dev</Social>
            <Social href={GITHUB} label="PQ402 on GitHub" icon="github">pq402/pq402</Social>
            <Social href={NPM} icon="npm">npm</Social>
            <Social href={CRATE} label="pq402-wire" icon="crate">crates.io</Social>
          </div>
        </div>
        <nav aria-label="Footer" className={css.columns}>
          {groups.map((group) => (
            <div key={group.title}>
              <h2>{group.title}</h2>
              <ul>{group.links.map((l) => <li key={l.label}><a href={l.href} className={css.link}>{l.label}</a></li>)}</ul>
            </div>
          ))}
        </nav>
      </div>
      <div className={css.bottom}>
        <Rule className={css.rule} />
        <small>© {new Date().getFullYear()} {site.name}</small>
        <small>Beta. Native payments settle on Solana Edgenet, where SOL has no value. Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.</small>
        <nav aria-label="Legal" className={css.legal}>
          {legal.map((l) => <a key={l.href} href={l.href} className={css.link}>{l.label}</a>)}
          <a href="#top" className={css.link}>Back to top</a>
        </nav>
      </div>
    </footer>
  );
}
