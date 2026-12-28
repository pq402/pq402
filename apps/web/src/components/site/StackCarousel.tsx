'use client';
import { useState } from 'react';
import css from './StackCarousel.module.css';

/** Each brand's own artwork, from its site or public repository. x402 is a wordmark, so it carries no text beside it.
 *  Colors are the brands' own: npm asks that its red is never changed. */
const stack = [
  { name: 'Solana', width: 31, height: 27 },
  { name: 'x402', width: 81, height: 31, wordmark: true },
  { name: 'MCP', width: 27, height: 30 },
  { name: 'Qavvi', width: 36, height: 36 },
  { name: 'npm', width: 28, height: 28 },
];

/** Identical sets side by side. The strip moves by exactly one set and starts again, so the loop has no visible join. */
const SETS = 4;

export function StackCarousel() {
  const [held, setHeld] = useState(false);
  return (
    <div className={css.carousel} data-held={held || undefined}>
      <div className={css.window}>
        <div className={css.track}>
          {Array.from({ length: SETS }, (_, set) => (
            <ul key={set} className={css.set} aria-hidden={set > 0 || undefined}>
              {stack.map(({ name, width, height, wordmark }) => (
                <li key={name}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={`/brands/${name.toLowerCase()}.svg`} width={width} height={height} alt={wordmark ? name : ''} />
                  {!wordmark && name}
                </li>
              ))}
            </ul>
          ))}
        </div>
      </div>
      <button type="button" className={css.pause} aria-label={held ? 'Play logos' : 'Pause logos'} onClick={() => setHeld(!held)}><span /></button>
    </div>
  );
}
