'use client';
import { useEffect, useRef, useState, type RefObject } from 'react';
import gsap from 'gsap';
import { cta, socials } from '@/content/home';
import type { NavGroup } from '@/content/site-map';
import { site } from '@/config/site';
import { useIsMobile, useReducedMotion } from '@/lib/media';
import { getLenis, useScroll } from '@/lib/scroll';
import { StarPill } from './GitHubStar';
import { icons } from './social-icons';
import { Button, Mark, Wordmark } from './ui';
import css from './Header.module.css';

const Squares = () => <svg viewBox="0 0 12 12" aria-hidden><rect x="1.1" y="1.1" width="4.3" height="4.3" /><rect x="6.6" y="1.1" width="4.3" height="4.3" /><rect x="6.6" y="6.6" width="4.3" height="4.3" /><rect x="1.1" y="6.6" width="4.3" height="4.3" /></svg>;

export function Header({ groups, stars }: { groups: NavGroup[]; stars: number | null }) {
  const root = useRef<HTMLElement>(null);
  const collapse = useRef<gsap.core.Timeline>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [open, setOpen] = useState(false);
  const reduced = useReducedMotion();
  const mobile = useIsMobile();

  // On phones the bar behind the logo leaves room for the whole of it.
  const shrunk = collapsed && !mobile;

  // Scroll position decides which way this plays, but it runs on time.
  useEffect(() => {
    const ctx = gsap.context(() => {
      collapse.current = gsap.timeline({ paused: true, defaults: { duration: 0.5, ease: 'power1.inOut' } })
        .to('[data-word]', { opacity: 0, yPercent: 70 }, 0)
        .to('[data-mark]', { scale: 0.688, xPercent: 32.3, yPercent: 32.3 }, 0)
        .fromTo('[data-disc]', { scale: 0, opacity: 0 }, { scale: 1, opacity: 1 }, 0)
        .to('[data-nav] > li', { opacity: 0, yPercent: 100, stagger: 0.1 }, 0.1);
    }, root);
    return () => ctx.revert();
  }, []);
  useEffect(() => {
    const t = collapse.current;
    if (!t) return;
    if (reduced) t.pause().progress(shrunk ? 1 : 0);
    else if (shrunk) t.play(); else t.reverse();
  }, [shrunk, reduced]);

  useScroll((scroll) => {
    setCollapsed(scroll > 25);
    // Clear the way once the footer reaches the header. A short page keeps it until then.
    const footer = document.querySelector('[data-footer]');
    setHidden(scroll > 25 && Boolean(footer && footer.getBoundingClientRect().top < window.innerHeight * 0.36));
  });

  const close = () => setOpen(false);
  return (
    <>
      <header ref={root} className={css.header} data-hidden={hidden || undefined} inert={open}>
        <a href="/" className={css.logo} aria-label={`${site.name} home`}>
          <span className={css.markBox}><i data-disc /><span data-mark><Mark /></span></span>
          <span data-word><Wordmark /></span>
        </a>
        <nav aria-label="Main" className={`${css.nav} desktop-only`} inert={collapsed}>
          <ul data-nav>{groups.map((g) => (g.href ? <Plain key={g.title} title={g.title} href={g.href} /> : <Group key={g.title} title={g.title} links={g.links} />))}</ul>
        </nav>
        <div className={css.actions}>
          <StarPill stars={stars} />
          <Button className={css.cta} href={cta.href}>{cta.label}</Button>
          <button ref={toggle} type="button" className={css.toggle} aria-label="Open menu" aria-expanded={open} aria-controls="menu" onClick={() => setOpen(true)}><Squares /></button>
        </div>
      </header>
      <Menu groups={groups} open={open} close={close} reduced={reduced} opener={toggle} />
    </>
  );
}

/** One link, which looks like the dropdowns next to it. */
const Plain = ({ title, href }: { title: string; href: string }) => <li className={`${css.group} ${css.plain}`}><a href={href}><i aria-hidden /><span>{title}</span></a></li>;

