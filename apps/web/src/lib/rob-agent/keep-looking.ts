/** After the first 45 seconds the page looks less often, for five minutes more. */
const FOR_MS = 300_000, FIRST_MS = 3_000, MOST_MS = 10_000;

/** Asks until `look` has an end, nobody waits any more or the time is over. Then it's null, which says nothing about the chain. A look that fails is no end. */
export async function keepLooking<T>(look: () => Promise<T | null>, wanted: () => boolean): Promise<T | null> {
  const end = Date.now() + FOR_MS;
  for (let pause = FIRST_MS; ; pause = Math.min(MOST_MS, pause * 1.4)) {
    await new Promise((resolve) => { setTimeout(resolve, pause); });
    if (!wanted()) return null;
    // A computer that slept looks once more before it gives up.
    const last = Date.now() > end, found = await look().catch(() => null);
    if (!wanted()) return null;
    if (found !== null || last) return found;
  }
}
