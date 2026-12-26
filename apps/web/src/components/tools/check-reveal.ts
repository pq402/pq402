import { getLenis } from '@/lib/scroll';

/** On a phone the report sits below the form. Focus stays put, apart from closing the on-screen keyboard. */
export function reveal(target: HTMLElement | null, inputId: string) {
  if (!window.matchMedia('(max-width: 799px)').matches) return;
  if (window.matchMedia('(pointer: coarse)').matches && document.activeElement?.id === inputId) (document.activeElement as HTMLElement).blur();
  requestAnimationFrame(() => {
    if (!target) return;
    // Lenis only runs when motion is allowed. Both use the scroll margin from the stylesheet.
    const lenis = getLenis();
    if (lenis) lenis.scrollTo(target);
    else target.scrollIntoView({ block: 'start' });
  });
}
