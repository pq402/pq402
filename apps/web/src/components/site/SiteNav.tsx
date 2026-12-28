'use client';
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { getLenis } from '@/lib/scroll';
import { groups, type NavLink } from '@/content/site-map';
import { Mark } from '../ui';
import css from './SiteNav.module.css';

const links: NavLink[] = [{ label: 'Product', href: '/#product' }, { label: 'Docs', href: '/docs' }, { label: 'Pay', href: '/pay' }];
const MENU = 'site-menu';
type Groups = typeof groups;

const Logo = () => <a href="/" className={css.logo} aria-label="PQ402 home"><span className={css.tile}><Mark /></span><span className={css.name}>PQ402</span></a>;

/** The floating bar on every page. `slot` sits beside the button. `menu` replaces the phone menu's groups. */
export function SiteNav({ slot, menu = groups }: { slot?: ReactNode; menu?: Groups }) {
  const toggle = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [hidden, setHidden] = useState(false);

  // Clear the way once the footer reaches the bar. A short page keeps it until then.
  useEffect(() => {
    const update = () => {
      const footer = document.querySelector('[data-footer]');
      setHidden(window.scrollY > 25 && Boolean(footer && footer.getBoundingClientRect().top < window.innerHeight * 0.36));
    };
    update();
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    return () => {
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, []);

  return (
    <>
      <header className={css.header} data-hidden={hidden || undefined} inert={open}>
        <div className={css.bar}>
          <Logo />
          <nav aria-label="Main" className={`${css.nav} desktop-only`}>
            <ul>{links.map((l) => <li key={l.label}><a href={l.href}>{l.label}</a></li>)}</ul>
          </nav>
          <div className={css.actions}>
            {slot}
            <a href="/agent" className={css.cta}>Run an agent</a>
            <button ref={toggle} type="button" className={`${css.toggle} mobile-only`} aria-label="Open menu" aria-expanded={open} aria-controls={MENU} onClick={() => setOpen(true)}><i aria-hidden /></button>
          </div>
        </div>
      </header>
      <Menu groups={menu} open={open} close={() => setOpen(false)} opener={toggle} />
    </>
  );
}

/** The phone menu: the bar's three links, then every page. */
function Menu({ groups, open, close, opener }: { groups: Groups; open: boolean; close: () => void; opener: RefObject<HTMLButtonElement | null> }) {
  const root = useRef<HTMLDivElement>(null);
  const latest = useRef(close);
  useEffect(() => { latest.current = close; });
  useEffect(() => {
    if (!open) return;
    const button = opener.current;
    const html = document.documentElement;
    const wide = window.matchMedia('(min-width: 800px)');
    // Everything behind the menu is out of reach while it is open; the header handles its own.
    const behind = document.querySelectorAll('.page, .skip');
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return latest.current();
      if (e.key !== 'Tab') return;
      const stops = root.current?.querySelectorAll<HTMLElement>('a, button');
      const first = stops?.[0], last = stops?.[stops.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
    };
    const resize = () => { if (wide.matches) latest.current(); };
    behind.forEach((el) => el.setAttribute('inert', ''));
    html.style.overflow = 'hidden';
    getLenis()?.stop();
    root.current?.querySelector('button')?.focus({ preventScroll: true });
    window.addEventListener('keydown', key);
    wide.addEventListener('change', resize);
    return () => {
      behind.forEach((el) => el.removeAttribute('inert'));
      html.style.overflow = '';
      getLenis()?.start();
      window.removeEventListener('keydown', key);
      wide.removeEventListener('change', resize);
      button?.focus({ preventScroll: true });
    };
  }, [open, opener]);

  const item = (l: NavLink) => <li key={l.label}><a href={l.href} onClick={close}>{l.label}</a></li>;
  return (
    <div ref={root} id={MENU} role="dialog" aria-modal="true" aria-label="Menu" className={`${css.menu} mobile-only`} data-open={open || undefined} inert={!open}>
      <div className={css.top}>
        <Logo />
        <button type="button" className={css.toggle} data-close aria-label="Close menu" onClick={close}><i aria-hidden /></button>
      </div>
      <nav aria-label="All pages" className={css.panel}>
        <ul className={css.main}>{links.map(item)}</ul>
        {groups.map((g) => (
          <section key={g.title}>
            {g.links.length > 0 && <h2>{g.title}</h2>}
            <ul>{(g.links.length ? g.links : [{ label: g.title, href: g.href ?? '/' }]).map(item)}</ul>
          </section>
        ))}
      </nav>
      <div className={css.foot}><a href="/agent" className={css.cta} onClick={close}>Run an agent</a></div>
    </div>
  );
}
