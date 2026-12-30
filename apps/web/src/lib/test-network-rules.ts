/** What the server and the pages both know about Solana's temporary test network. */

/**
 * `down` and `ended` both mean that several checks in a row failed. `ended` adds that the network was due to end by then.
 * If it answers again, it is `up` again, whatever the date. The words for `ended` say that it is over. If Solana
 * starts another test network, change them and `TEST_NETWORK_DUE_TO_END` first.
 */
export type TestNetworkState = 'up' | 'down' | 'ended';

/** From https://edgenet.solana.com/info.json on 28 December 2026: created 2026-12-23T15:30:47Z, with a `ttl` of 14 days. */
export const TEST_NETWORK_DUE_TO_END = Date.parse('2027-01-06T15:30:47Z');

export const isTestNetworkState = (value: unknown): value is TestNetworkState => value === 'up' || value === 'down' || value === 'ended';

export const TEST_NETWORK_WORDS = {
  down: { title: 'The Solana test network isn’t answering', text: 'Tools that use test SOL are paused. They start again by themselves when the network answers.' },
  ended: { title: 'The Solana test network has ended', text: 'It was a temporary network, so tools that use test SOL don’t run any more.' },
} as const satisfies Record<Exclude<TestNetworkState, 'up'>, { title: string; text: string }>;

/** Why a transaction ID couldn't be looked up. With `up`, the server hasn't noticed an outage, or not yet. With `offline`, it couldn't be asked either. */
export const LOOKUP_WORDS = {
  up: 'The Solana test network didn’t answer. Try again in a moment.',
  down: 'The Solana test network isn’t answering, so transaction IDs can’t be looked up right now. Try again later.',
  ended: 'The Solana test network has ended, so transaction IDs can’t be looked up. You can still check a receipt in the Receipt Verifier, or paste a transaction’s bytes in the Transaction Inspector.',
  offline: 'The test network and PQ402 couldn’t be reached. Check your connection and try again.',
} as const satisfies Record<TestNetworkState | 'offline', string>;

/** Above the live feed, whose button is off. `listed` is whether test payments are in it. */
export function feedNotice(state: TestNetworkState, listed: boolean): string {
  if (state === 'up') return '';
  return state === 'ended'
    ? `The test network has ended, so no new test payments can be made.${listed ? ' Its payments below settled while it was running. They can’t be looked up any more.' : ''}`
    : `The test network isn’t answering, so test payments are paused.${listed ? ' Its payments below can’t be looked up right now.' : ''}`;
}

/** The networks to list. The SDK always names the test network, which can't settle anything once it has ended. During an outage it stays, because it comes back. */
export const offered = (modes: string[], state: TestNetworkState): string[] => (state === 'ended' ? modes.filter((mode) => mode !== 'solana-edgenet-pq') : modes);
