import { createHmac } from 'node:crypto';
import sdk from '../../../../packages/sdk/package.json';
import { baseline } from '@/content/readiness';
import { SlidingWindowRateLimiter } from './rate-limit';
import { headCommit, readArchive, ReadinessProblem } from './readiness-github';
import { toReport, type EngineReport } from './readiness-report';
import type { ReadinessReport, ReadinessScanAnswer } from './readiness-types';
import { runEngine } from './readiness-worker';
import { redis, redisConfig } from './redis';

const PREFIX = 'pq402:readiness:';
const REPORT_SECONDS = 6 * 3600, LATEST_SECONDS = 30 * 86_400;
/** New scans, which download and read a whole repository. A cached answer doesn't count. */
export const NEW_SCANS = { visitor: { limit: 10, seconds: 600 }, total: { limit: 120, seconds: 3600 } };
/** Each holds a repository in memory. */
const AT_ONCE = 2;

const name = (repo: string) => repo.toLowerCase();
const keys = {
  report: (repo: string, commitSha: string) => `${PREFIX}report:${sdk.version}:${name(repo)}@${commitSha}`,
  latest: (repo: string) => `${PREFIX}latest:${name(repo)}`,
};

/** The store only makes this faster and its limits shared. Without it, every server has its own. */
async function ask(command: string[]): Promise<unknown> {
  try { return await redis(command, 1_500); } catch { return null; }
}
const memory = new Map<string, { until: number; value: string }>();
async function load(key: string): Promise<string | null> {
  if (redisConfig()) { const found = await ask(['GET', key]); return typeof found === 'string' ? found : null; }
  const entry = memory.get(key);
  return entry && entry.until > Date.now() ? entry.value : null;
}
async function save(key: string, value: string, seconds: number): Promise<void> {
  if (redisConfig()) { await ask(['SET', key, value, 'EX', String(seconds)]); return; }
  memory.delete(key);
  memory.set(key, { until: Date.now() + seconds * 1000, value });
  if (memory.size > 200) memory.delete(memory.keys().next().value as string);
}

const limiters = {
  visitor: new SlidingWindowRateLimiter({ limit: NEW_SCANS.visitor.limit, windowMs: NEW_SCANS.visitor.seconds * 1000 }),
  total: new SlidingWindowRateLimiter({ limit: NEW_SCANS.total.limit, windowMs: NEW_SCANS.total.seconds * 1000 }),
};
export function resetReadiness(): void { memory.clear(); limiters.visitor.reset(); limiters.total.reset(); }

export class ReadinessLimit extends ReadinessProblem {
  constructor(readonly retryAfterSeconds: number, code: 'rate_limited' | 'scanner_busy' = 'rate_limited') {
    super(code, 429, code === 'scanner_busy' ? 'Other scans are running. Try again in a moment.' : 'Too many new scans. Repositories that were scanned lately still work.');
  }
}

/** Counts, and sets the end of the window with the first one. Answers with the count and the seconds left. */
export const COUNT_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
return {count, redis.call('TTL', KEYS[1])}`;

async function countNewScan(visitor: string): Promise<void> {
  const token = redisConfig()?.token;
  // The address itself isn't stored.
  const hashed = token ? createHmac('sha256', token).update(`readiness:${visitor}`).digest('hex').slice(0, 32) : visitor;
  // The visitor's own limit first, so that one visitor can't use up the total with refused requests.
  for (const [kind, id] of [['visitor', hashed], ['total', 'all']] as const) {
    const { limit, seconds } = NEW_SCANS[kind];
    const answer = token ? await ask(['EVAL', COUNT_SCRIPT, '1', `${PREFIX}rate:${kind}:${id}`, String(seconds)]) : null;
    if (Array.isArray(answer) && Number.isInteger(answer[0])) {
      if (answer[0] > limit) throw new ReadinessLimit(Math.max(1, Number(answer[1]) || seconds));
    } else {
      const local = limiters[kind].check(id);
      if (!local.allowed) throw new ReadinessLimit(local.retryAfterSeconds);
    }
  }
}

const running = new Map<string, Promise<ReadinessReport>>();

/** Scans the newest commit of a repository's default branch, or answers from the last scan of that commit. */
export async function scanRepo(repo: string, visitor: string): Promise<ReadinessScanAnswer> {
  const commitSha = await headCommit(repo);
  const key = keys.report(repo, commitSha);
  const saved = parse<ReadinessReport>(await load(key));
  if (saved?.commitSha === commitSha && Array.isArray(saved.findings)) {
    // A branch can return to an earlier commit. The badge follows it.
    await saveLatest(repo, saved);
    return { ...saved, cached: true };
  }
  const same = running.get(key);
  if (same) return { ...(await same), cached: true };
  if (running.size >= AT_ONCE) throw new ReadinessLimit(5, 'scanner_busy');
  const scan = (async () => {
    await countNewScan(visitor);
    return scanCommit(repo, commitSha);
  })();
  running.set(key, scan);
  try {
    const report = await scan;
    const text = JSON.stringify(report);
    // File names can be long, and the store has a size limit.
    if (text.length < 500_000) await save(key, text, REPORT_SECONDS);
    await saveLatest(repo, report);
    return { ...report, cached: false };
  } finally {
    running.delete(key);
  }
}

/** The engine of `pq402 scan`, on one commit's files in memory. */
export async function scanCommit(repo: string, commitSha: string): Promise<ReadinessReport> {
  const files = await readArchive(repo, commitSha);
  const scannedAt = new Date().toISOString();
  const result = JSON.parse(await runEngine(files)) as EngineReport;
  if (!result.scanned) throw new ReadinessProblem('nothing_to_scan', 422, 'There is no TypeScript, JavaScript or Rust code in this repository.');
  return toReport(result, { repo, commitSha, scannedAt, engine: sdk.version });
}

export interface Latest { score: number | null; scannedAt: string }
const saveLatest = (repo: string, { score, scannedAt }: Latest) => save(keys.latest(repo), JSON.stringify({ score, scannedAt } satisfies Latest), LATEST_SECONDS);
const parse = <T>(text: string | null): T | null => { try { return text === null ? null : (JSON.parse(text) as T); } catch { return null; } };

/** The newest score that is known, from a live scan or the checked-in index. It never starts a scan. */
export async function latestScore(repo: string): Promise<Latest | null> {
  const listed = baseline.reports.find((report) => name(report.repo) === name(repo));
  const saved = parse<Latest>(await load(keys.latest(repo)));
  const live = saved && (saved.score === null || Number.isInteger(saved.score)) && !Number.isNaN(Date.parse(saved.scannedAt)) ? saved : null;
  if (!live || (listed && Date.parse(listed.scannedAt) > Date.parse(live.scannedAt))) return listed ? { score: listed.score, scannedAt: listed.scannedAt } : null;
  return live;
}
