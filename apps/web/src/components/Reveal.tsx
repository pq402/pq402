'use client';
import { useEffect } from 'react';
import css from './Reveal.module.css';

/**
 * Headings marked data-reveal rise into place once. Only those well below the screen are ever hidden,
 * and only by this script, so nothing flashes, replays or goes missing without JavaScript.
 */
export function Reveal() {
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const waiting = [...document.querySelectorAll('[data-reveal]')].filter((el) => el.getBoundingClientRect().top > window.innerHeight * 1.5);
    const observer = new IntersectionObserver((entries) => entries.forEach((e) => {
      // Something already scrolled past, by a jump to an anchor, is shown as well.
      if (!e.isIntersecting && e.boundingClientRect.top > 0) return;
      e.target.classList.replace(css.wait!, css.show!);
      observer.unobserve(e.target);
    }), { rootMargin: '0px' });
    waiting.forEach((el) => { el.classList.add(css.wait!); observer.observe(el); });
    return () => { observer.disconnect(); waiting.forEach((el) => el.classList.remove(css.wait!, css.show!)); };
  }, []);
  return null;
}
