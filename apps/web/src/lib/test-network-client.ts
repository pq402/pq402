'use client';
import { useSyncExternalStore } from 'react';
import { fetchInTime } from './in-time';
import { isTestNetworkState, type TestNetworkState } from './test-network-rules';

/**
 * The page's copy of what the server knows about the test network, shared by every tool on the page. It starts as `up`, and only
 * the server's own answer changes it: when PQ402 can't be reached, nothing is said about the test network.
 */
export interface TestNetworkView { state: TestNetworkState; /** Whether Mainnet payments work right now, for the notice. */ mainnet: boolean }
const UP: TestNetworkView = { state: 'up', mainnet: false };
/** The view until the server has said something. It is compared by identity: a server that says `up` gives another object. */
export const NOT_ASKED = UP;
const EVERY_MS = 60_000;
/** While it is gone, and for a minute after a tool failed, because the server needs a few checks to be sure. */
const SOON_MS = 10_000;
const WATCH_MS = 60_000;
/** One request that never ends would stop every later one. */
const ANSWER_MS = 20_000;

let view = UP;
let timer: ReturnType<typeof setTimeout> | undefined;
let asking = false;
let watchUntil = 0;
let askedAt = -Infinity;
const listeners = new Set<() => void>();

/** Takes a `/status` answer that was loaded anyway. */
export function readTestNetwork(body: unknown): void {
  const { testNetwork, modes } = (body ?? {}) as { testNetwork?: unknown; modes?: unknown };
  if (!isTestNetworkState(testNetwork)) return;
  const mainnet = Array.isArray(modes) && modes.includes('solana-mainnet-bridge');
  if (view !== NOT_ASKED && view.state === testNetwork && view.mainnet === mainnet) return;
  view = { state: testNetwork, mainnet };
  for (const listener of listeners) listener();
}

/** What the server says right now, or null if it can't be reached. While the network is gone this is a 503, with the same body. */
export async function askTestNetwork(): Promise<TestNetworkState | null> {
  try {
    const body = (await (await fetchInTime('/api/v1/status', { cache: 'no-store' }, ANSWER_MS)).json()) as { testNetwork?: unknown } | null;
    readTestNetwork(body);
    return isTestNetworkState(body?.testNetwork) ? body.testNetwork : 'up';
  } catch { return null; }
}

async function ask(): Promise<void> {
  if (asking) return;
  asking = true;
  clearTimeout(timer);
  askedAt = Date.now();
  await askTestNetwork();
  asking = false;
  plan();
}
const wait = () => (view.state !== 'up' || Date.now() < watchUntil ? SOON_MS : EVERY_MS);
function plan(): void {
  clearTimeout(timer);
  if (listeners.size === 0) return;
  timer = setTimeout(() => { if (document.hidden) plan(); else void ask(); }, wait());
}
const onVisible = () => { if (!document.hidden && Date.now() - askedAt >= wait()) void ask(); };

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    document.addEventListener('visibilitychange', onVisible);
    if (Date.now() - askedAt >= wait()) void ask(); else plan();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', onVisible);
  };
}

/** For a tool whose request just failed. It asks now, and again every few seconds for a minute. */
export function recheckTestNetwork(): void {
  watchUntil = Date.now() + WATCH_MS;
  void ask();
}

export const useTestNetwork = (): TestNetworkView => useSyncExternalStore(subscribe, () => view, () => UP);
