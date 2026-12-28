'use client';
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { home } from '@/content/home-copy';
import { GITHUB, type NavGroup } from '@/content/site-map';
import { icons } from '../social-icons';
import { Mark, Wordmark } from '../ui';
import band from './band.module.css';
import css from './FloatingNav.module.css';

const { nav } = home;
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const cta = `${band.button} ${band.accent} ${css.cta}`;

const Logo = () => <a href="/" className={css.logo} aria-label={nav.home}><span><Mark /></span><Wordmark /></a>;

export function FloatingNav({ groups, stars, slot }: { groups: NavGroup[]; stars: number | null; slot?: ReactNode }) {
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
            <ul>{groups.map((g) => (g.href ? <li key={g.title}><a href={g.href} className={css.item}>{g.title}</a></li> : <Group key={g.title} {...g} />))}</ul>
          </nav>
          <div className={css.actions}>
            {slot}
            <a href={nav.cta.href} className={cta}>{nav.cta.label}</a>
            <button ref={toggle} type="button" className={`${css.toggle} mobile-only`} aria-label={nav.open} aria-expanded={open} aria-controls="menu" onClick={() => setOpen(true)}><i aria-hidden /></button>
          </div>
        </div>
      </header>
      <Drawer groups={groups} stars={stars} open={open} close={() => setOpen(false)} opener={toggle} />
    </>
  );
}

/** One dropdown. Opens on hover, click or keyboard, and closes on Escape or when focus leaves. */
function Group({ title, links }: NavGroup) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const id = `nav-${title.toLowerCase()}`;
  useEffect(() => {
    if (!open) return;
    // On the window, so that Escape also closes a menu that a mouse opened. Focus returns only if it was inside.
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (button.current?.parentElement?.contains(document.activeElement)) button.current.focus();
      setOpen(false);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [open]);
  return (
    <li
      className={css.group}
      data-open={open || undefined}
      onPointerEnter={(e) => { if (e.pointerType === 'mouse') setOpen(true); }}
      onPointerLeave={(e) => { if (e.pointerType === 'mouse') setOpen(false); }}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}
    >
      {/* A mouse has already opened it by hovering, so only touch and keyboard toggle here. */}
      <button ref={button} type="button" className={css.item} aria-expanded={open} aria-controls={id} onClick={(e) => { if (e.detail === 0 || (e.nativeEvent as PointerEvent).pointerType !== 'mouse') setOpen(!open); }}>
        {title}<svg viewBox="0 0 10 6" aria-hidden><path d="m1 1 4 4 4-4" /></svg>
      </button>
      <div id={id} className={css.drop} inert={!open}>
        <ul data-wide={links.length > 6 || undefined}>{links.map((l) => <li key={l.label}><a href={l.href} onClick={() => setOpen(false)}>{l.label}</a></li>)}</ul>
      </div>
    </li>
  );
}

function Drawer({ groups, stars, open, close, opener }: { groups: NavGroup[]; stars: number | null; open: boolean; close: () => void; opener: RefObject<HTMLButtonElement | null> }) {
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
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') latest.current(); };
    const resize = () => { if (wide.matches) latest.current(); };
    behind.forEach((el) => el.setAttribute('inert', ''));
    html.style.overflow = 'hidden';
    root.current?.querySelector('button')?.focus({ preventScroll: true });
    window.addEventListener('keydown', key);
    wide.addEventListener('change', resize);
    return () => {
      behind.forEach((el) => el.removeAttribute('inert'));
      html.style.overflow = '';
      window.removeEventListener('keydown', key);
      wide.removeEventListener('change', resize);
      button?.focus({ preventScroll: true });
    };
  }, [open, opener]);

  return (
    <div ref={root} id="menu" role="dialog" aria-modal="true" aria-label="Menu" className={`${css.drawer} mobile-only`} data-open={open || undefined} inert={!open}>
      <div className={css.top}>
        <Logo />
        <button type="button" className={css.toggle} data-close aria-label={nav.close} onClick={close}><i aria-hidden /></button>
      </div>
      <nav aria-label="All pages" className={css.panel} data-lenis-prevent>
        {groups.map((g) => (
          <section key={g.title}>
            {g.links.length > 0 && <h2>{g.title}</h2>}
            <ul>{(g.links.length ? g.links : [{ label: g.title, href: g.href ?? '/' }]).map((l) => <li key={l.label}><a href={l.href} onClick={close}>{l.label}</a></li>)}</ul>
          </section>
        ))}
        <a href={GITHUB} className={css.github} onClick={close}>
          <svg viewBox="0 0 16 16" aria-hidden fillRule="evenodd"><path d={icons.github} /></svg>
          <span>{nav.github}</span>
          {stars !== null && <span className={css.stars}><span aria-hidden>★ {compact.format(stars)}</span><span className="sr-only">, {stars} stars</span></span>}
        </a>
      </nav>
      <div className={css.foot}><a href={nav.cta.href} className={`${band.button} ${band.accent} ${css.action}`} onClick={close}>{nav.cta.label}</a></div>
    </div>
  );
}
