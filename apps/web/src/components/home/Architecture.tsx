'use client';
import { useEffect, useRef, useState } from 'react';
import { site } from '@/config/site';
import { useReducedMotion } from '@/lib/media';
import { useProgress } from '@/lib/scroll';
import { Callouts } from '../Diagrams';
import { Button, Heading, Mark, Unbroken } from '../ui';
import { architecture } from './content';
import css from './Architecture.module.css';

/** The vault builds itself when it comes into view. Scrolling on then draws its violet plan over it, from the bottom up. */
export function Architecture() {
  const figure = useRef<HTMLDivElement>(null);
  const drawing = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => { if (entry?.isIntersecting) { setSeen(true); observer.disconnect(); } }, { threshold: 0.25 });
    if (figure.current) observer.observe(figure.current);
    return () => observer.disconnect();
  }, []);
  useProgress(figure, (p) => {
    drawing.current?.style.setProperty('--scan', `${100 - 100 * p}%`);
    drawing.current?.toggleAttribute('data-on', p > 0.75);
  }, 0.12, 0.4);
  return (
    <section aria-label={architecture.eyebrow} id="architecture" className="section grid">
      <div ref={figure} className={css.figure} aria-hidden>
        <Film play={seen} />
        {!reduced && (
          <div ref={drawing} className={css.drawing}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/art/object-line.svg" alt="" loading="lazy" />
            <svg viewBox="0 0 1440 1632" preserveAspectRatio="xMaxYMid slice">
              <g className={css.logo} transform="matrix(.96 -.24 0 1 392 1125)">
                <svg width="58" height="58" y="-52" viewBox="0 0 27 27"><Mark /></svg>
                <text x="72" fontSize="72">{site.name}</text>
              </g>
            </svg>
          </div>
        )}
        {seen && <div className={`${css.notes} desktop-only`}><Callouts /></div>}
      </div>
      <div className={`half ${css.text}`}>
        <Heading eyebrow={architecture.eyebrow} title={architecture.title} />
        <p className={css.body}><Unbroken>{architecture.body}</Unbroken></p>
        <dl className={css.facts}>
          {architecture.facts.map(([term, detail]) => <div key={term}><dt><Unbroken>{term}</Unbroken></dt><dd><Unbroken>{detail}</Unbroken></dd></div>)}
        </dl>
        <Button href={architecture.action.href}>{architecture.action.label}</Button>
      </div>
    </section>
  );
}

/** Plays once, then hands over to a still taken from its own last frame. Fetched only when the reader gets close. */
function Film({ play }: { play: boolean }) {
  const video = useRef<HTMLVideoElement>(null);
  const reduced = useReducedMotion();
  const [near, setNear] = useState(false);
  const [done, setDone] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => { if (entry?.isIntersecting) { setNear(true); observer.disconnect(); } }, { rootMargin: '1200px 0px' });
    if (video.current) observer.observe(video.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const el = video.current;
    if (!el || !play || reduced) return;
    el.play().catch(() => setDone(true));
    // A slow connection gets the picture rather than an empty space.
    const fallback = setTimeout(() => { if (el.currentTime === 0) setDone(true); }, 3000);
    return () => clearTimeout(fallback);
  }, [play, reduced]);
  const still = done || reduced;
  return (
    <>
      <video ref={video} src={near && !reduced ? '/art/object.mp4' : undefined} muted playsInline preload="auto" tabIndex={-1} onEnded={() => setDone(true)} style={{ opacity: still ? 0 : 1 }} />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/art/object-still.jpg" alt="" loading="lazy" style={{ opacity: still ? 1 : 0 }} />
    </>
  );
}
