import * as threads from 'node:worker_threads';
import worker from '@/content/readiness-worker.json';
import { ReadinessProblem } from './readiness-github';

/** A repository can be written to slow a scanner down, so the scan has a thread of its own, which can be stopped. */
export const SCAN_LIMITS = { ms: 20_000, heapMb: 640 };

/** The JSON report of `pq402 scan` for these files. */
export function runEngine(files: ReadonlyArray<readonly [string, Uint8Array | 'large']>): Promise<string> {
  return new Promise((resolve, reject) => {
    const refuse = () => reject(new ReadinessProblem('repo_too_large', 413, 'This repository takes too long to scan here. Run npx @pq402xyz/sdk scan on a clone of it.'));
    // The scan reads text and never runs it. The thread gets none of the server's settings either way.
    const thread = new threads.Worker(worker.source, { eval: true, env: {}, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: SCAN_LIMITS.heapMb } });
    const end = () => { clearTimeout(timer); void thread.terminate(); };
    const timer = setTimeout(() => { refuse(); end(); }, SCAN_LIMITS.ms);
    thread.once('message', (text: string | null) => { if (text === null) refuse(); else resolve(text); end(); });
    thread.once('error', (error: NodeJS.ErrnoException) => { if (error.code === 'ERR_WORKER_OUT_OF_MEMORY') refuse(); else reject(error); end(); });
    thread.once('exit', () => { reject(new Error('The scan stopped early.')); end(); });
    thread.postMessage(files);
  });
}
