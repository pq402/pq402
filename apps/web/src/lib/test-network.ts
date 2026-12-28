import { createFacilitator, EdgenetRpc, type FacilitatorStatus } from '@pq402xyz/sdk';
import { getFacilitator, paymentStore } from './facilitator';
import { redis, redisConfig } from './redis';
import { TEST_NETWORK_DUE_TO_END, type TestNetworkState } from './test-network-rules';

/**
 * The one place that decides whether Solana's test network can be used. It is asked at most once in ten seconds for each server,
 * and only when someone needs the answer.
 *
 * One failed check changes nothing. The network counts as gone after at least two failed checks here, when the first failure,
 * on any server, is 20 seconds old. One good check brings it back. HTTP 429 is an answer: it only says that PQ402 asked too often,
 * so it never counts as a failure, and it doesn't end an outage either. Only new work may be refused because of this. A payment that
 * was sent keeps its own record, and nothing here decides how it ended.
 */
const CHECK_EVERY_MS = 10_000;
/** While it isn't clear yet, the next check comes sooner. */
const RECHECK_MS = 4_000;
const CONFIRM_MS = 20_000;
const CONFIRM_CHECKS = 2;
const TIMEOUT_MS = 4_000;
/** A chain that adds no slot for this long has stopped, even if its server still says that it is healthy. */
const STALLED_MS = 15_000;
const SECOND_LOOK_MS = 1_000;

/** When the first failure was, for servers that have just started. Any good check removes it. */
const SHARED_KEY = 'pq402:test-network:failing-since';
const SHARED_SECONDS = 86_400;

interface Memory { state: 'up' | 'gone'; failures: number; since: number | null; until: number; checking: Promise<void> | null; slot: { at: number; value: number } | null }
const fresh = (): Memory => ({ state: 'up', failures: 0, since: null, until: 0, checking: null, slot: null });
let memory = fresh();
export const forgetTestNetwork = () => { memory = fresh(); };

/** What the last check found. It asks nobody. */
export const wasGone = () => memory.state === 'gone';

export async function testNetwork(): Promise<TestNetworkState> {
  if (Date.now() >= memory.until) await (memory.checking ??= check(memory).finally(() => { memory.checking = null; }));
  if (memory.state === 'up') return 'up';
  return Date.now() >= TEST_NETWORK_DUE_TO_END ? 'ended' : 'down';
}

async function check(now: Memory): Promise<void> {
  if (await settled(now)) return;
  await failed(now);
  // Another server has known about this for a while. A second look here is enough, so nobody waits for the 20 seconds again.
  if (now.state === 'up' && now.failures < CONFIRM_CHECKS && isOld(now)) {
    await new Promise((resolve) => setTimeout(resolve, SECOND_LOOK_MS));
    if (await settled(now)) return;
    await failed(now);
  }
}

/** Whether this look needs no counting: the network answers, or its server only limits PQ402. */
async function settled(now: Memory): Promise<boolean> {
  const look = await answers(now);
  if (look === 'failing') return false;
  if (look === 'limited' && now.state === 'gone') now.until = Date.now() + CHECK_EVERY_MS;
  else await recovered(now);
  return true;
}

const isOld = ({ since }: Memory) => since !== null && Date.now() - since >= CONFIRM_MS;

async function failed(now: Memory): Promise<void> {
  now.failures += 1;
  now.since ??= Date.now();
  const shared = now.state === 'up' ? await firstFailure(now.since) : null;
  if (shared !== null && shared < now.since) now.since = shared;
  if (now.failures >= CONFIRM_CHECKS && isOld(now)) now.state = 'gone';
  now.until = Date.now() + (now.state === 'gone' ? CHECK_EVERY_MS : RECHECK_MS);
}

async function recovered(now: Memory): Promise<void> {
  now.state = 'up'; now.failures = 0; now.since = null;
  now.until = Date.now() + CHECK_EVERY_MS;
  // Every time, so that a failure that is over never counts towards a later one on another server.
  if (redisConfig()) await redis(['DEL', SHARED_KEY]).catch(() => undefined);
}

/** Null without a shared store, or when it doesn't answer. Then this server decides by itself. */
async function firstFailure(at: number): Promise<number | null> {
  if (!redisConfig()) return null;
  try {
    await redis(['SET', SHARED_KEY, String(at), 'NX', 'EX', String(SHARED_SECONDS)]);
    const value = Number(await redis(['GET', SHARED_KEY]));
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  } catch { return null; }
}

/** Healthy, and still adding slots. */
async function answers(now: Memory): Promise<'ok' | 'limited' | 'failing'> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const { rpc } = getFacilitator();
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Too slow')), TIMEOUT_MS); });
    const [health, slot] = await Promise.race([Promise.all([rpc.getHealth(), rpc.getSlot()]), late]);
    if (health !== 'ok' || !Number.isSafeInteger(slot)) return 'failing';
    if (now.slot?.value !== slot) { now.slot = { at: Date.now(), value: slot }; return 'ok'; }
    return Date.now() - now.slot.at < STALLED_MS ? 'ok' : 'failing';
  } catch (error) { return (error as { code?: unknown } | null)?.code === 429 ? 'limited' : 'failing'; } finally { clearTimeout(timer); }
}

class NoRpc extends EdgenetRpc {
  override async call<T>(): Promise<T> { throw new Error('The test network is gone'); }
}
/**
 * The facilitator's status while the network is gone. It has the keys and says whether Mainnet works, and doesn't wait for the
 * test network, because a Mainnet payment reads this first.
 */
export function statusWithoutTestNetwork(): Promise<FacilitatorStatus> {
  const { keys, rpc, network, payTo, mainnetRpc } = getFacilitator();
  return createFacilitator({ keys, network, payTo, mainnetRpc: mainnetRpc ?? undefined, store: paymentStore(), autoAirdrop: false, rpc: new NoRpc({ url: rpc.url }) }).getStatus();
}
