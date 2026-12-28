import css from './StackCarousel.module.css';

/** What PQ402 runs on or works with. None of them is a partner, and the label above says no more than "Works with".
 *  Each brand's own artwork, from its site or public repository. x402 is a wordmark, so it carries no text beside it.
 *  Colors are the brands' own: npm asks that its red is never changed. */
const stack = [
  { name: 'Solana', width: 31, height: 27 },
  { name: 'x402', width: 70, height: 27, wordmark: true },
  { name: 'MCP', width: 27, height: 30 },
  { name: 'Qavvi', width: 32, height: 29 },
  { name: 'USDC', width: 28, height: 28 },
  { name: 'Claude', width: 28, height: 28 },
  { name: 'Phantom', width: 28, height: 28 },
  { name: 'Solflare', width: 28, height: 28 },
  { name: 'Next.js', width: 28, height: 28 },
  { name: 'Hono', width: 23, height: 30 },
  { name: 'Express', width: 36, height: 26 },
  { name: 'npm', width: 26, height: 26 },
  { name: 'GitHub', width: 28, height: 28 },
  { name: 'Rust', width: 30, height: 30 },
];

/** Identical sets side by side. The strip moves by exactly one set and starts again, so the loop has no visible join. */
const SETS = 2;

export function StackCarousel() {
  return (
    <div className={css.carousel}>
      <div className={css.window}>
        <div className={css.track}>
          {Array.from({ length: SETS }, (_, set) => (
            <ul key={set} className={css.set} aria-hidden={set > 0 || undefined}>
              {stack.map(({ name, width, height, wordmark }) => (
                <li key={name}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={`/brands/${name.toLowerCase().replace('.', '')}.svg`} width={width} height={height} alt={wordmark ? name : ''} />
                  {!wordmark && name}
                </li>
              ))}
            </ul>
          ))}
        </div>
      </div>
    </div>
  );
}
