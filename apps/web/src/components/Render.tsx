import css from './Render.module.css';

/* eslint-disable @next/next/no-img-element -- The files are already small WebP at the size shown. */
/** The 3D objects in public/assets/3d. Each has two 800px squares that line up: the object, and the shadow it casts. */
export const renders = ['key', 'receipt', 'chain', 'code', 'vault', 'pens', 'pen'] as const;
export type RenderName = (typeof renders)[number];

/** One object standing free on the page. It is decoration, so screen readers skip it. */
export function Render({ name, size = 'card' }: { name: RenderName; size?: 'card' | 'header' | 'inline' | 'stage' }) {
  return (
    <span className={css.object} data-size={size} aria-hidden>
      {[`${name}-shadow`, name].map((file) => <img key={file} src={`/assets/3d/${file}.webp`} alt="" width={800} height={800} loading="lazy" decoding="async" />)}
    </span>
  );
}
