import type { Exposure } from './exposure';

/**
 * One letter for how much a wallet has at stake if quantum computers can break Ed25519.
 *
 * It rests on two facts only: is the public key on Mainnet, and how much SOL does it hold? Signing history
 * plays no part. A Solana address is its public key, so a wallet that only receives is exposed all the same.
 */
export type Grade = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';
const SOL = 1_000_000_000;
/** Goes into every exported report. Raise the version whenever a limit below changes. */
export const RUBRIC_REF = { version: 1, url: 'https://pq402.com/check' } as const;

/** From the lowest balance up. Each `from` is in lamports, and the last one that fits decides. */
export const RUBRIC: readonly { grade: Grade; from: number | null; rule: string }[] = [
  { grade: 'A', from: null, rule: 'Mainnet has no record of the address, so the key isn’t public yet' },
  { grade: 'B', from: 0, rule: 'Key public, less than 0.01 SOL' },
  { grade: 'C', from: SOL / 100, rule: 'Key public, 0.01 SOL to less than 1 SOL' },
  { grade: 'D', from: SOL, rule: 'Key public, 1 SOL to less than 10 SOL' },
  { grade: 'E', from: 10 * SOL, rule: 'Key public, 10 SOL to less than 100 SOL' },
  { grade: 'F', from: 100 * SOL, rule: 'Key public, 100 SOL or more' },
];

/** Null when there is nothing to grade: programs, token accounts, program-controlled addresses and unread balances. */
export function gradeOf({ verdict, chain }: Pick<Exposure, 'verdict' | 'chain'>): Grade | null {
  if (verdict === 'unused') return 'A';
  if (verdict !== 'exposed' || !chain) return null;
  return [...RUBRIC].reverse().find((step) => step.from !== null && chain.lamports >= step.from)!.grade;
}
