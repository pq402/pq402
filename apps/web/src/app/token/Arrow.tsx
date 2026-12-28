import css from './official.module.css';

/** Points right for a page on this site, up and out for another site. */
export const Arrow = ({ out }: { out?: boolean }) => (
  <svg viewBox="0 0 16 16" aria-hidden className={css.arrow} data-out={out || undefined}><path d={out ? 'M4 12 12 4M5.5 4H12v6.5' : 'M2.5 8h11M9 3.5 13.5 8 9 12.5'} /></svg>
);
