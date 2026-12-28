/** What the server and the pages both know about Solana's temporary test network. */

/**
 * `down` and `ended` both mean that several checks in a row failed. `ended` adds that the network was due to end by then.
 * If it answers again, it is `up` again, whatever the date.
 */
export type TestNetworkState = 'up' | 'down' | 'ended';

/** From https://edgenet.solana.com/info.json on 28 December 2026: created 2026-12-23T15:30:47Z, with a `ttl` of 14 days. */
export const TEST_NETWORK_DUE_TO_END = Date.parse('2027-01-06T15:30:47Z');

export const isTestNetworkState = (value: unknown): value is TestNetworkState => value === 'up' || value === 'down' || value === 'ended';

export const TEST_NETWORK_WORDS = {
  down: { title: 'The Solana test network isn’t answering', text: 'Tools that use test SOL are paused. They start again by themselves when the network answers.' },
  ended: { title: 'The Solana test network has ended', text: 'It was a temporary network, so tools that use test SOL don’t run any more.' },
} as const satisfies Record<Exclude<TestNetworkState, 'up'>, { title: string; text: string }>;
