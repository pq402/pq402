import { useLayoutEffect, useRef, useState } from 'react';

/**
 * False in the HTML from the server, and true once the page can answer. Until then the browser itself would send a form, which
 * reloads the page and empties it. `adopt` runs once, while the fields still hold what somebody typed before the page was ready:
 * whatever it doesn't put into the state is gone after the next render.
 */
export function useReady(adopt: () => void): boolean {
  const [ready, setReady] = useState(false);
  const early = useRef(adopt);
  useLayoutEffect(() => { early.current(); setReady(true); }, []);
  return ready;
}
