'use client';
import { useEffect, useRef, useState } from 'react';
import gsap from 'gsap';
import { why } from '@/content/home';
import { site } from '@/config/site';
import { clamp } from '@/lib/math';
import { useIsMobile, useReducedMotion } from '@/lib/media';
import { getScroll, useProgress } from '@/lib/scroll';
import { Accordion } from '../Accordion';
import { Copy } from '../Code';
import { Callouts } from '../Diagrams';
import { Curve, type Seek } from '../Lines';
import { Button, Chevron, Command, Eyebrow, Heading, Mark, Unbroken } from '../ui';
import css from '../Hero.module.css';
import { help, hero } from './content';
import { Text } from './Text';
import own from './Hero.module.css';

const CURVE = 'M0 1H552a78 78 0 0 1 78 78v56a78 78 0 0 0 78 78H1440';

export function Hero() {
  const stage = useRef<HTMLDivElement>(null);
  const line = useRef<HTMLDivElement>(null);
  const curve = useRef<HTMLDivElement>(null);
  const curveLine = useRef<Seek>(null);
  const logo = useRef<SVGGElement>(null);

  // One value drives both the curve and the edge of the drawing, so they cannot separate.
  // The curve meets the bottom of the screen at 0 and the top at 1.
  useProgress(curve, (p) => {
    curveLine.current?.seek(p);
    line.current?.style.setProperty('--scan', `${window.innerHeight * (1 - p)}px`);
  }, 1, 0);
  useProgress(stage, (p) => { logo.current?.toggleAttribute('data-on', p > 0.85); }, 0, 1);

  return (
    <section aria-label="Introduction" className={`grid ${css.hero}`}>
      <div ref={stage} className={css.stage} aria-hidden>
        <div className={css.sticky}>
          <div className={css.picture}><Film /></div>
          <div className={`${css.picture} desktop-only`}><Callouts /></div>
          <div ref={line} className={`${css.picture} ${css.drawing} desktop-only`}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/art/object-line.svg" alt="" />
            <svg viewBox="0 0 1440 1632" preserveAspectRatio="xMaxYMid slice">
              <g ref={logo} className={css.logo} transform="matrix(.96 -.24 0 1 392 1125)">
                <svg width="58" height="58" y="-52" viewBox="0 0 27 27"><Mark /></svg>
                <text x="72" fontSize="72">{site.name}</text>
              </g>
            </svg>
          </div>
        </div>
      </div>
      <div className={`half ${css.content}`}>
        <div className={css.fold}>
          <div className={css.copy}>
            <h1 className={`display ${own.title}`}>{hero.title.map((t) => <span key={t} className={css.clip}><span>{t} </span></span>)}</h1>
            <p className={css.clip}><span><Text>{hero.intro}</Text></span></p>
            <p className={`${css.clip} ${own.note}`}><span><Unbroken>{hero.note}</Unbroken></span></p>
          </div>
          <Button className={`${css.cta} mobile-only`} href={hero.links[0]!.href}>{hero.links[0]!.label}</Button>
          <ul className={css.commands} aria-label="Start from your terminal">
            {hero.commands.map((c) => <li key={c.label}><Command>{c.text}</Command><Copy text={c.text} what={c.label} /></li>)}
          </ul>
          <Links />
        </div>
        <div className={css.partners}>
          {/* Zero-height marker: the scan runs while the curve's top edge crosses the screen. */}
          <div ref={curve} className={css.marker} />
          <Curve ref={curveLine} d={CURVE} width={1440} height={214} className={`${css.curve} desktop-only`} />
          <Eyebrow>{hero.partnersLabel}</Eyebrow>
          <Marquee />
        </div>
        <div className={css.team} id="why-now">
          <div className={`${css.still} mobile-only`} aria-hidden>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/art/object-line.svg" alt="" loading="lazy" />
          </div>
          <Heading {...why} />
          <p><Unbroken>{why.body}</Unbroken></p>
          <Button href={why.action.href}>{why.action.label}</Button>
        </div>
        <div className={css.help} id="who-we-help">
          <Heading {...help} />
          <Accordion items={help.items} />
        </div>
      </div>
    </section>
  );
}

