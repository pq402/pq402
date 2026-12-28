import sdk from '../../../../../packages/sdk/package.json';
import { BackToTop } from '@/components/BackToTop';
import { Copy } from '@/components/Code';
import { DotWordmark } from '@/components/dot-matrix';
import { PumpPill } from '@/components/PumpPill';
import { icons, type SocialIcon } from '@/components/social-icons';
import { Unbroken, Mark } from '@/components/ui';
import { site as brand } from '@/config/site';
import { tokenConfig } from '@/config/token';
import { home } from '@/content/home-copy';
import { EMAIL, GITHUB, legal, X } from '@/content/site-map';
import { footerColumns } from '@/content/token-pages';
import site from './site.module.css';
import css from './SiteFooter.module.css';

const Social = ({ href, label, icon }: { href: string; label: string; icon: SocialIcon }) => (
  <a href={href} aria-label={label}><svg viewBox="0 0 16 16" aria-hidden fillRule="evenodd"><path d={icons[icon]} /></svg></a>
);

/** /llms.txt and the discovery document are files, not pages. They open beside the site, with a plain link: next/link would ask for a page that isn't there. */
const beside = (href: string) => (/^\/.*\.(?:txt|json)$/.test(href) ? { target: '_blank', rel: 'noopener noreferrer' } : {});

export function SiteFooter() {
  // Launch slot: nothing about the token until NEXT_PUBLIC_PQ402_CA is set. See config/token.ts.
  const { address, pumpUrl } = tokenConfig();
  return (
    <footer className={`${site.band} ${site.dark} ${css.root}`} data-footer>
      <div className={`${site.container} ${css.top}`}>
        <div className={css.brand}>
          <a href="/" className={css.logo} aria-label={home.nav.home}><span><Mark /></span>{brand.name}</a>
          <p>Post-quantum HTTP 402 payment rails for Solana.</p>
        </div>
        <nav aria-label="Footer" className={css.columns} data-four={address ? '' : undefined}>
          {footerColumns(address !== null).map((group) => (
            <div key={group.title}>
              <h2>{group.title}</h2>
              <ul>{group.links.map((l) => <li key={l.label}><a href={l.href} {...beside(l.href)}>{l.label}</a></li>)}</ul>
            </div>
          ))}
        </nav>
      </div>
      {address && (
        <div className={`${site.container} ${css.strip}`} data-token-strip>
          <div className={css.contract}>
            <a href="/token">$PQPAY</a>
            <code translate="no">{address.slice(0, 22)}<wbr />{address.slice(22)}</code>
            <Copy text={address} what="the $PQPAY contract address" />
          </div>
          {pumpUrl && <a className={css.market} href={pumpUrl}><PumpPill />View on pump.fun</a>}
        </div>
      )}
      <div className={css.wordmark} data-floor><DotWordmark /></div>
      <div className={`${site.container} ${css.small}`}>
        <p className={css.note}><Unbroken>{home.footer.note}</Unbroken></p>
        <div className={css.bottom}>
          <small>© {new Date().getFullYear()} {brand.name}</small>
          <div className={css.contact}>
            <a href="/status#feed">Live feed · v{sdk.version}</a>
            <a href={`mailto:${EMAIL}`}>{EMAIL}</a>
            <Social href={X} label="PQ402 on X" icon="x" />
            <Social href={GITHUB} label="PQ402 on GitHub" icon="github" />
            {pumpUrl && <a href={pumpUrl} aria-label="$PQPAY on pump.fun"><PumpPill className={css.color} /></a>}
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
