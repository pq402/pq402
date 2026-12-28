/** The parts of a click and a link that decide whether this tab goes somewhere else. */
type Click = Pick<MouseEvent, 'button' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>;
type Link = Pick<HTMLAnchorElement, 'href' | 'target' | 'hasAttribute'>;

/** False for a new tab, a download, an email address and a jump within the page. */
export function leavesPage(click: Click, link: Link, here: string): boolean {
  if (click.button !== 0 || click.metaKey || click.ctrlKey || click.shiftKey || click.altKey) return false;
  if ((link.target && !/^_(self|top|parent)$/.test(link.target)) || link.hasAttribute('download')) return false;
  if (!URL.canParse(link.href)) return false;
  const [to, from] = [new URL(link.href), new URL(here)];
  if (!/^https?:$/.test(to.protocol)) return false;
  return !(to.hash && to.origin === from.origin && to.pathname === from.pathname && to.search === from.search);
}

/**
 * Asks before this page goes away, until the function it returns is called. The browser asks by itself on a reload or a closed tab.
 * A link that Next.js follows doesn't load a page, so clicks on links are held here, ahead of every other listener.
 */
export function guardLeaving(mayLeave: () => boolean): () => void {
  const onUnload = (event: BeforeUnloadEvent) => event.preventDefault();
  const onClick = (event: MouseEvent) => {
    const link = (event.target as Element | null)?.closest?.<HTMLAnchorElement>('a[href]');
    if (!link || !leavesPage(event, link, window.location.href)) return;
    // Asked once: the browser mustn't ask again for the same click.
    if (mayLeave()) { stop(); return; }
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const stop = () => { window.removeEventListener('beforeunload', onUnload); window.removeEventListener('click', onClick, { capture: true }); };
  window.addEventListener('beforeunload', onUnload);
  window.addEventListener('click', onClick, { capture: true });
  return stop;
}