/** Plays once, then hands over to a still taken from its own last frame. */
function Film() {
  const video = useRef<HTMLVideoElement>(null);
  const reduced = useReducedMotion();
  const [done, setDone] = useState(false);
  useEffect(() => {
    const el = video.current;
    if (!el || reduced) return;
    let cancelled = false;
    const begin = () => { if (!cancelled) el.play().catch(() => setDone(true)); };
    const fade = setTimeout(() => { if (el.readyState >= 4) begin(); else el.addEventListener('canplaythrough', begin, { once: true }); }, 600);
    const fallback = setTimeout(() => { if (el.paused && !el.ended) setDone(true); }, 4000);
    return () => { cancelled = true; clearTimeout(fade); clearTimeout(fallback); el.removeEventListener('canplaythrough', begin); };
  }, [reduced]);
  const still = done || reduced;
  return (
    <>
      <video ref={video} src="/art/object.mp4" muted playsInline preload="auto" tabIndex={-1} onEnded={() => setDone(true)} style={{ opacity: still ? 0 : 1 }} />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/art/object-still.jpg" alt="" style={{ opacity: still ? 1 : 0 }} />
    </>
  );
}

function Links() {
  const [active, setActive] = useState(0);
  const [held, setHeld] = useState(false);
  const reduced = useReducedMotion();
  useEffect(() => {
    if (held || reduced) return;
    const timer = setTimeout(() => setActive((i) => (i + 1) % hero.links.length), 4000);
    return () => clearTimeout(timer);
  }, [active, held, reduced]);
  return (
    <div className={css.links} onPointerEnter={() => setHeld(true)} onPointerLeave={() => setHeld(false)} onFocus={() => setHeld(true)} onBlur={() => setHeld(false)}>
      <span className={css.rail} aria-hidden><i style={{ '--step': active / (hero.links.length - 1) } as React.CSSProperties} /></span>
      <ul>
        {hero.links.map((l, i) => (
          <li key={l.label} data-open={i === active || undefined}>
            <a href={l.href} onPointerEnter={() => setActive(i)} onFocus={() => setActive(i)}>
              <span className={`link-type ${css.linkTitle}`}>{l.label}<ChevronState on={i === active} /></span>
              <span className={css.fold2}><span><span>{l.copy}</span></span></span>
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

const ChevronState = ({ on }: { on: boolean }) => <span className={css.chevron} data-on={on || undefined}><Chevron /></span>;

/** Drifts left, faster while the page is moving. Speed is per 60th of a second, so every screen matches. */
function Marquee() {
  const box = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const mobile = useIsMobile();
  useEffect(() => {
    const el = box.current;
    if (!el || reduced) return;
    const rows = [...el.children] as HTMLElement[];
    let visible = false, x = 0, last = getScroll();
    const observer = new IntersectionObserver(([e]) => { visible = Boolean(e?.isIntersecting); });
    observer.observe(el);
    const tick = (_: number, delta: number) => {
      const scroll = getScroll();
      const velocity = (Math.abs(scroll - last) / Math.max(delta, 1)) * (1000 / 60);
      last = scroll;
      if (!visible) return;
      const width = rows[0]?.offsetWidth ?? 0;
      if (!width) return;
      x = (x + 0.1 * (1 + velocity / 5) * clamp(delta, 0, 100)) % width;
      rows.forEach((r) => { r.style.transform = `translate3d(${-x}px,0,0)`; });
    };
    gsap.ticker.add(tick);
    return () => { gsap.ticker.remove(tick); observer.disconnect(); };
  }, [reduced, mobile]);
  return (
    <div ref={box} className={css.marquee}>
      {[0, 1].map((n) => <ul key={n} aria-hidden={n > 0}>{hero.partners.map((p) => <li key={p}>{p}</li>)}</ul>)}
    </div>
  );
}
