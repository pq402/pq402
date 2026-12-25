import { site } from '@/config/site';
import css from './ui.module.css';

/** Official PQ402 mark. The viewBox trims the empty margin of the 256px original. */
export function Mark({ className = '' }: { className?: string }) {
  return (
    <svg viewBox="12 12 232 232" aria-hidden className={className} fill="none">
      <path fill="currentColor" fillRule="evenodd" clipRule="evenodd" d="M118.5 12.0L224.5 73.0L226.5 106.0L189.5 129.0L180.5 129.0L156.5 113.0L193.5 90.0L121.5 47.0L115.5 48.0L67.5 77.0L114.5 106.0L114.5 140.0L31.5 92.0L30.5 64.0Z M138.5 121.0L226.5 174.0L226.5 210.0L203.5 199.0L129.5 244.0L29.5 184.0L29.5 152.0L67.5 130.0L95.5 148.0L62.5 169.0L126.5 207.0L134.5 207.0L177.5 181.0L138.5 156.0Z" />
    </svg>
  );
}
export const Wordmark = ({ className = '' }: { className?: string }) => <span className={`${css.wordmark} ${className}`}>{site.name}</span>;

export function Button({ href, children, className = '', quiet }: { href: string; children: string; className?: string; quiet?: boolean }) {
  return (
    <a href={href} className={`${css.button} ${quiet ? css.quiet : ''} ${className}`}>
      <span className={css.roll}><span>{children}</span><span aria-hidden>{children}</span></span>
    </a>
  );
}
/** Keeps names such as ML-DSA-44 and quantum-safe on one line: browsers break after a hyphen. */
export const Unbroken = ({ children }: { children: string }) =>
  children.split(/(ML-DSA-\d+|SIMD-\d+|quantum-safe|post-quantum|@pq402xyz\/sdk)/i).map((part, i) => (i % 2 ? <span key={i} className={css.unbroken}>{part}</span> : part));
/** A shell command on one line. It scrolls inside its row if the screen is too narrow. */
export const Command = ({ children }: { children: string }) => (
  <code className={css.command}><i aria-hidden>$</i><span>{children}</span></code>
);
export const Eyebrow = ({ children, className = '' }: { children: string; className?: string }) => <p className={`${css.eyebrow} ${className}`}><span>{children}</span></p>;

export function Heading({ eyebrow, title, id }: { eyebrow: string; title: string; id?: string }) {
  return <div data-reveal className={css.heading}><Eyebrow>{eyebrow}</Eyebrow><h2 id={id} className="headline"><Unbroken>{title}</Unbroken></h2></div>;
}
export const Chevron = ({ className = '' }: { className?: string }) => (
  <svg viewBox="0 0 16 16" aria-hidden className={`${css.chevron} ${className}`}><circle cx="8" cy="8" r="7.5" /><path d="M6.8 5.4 9.4 8l-2.6 2.6" /></svg>
);
export const Plus = ({ open, className = '' }: { open?: boolean; className?: string }) => (
  <svg viewBox="0 0 32 32" aria-hidden className={`${css.plus} ${className}`} data-open={open || undefined}>
    <path d="M0 16H32" /><path className={css.bar} d="M16 0V32" /><rect x="13" y="13" width="6" height="6" rx="1.5" />
  </svg>
);
/** Neutral diagram icons drawn for this project. */
const icons = ['M5 27 16 6l11 21ZM16 6v21', 'M16 4a12 12 0 1 0 .01 0M16 10a6 6 0 1 0 .01 0', 'M6 6h20v20H6ZM16 6v20M6 16h20', 'M6 9h20M6 16h20M6 23h20M11 5v22M21 5v22', 'M16 5v22M7 10l18 12M25 10 7 22', 'M12 8 5 16l7 8M20 8l7 8-7 8'];
export const Icon = ({ index }: { index: number }) => (
  <span className={css.icon}><svg viewBox="0 0 32 32" aria-hidden><path d={icons[index % icons.length]} /></svg></span>
);
