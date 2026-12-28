'use client';

import { useEffect, useRef, useState } from 'react';
import { DotArt, HalftoneGradient } from '../dot-matrix';
import { hare } from '../dot-matrix/art/hare-rig';
import { FIELD_ROWS, heroField } from './hero-field';
import css from './HeroBand.module.css';

const Still = ({ pitch, className }: { pitch: number; className?: string }) => (
  <div className={`${css.scene} ${className ?? ''}`} data-still style={{ height: FIELD_ROWS * pitch }}>
    <HalftoneGradient size={FIELD_ROWS * pitch} pitch={pitch} />
    <div className={css.art} style={{ bottom: 3 * pitch }}><DotArt rows={hare} pitch={pitch} /></div>
  </div>
);

/** The living hero. With reduced motion or without scripts the hare stands still in the middle of a level field. */
export function HareRun() {
  const [live, setLive] = useState(false), [settled, setSettled] = useState(true);
  const root = useRef<HTMLDivElement>(null), back = useRef<HTMLCanvasElement>(null), front = useRef<HTMLCanvasElement>(null), node = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const query = matchMedia('(prefers-reduced-motion: reduce)'), set = () => setLive(!query.matches);
    set();
    query.addEventListener('change', set);
    return () => query.removeEventListener('change', set);
  }, []);
  useEffect(() => {
    const hero = root.current?.closest('section');
    if (!live || !hero || !back.current || !front.current || !node.current) return;
    setSettled(false);
    const field = heroField(hero, back.current, front.current, node.current, setSettled);
    return () => { field.stop(); setSettled(true); };
  }, [live]);

  return (
    <div ref={root} className={css.field} data-live={live || undefined}>
      <div className={css.sky} aria-hidden><canvas ref={back} /><canvas ref={front} /></div>
      <Still pitch={10} className={css.wide} />
      <Still pitch={5} className={css.narrow} />
      <div ref={node} className={css.callout} data-on={settled || undefined}>
        <p><b>HTTP 402 paid</b><small>Receipt signed with ML-DSA-65</small></p>
      </div>
    </div>
  );
}
