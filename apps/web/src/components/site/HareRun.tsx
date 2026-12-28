'use client';

import { useEffect, useRef, useState } from 'react';
import { DotArt, HalftoneGradient } from '../dot-matrix';
import { hare } from '../dot-matrix/art/hare-rig';
import { FIELD_ROWS, type HeroField, heroField } from './hero-field';
import css from './HeroBand.module.css';

const Still = ({ pitch, className }: { pitch: number; className?: string }) => (
  <div className={`${css.scene} ${className ?? ''}`} data-still style={{ height: FIELD_ROWS * pitch }}>
    <HalftoneGradient size={FIELD_ROWS * pitch} pitch={pitch} />
    <div className={css.art} style={{ bottom: 3 * pitch }}><DotArt rows={hare} pitch={pitch} /></div>
  </div>
);

/** The living hero. With reduced motion or without scripts the hare stands still in the middle of a level field. */
export function HareRun() {
  const [live, setLive] = useState(false), [held, setHeld] = useState(false), [settled, setSettled] = useState(true);
  const root = useRef<HTMLDivElement>(null), back = useRef<HTMLCanvasElement>(null), front = useRef<HTMLCanvasElement>(null), node = useRef<HTMLDivElement>(null), field = useRef<HeroField>(null);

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
    field.current = heroField(hero, back.current, front.current, node.current, setSettled);
    return () => { field.current?.stop(); field.current = null; setSettled(true); };
  }, [live]);

  return (
    <div ref={root} className={css.field} data-live={live || undefined}>
      <div className={css.sky} aria-hidden><canvas ref={back} /><canvas ref={front} /></div>
      <Still pitch={10} className={css.wide} />
      <Still pitch={5} className={css.narrow} />
      <div ref={node} className={css.callout} data-on={settled || undefined}>
        <p><b>TxV2 0x82 settled</b><small>Dual ML-DSA-44, zero Ed25519</small></p>
      </div>
      {live && (
        <button type="button" className={css.pause} aria-label={held ? 'Play animation' : 'Pause animation'} onClick={() => { field.current?.pause(!held); setHeld(!held); }}>
          <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden fill="currentColor"><path d={held ? 'M2.5 1v10l8-5z' : 'M2 1h3v10H2zM7 1h3v10H7z'} /></svg>
        </button>
      )}
    </div>
  );
}
