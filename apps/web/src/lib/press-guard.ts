/** Longer than a double click. */
export const SETTLE_MS = 700;
/**
 * For a button that turns into another one while a finger is still on it. Presses are ignored until the new label has been there
 * for a moment, so the second half of a double press never does something that the person hadn't read.
 */
export function pressGuard(now: () => number = () => performance.now()) {
  let label: string | undefined, until = -Infinity;
  return {
    /** Call it with the label on every render. The first one is not a change. */
    shows(next: string) { if (label !== undefined && next !== label) until = now() + SETTLE_MS; label = next; },
    /** A press that comes too early starts the wait again. */
    allows() { if (now() >= until) return true; until = now() + SETTLE_MS; return false; },
  };
}
