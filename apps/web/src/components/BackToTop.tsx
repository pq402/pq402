'use client';
import { useReducedMotion } from '@/lib/media';
import { getLenis } from '@/lib/scroll';

export function BackToTop({ className }: { className?: string }) {
  const reduced = useReducedMotion();
  const go = () => {
    const lenis = getLenis();
    if (lenis) lenis.scrollTo(0);
    else window.scrollTo({ top: 0, behavior: reduced ? 'instant' : 'smooth' });
    // The next Tab starts at the top as well.
    document.getElementById('content')?.focus({ preventScroll: true });
  };
  return <button type="button" className={className} onClick={go}>Back to top</button>;
}
