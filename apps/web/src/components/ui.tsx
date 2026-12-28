import { site } from '@/config/site';
import css from './ui.module.css';

/** The PQ402 mark. The viewBox trims most of the margin of the 1024px original. */
export function Mark({ className = '' }: { className?: string }) {
  return (
    <svg viewBox="212 212 600 600" aria-hidden className={className} fill="none">
      <path fill="currentColor" fillRule="evenodd" clipRule="evenodd" d="M392 257H632a95 95 0 0 1 95 95V540a95 95 0 0 1-95 95H406V750a17 17 0 0 1-17 17H314a17 17 0 0 1-17-17V352a95 95 0 0 1 95-95ZM452.5 351.5a48 48 0 0 0-48 48V492.5a48 48 0 0 0 48 48H570a48 48 0 0 0 48-48V399.5a48 48 0 0 0-48-48Z" />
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
  children.split(/(ML-DSA(?:-\d+)?|ML-KEM-\d+|SIMD-\d+|quantum-safe|post-quantum|@pq402xyz\/sdk)/i).map((part, i) => (i % 2 ? <span key={i} className={css.unbroken}>{part}</span> : part));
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