/** One dropdown. Opens on hover, click or keyboard, and closes on Escape or when focus leaves. */
function Group({ title, links }: NavGroup) {
  const [open, setOpen] = useState(false);
  const id = `nav-${title.toLowerCase()}`;
  return (
    <li
      className={css.group}
      data-open={open || undefined}
      onPointerEnter={(e) => { if (e.pointerType === 'mouse') setOpen(true); }}
      onPointerLeave={(e) => { if (e.pointerType === 'mouse') setOpen(false); }}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}
      onKeyDown={(e) => { if (e.key === 'Escape') { setOpen(false); e.currentTarget.querySelector('button')?.focus(); } }}
    >
      {/* A mouse has already opened it by hovering, so only touch and keyboard toggle here. */}
      <button type="button" aria-expanded={open} aria-controls={id} onClick={(e) => { if (e.detail === 0 || (e.nativeEvent as PointerEvent).pointerType !== 'mouse') setOpen(!open); }}>
        <i aria-hidden /><span>{title}</span>
      </button>
      <div id={id} className={css.drop} inert={!open}>
        <ul>{links.map((l) => <li key={l.label}><a href={l.href} onClick={() => setOpen(false)}>{l.label}</a></li>)}</ul>
      </div>
    </li>
  );
}

function Menu({ groups, open, close, reduced, opener }: { groups: NavGroup[]; open: boolean; close: () => void; reduced: boolean; opener: RefObject<HTMLButtonElement | null> }) {
  const root = useRef<HTMLDivElement>(null);
  const timeline = useRef<gsap.core.Timeline>(null);
  useEffect(() => {
    const ctx = gsap.context(() => {
      const t = gsap.timeline({ paused: true });
      t.fromTo(root.current, { opacity: 0 }, { opacity: 1, duration: 0.4, ease: 'none' }, 0);
      gsap.utils.toArray<HTMLElement>('[data-item]').forEach((el, i) => t.fromTo(el, { y: 50, opacity: 0 }, { y: 0, opacity: 1, duration: 0.5, ease: 'expo.out' }, 0.1 * i));
      gsap.utils.toArray<HTMLElement>('[data-social]').forEach((el) => t.fromTo(el, { x: -25, opacity: 0 }, { x: 0, opacity: 1, duration: 0.5, ease: 'expo.out' }, '<+0.1'));
      timeline.current = t;
    }, root);
    return () => ctx.revert();
  }, []);
  useEffect(() => {
    const t = timeline.current;
    if (!t) return;
    if (reduced) t.pause().progress(open ? 1 : 0);
    else if (open) t.play(); else t.reverse();
    if (!open) return;
    const button = opener.current;
    getLenis()?.stop();
    // Everything behind the menu is out of reach while it is open; the header handles its own.
    const behind = document.querySelectorAll('.page, .skip');
    behind.forEach((el) => el.setAttribute('inert', ''));
    root.current?.querySelector('button')?.focus({ preventScroll: true });
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('keydown', key);
    return () => {
      behind.forEach((el) => el.removeAttribute('inert'));
      getLenis()?.start();
      window.removeEventListener('keydown', key);
      button?.focus({ preventScroll: true });
    };
  }, [open, reduced]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div ref={root} id="menu" role="dialog" aria-modal="true" aria-label="Menu" className={css.menu} data-open={open || undefined} inert={!open} onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <button type="button" className={css.toggle} aria-label="Close menu" onClick={close}><Squares /></button>
      <div className={css.panel} data-lenis-prevent>
        <ul>
          <li data-item className={css.item}><a href="/" onClick={close}>Home</a></li>
          {groups.map((group) => (
            <li key={group.title} data-item className={css.item}>
              <span>{group.title}</span>
              <ul>{group.links.map((l) => <li key={l.label}><a href={l.href} onClick={close}>{l.label}</a></li>)}</ul>
            </li>
          ))}
          <li data-item className={css.item} data-cta><a href={cta.href} onClick={close}>{cta.label}</a></li>
        </ul>
        {socials.length > 0 && <div className={css.socials}>
          {socials.map((s) => <a key={s.label} href={s.href} data-social aria-label={s.label}><svg viewBox="0 0 16 16" aria-hidden fillRule="evenodd"><path d={icons[s.icon]} /></svg></a>)}
        </div>}
      </div>
    </div>
  );
}
