'use client';
import { useEffect, useRef } from 'react';
import css from './Rule.module.css';

/** Grey rule with a violet copy that draws across once it comes into view. */
export function Rule({ className = '' }: { className?: string }) {
  const root = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const observer = new IntersectionObserver(([e]) => { if (e?.isIntersecting) { el.dataset.drawn = ''; observer.disconnect(); } });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return <span ref={root} aria-hidden className={`${css.rule} ${className}`}><i /></span>;
}
