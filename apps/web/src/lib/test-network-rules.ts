/** What the server and the pages both know about Solana's temporary test network. */

/**
 * `down` and `ended` both mean that several checks in a row failed. `ended` adds that the network was due to end by then.
 * If it answers again, it is `up` again, whatever the date. Solana can extend the network, and then `ended` may only be an outage.
 * So the words for it say what is certain: it isn't available, and when it was due to end.
 */
export type TestNetworkState = 'up' | 'down' | 'ended';

/** From https://edgenet.solana.com/info.json on 28 December 2026: created 2026-12-23T15:30:47Z, with a `ttl` of 14 days. */
export const TEST_NETWORK_DUE_TO_END = Date.parse('2027-01-06T15:30:47Z');

const DUE = `it was due to end on ${new Date(TEST_NETWORK_DUE_TO_END).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}`;

export const isTestNetworkState = (value: unknown): value is TestNetworkState => value === 'up' || value === 'down' || value === 'ended';

export const TEST_NETWORK_WORDS = {
  down: { title: 'The Solana test network isn’t answering', text: 'Tools that use test SOL are paused. They start again by themselves when the network answers.' },
  ended: { title: 'The Solana test network isn’t available', text: `It doesn’t answer, and ${DUE}. Tools that use test SOL start again by themselves if it comes back.` },
} as const satisfies Record<Exclude<TestNetworkState, 'up'>, { title: string; text: string }>;

/** Why a transaction ID couldn't be looked up. With `up`, the server hasn't noticed an outage, or not yet. With `offline`, it couldn't be asked either. */
export const LOOKUP_WORDS = {
  up: 'The Solana test network didn’t answer. Try again in a moment.',
  down: 'The Solana test network isn’t answering, so transaction IDs can’t be looked up right now. Try again later.',
  ended: `The Solana test network isn’t available, and ${DUE}. Transaction IDs can’t be looked up without it. You can still check a receipt in the Receipt Verifier, or paste a transaction’s bytes in the Transaction Inspector.`,
  offline: 'The test network and PQ402 couldn’t be reached. Check your connection and try again.',
} as const satisfies Record<TestNetworkState | 'offline', string>;

/** Above the live feed, whose button is off. `listed` is whether test payments are in it. */
export function feedNotice(state: TestNetworkState, listed: boolean): string {
  if (state === 'up') return '';
  return state === 'ended'
    ? `The test network isn’t available, and ${DUE}. No new test payments can be made.${listed ? ' Its payments below settled while it was running. They can’t be looked up without it.' : ''}`
    : `The test network isn’t answering, so test payments are paused.${listed ? ' Its payments below can’t be looked up right now.' : ''}`;
}
