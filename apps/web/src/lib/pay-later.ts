import { after } from 'next/server';

/** Runs once the answer is sent, and keeps a serverless instance alive until then. Outside a request it runs now. It never fails its caller. */
export async function later(work: () => Promise<unknown>, what: string): Promise<void> {
  // The cause could name an RPC server or a seller's address, so it stays out of the log.
  const run = async () => { try { await work(); } catch { console.warn(`[pq402] ${what} failed. It can be done again.`); } };
  try { after(run); } catch { await run(); }
}
