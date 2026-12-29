/**
 * PQ402's results in Solana's Quantum Readiness Challenges, for /quantum/challenges.
 *
 * Where each figure came from:
 * - Passes, scores and ranks: the challenges' own API, GET /challenges/<n>/state?player=<player>, and GET /challenges/<n>/golf for
 *   the number of entries. Read on 28 December 2026, US Pacific time (29 December, 01:07 UTC). The public profile shows the same figures.
 *   Other people's entries move the ranks, so read them all again before changing `asOf`.
 * - What each challenge asked: its page, in our own words.
 * - 173,169: our first entry to Challenge 4, scored by the same judge on 28 December 2026. It used solana-falcon512 0.2.1.
 * - Program sizes: the bytes of the first build, and of the program at `programs.falcon`, which is the build that scored 95,438.
 * - 370,000: the cost of the challenge's own verifier, as the specification of Challenge 9 gives it.
 */
const SITE = 'https://solana.com/quantum/readiness-challenges';
export const links = { home: SITE, profile: `${SITE}/u/pq402`, boards: `${SITE}/boards`, library: 'https://github.com/blueshift-gg/solana-falcon512', fips205: 'https://csrc.nist.gov/pubs/fips/205/final' };
export const challengeUrl = (id: number) => `${SITE}/challenge/${id}`;

export const asOf = '28 December 2026';
export const player = '9CF5Ew2S4PbB5XP4LvwNip6JZo8xnuuYy2WjaMQZq1A2';

/** `of` is how many entries the board had. `tied` is set where others have the same score, because the board lists those by time. */
type Score = { value: number; unit: 'CU' | 'bytes'; measures: string; rank: number; of: number; tied?: string };
export type Challenge = { id: number; name: string; asked: string; score?: Score };

/** Challenges 1 and 10 have no leaderboard. */
export const challenges: Challenge[] = [
  { id: 1, name: 'Harvest Now, Decrypt Later', asked: 'Send a transaction in Solana’s larger v1 format, which has room for a post-quantum signature.' },
  { id: 2, name: 'First Vector', asked: 'Create a wallet controlled by a Falcon-512 key and send test SOL from it.', score: { value: 167_070, unit: 'CU', measures: 'Whole transaction', rank: 15, of: 37 } },
  { id: 3, name: 'One-Time Vault', asked: 'Write a vault that pays out once, for a signature from a Winternitz key that can sign only once.', score: { value: 29_634, unit: 'CU', measures: 'Payout instruction', rank: 17, of: 32 } },
  { id: 4, name: 'Falcon Gate', asked: 'Write a program that pays out for a valid Falcon-512 signature and refuses the same signature a second time.', score: { value: 95_438, unit: 'CU', measures: 'Transfer instruction', rank: 4, of: 30 } },
  { id: 5, name: 'The Heavy Key', asked: 'Write a program that checks ML-DSA-44 signatures with a public key it has unpacked and stored on-chain.', score: { value: 263_870, unit: 'CU', measures: 'Signature check', rank: 27, of: 29 } },
  { id: 6, name: 'Quantum Swap', asked: 'Swap tokens on an existing exchange program from a wallet that a post-quantum key controls.', score: { value: 56_657, unit: 'CU', measures: 'Whole transaction', rank: 12, of: 28 } },
  { id: 7, name: 'Airlock', asked: 'Move funds out of a multisig whose members use two different post-quantum signature schemes.', score: { value: 2_428, unit: 'bytes', measures: 'Transaction size', rank: 23, of: 28, tied: 'Tied for the best score' } },
  { id: 8, name: 'Crypto Agility', asked: 'Replace one of those signature schemes while the multisig keeps its members and its funds.', score: { value: 1_158_034, unit: 'CU', measures: 'Key change', rank: 16, of: 28 } },
  { id: 9, name: 'SPHINCS+ the Hard Way', asked: 'Write a verifier for SLH-DSA signatures, which are too large for one transaction.', score: { value: 296_297, unit: 'CU', measures: 'Signature check, adjusted to a standard signature', rank: 8, of: 28 } },
  { id: 10, name: 'Q-Day Audit', asked: 'Put a token’s mint and a program’s upgrades under post-quantum keys, then mint with one of them.' },
];

/** Both run on devnet, the test network the challenges use. */
const explorer = (address: string) => ({ address, href: `https://explorer.solana.com/address/${address}?cluster=devnet` });
export const programs = { falcon: explorer('C6E4MbmH3Vhi81fi3DDdK2zFJ4WSRNYmTNHLLE3CPBBm'), slhDsa: explorer('D38jxkkGyi8PxGeBNRhzwGq1aKYQMKJ6XTn5WZQuHjw1') };

/** The library's score in the same challenge, before we wrote our own verifier. */
export const libraryScore = 173_169;
export const scoreOf = (id: number): Score => {
  const score = challenges.find((c) => c.id === id)?.score;
  if (!score) throw new Error(`Challenge ${id} has no score`);
  return score;
};
/** 45, from the two scores. */
export const falconSaving = Math.round((1 - scoreOf(4).value / libraryScore) * 100);

export const number = (value: number) => value.toLocaleString('en-US');
export const place = (rank: number) => `${rank}${rank % 100 > 10 && rank % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][rank % 10] ?? 'th'}`;

/** The four figures at the top of the page. */
export const highlights = {
  eyebrow: asOf,
  title: 'Results at a glance',
  items: [
    { value: String(challenges.length), unit: `of ${challenges.length}`, label: 'Challenges passed', detail: 'All on Solana’s test network' },
    ...([[4, 'Falcon-512 transfer'], [9, 'SLH-DSA signature check']] as const).map(([id, label]) => ({ value: number(scoreOf(id).value), unit: 'CU', label, detail: `${place(scoreOf(id).rank)} of ${scoreOf(id).of} on the leaderboard` })),
    { value: number(scoreOf(7).value), unit: 'B', label: 'Transfer signed with two schemes', detail: scoreOf(7).tied! },
  ],
  note: 'Compute units (CU) measure the work a Solana program does. Lower is better.',
  action: { label: 'See the live results', href: links.profile },
};
