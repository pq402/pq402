import { formatSol, solanaSnapshot } from './paid-endpoints';

/** The rules on /limits: what a person types, what the SDK gets, and the code that sets the same rules. No SDK import, so the page stays light. */
export type RuleId = 'perPayment' | 'perSeller' | 'perDay' | 'ends' | 'freezeAfter';
/** As typed. Amounts are in test SOL, and `ends` is a time on this device's clock, as `datetime-local` writes it. */
export type Rules = Record<RuleId, string>;
export type RuleValues = { perPayment: bigint; perSeller: bigint; perDay: bigint; expiresAt: string; freezeAfter: number };

/** What the agent buys. The price is the API's own. */
export const ITEM = { name: 'Solana snapshot', path: solanaSnapshot.path, lamports: BigInt(solanaSnapshot.lamports) };
/** Two purchases fit the limit for one seller, and the third doesn't. */
export const DEFAULTS = { perPayment: '0.001', perSeller: '0.002', perDay: '0.005', freezeAfter: '3' } as const;
/** The agent's wallet starts with 1 test SOL, so a refusal is never about its balance. */
const MOST = 100_000_000n;
export const MAX_FREEZE = 5;
/** Later years don't fit the SDK's date format in every time zone. */
export const LAST_END = '2099-12-31T23:59';

const pad = (n: number) => String(n).padStart(2, '0');
export const localTime = (at: Date) => `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
/** Ends in a day, on the full hour. */
export function defaultRules(now = Date.now()): Rules {
  const ends = new Date(now + 86_400_000);
  ends.setMinutes(0, 0, 0);
  return { ...DEFAULTS, ends: localTime(ends) };
}

/** Exact, without a float in between. Null if it isn't an amount. */
export function toLamports(text: string): bigint | null {
  const match = /^(\d{0,6})(?:[.,](\d{0,9}))?$/.exec(text.trim());
  if (!match || !(match[1] || match[2])) return null;
  return BigInt(match[1] || '0') * 1_000_000_000n + BigInt((match[2] ?? '').padEnd(9, '0'));
}

export function readRules(rules: Rules): { values: RuleValues | null; errors: Partial<Record<RuleId, string>> } {
  const errors: Partial<Record<RuleId, string>> = {};
  const amount = (id: 'perPayment' | 'perSeller' | 'perDay') => {
    const lamports = toLamports(rules[id]);
    if (lamports === null || lamports > MOST) errors[id] = `Enter an amount from 0 to ${formatSol(MOST)}.`;
    return lamports ?? 0n;
  };
  const perPayment = amount('perPayment'), perSeller = amount('perSeller'), perDay = amount('perDay');
  const year = /^(\d{4,6})-\d\d-\d\dT\d\d:\d\d/.exec(rules.ends)?.[1], late = Number(year) >= 2100;
  const ends = year && !late ? Date.parse(rules.ends) : NaN;
  if (Number.isNaN(ends)) errors.ends = late ? 'Choose a time before 2100.' : 'Choose a date and a time.';
  const freezeAfter = /^\d$/.test(rules.freezeAfter.trim()) ? Number(rules.freezeAfter) : 0;
  if (freezeAfter < 1 || freezeAfter > MAX_FREEZE) errors.freezeAfter = `Enter a whole number from 1 to ${MAX_FREEZE}.`;
  if (Object.keys(errors).length) return { values: null, errors };
  return { values: { perPayment, perSeller, perDay, expiresAt: new Date(ends).toISOString().replace('.000Z', 'Z'), freezeAfter }, errors };
}

/** The most the agent may pay in all, for as long as the page is open. The rules on the page are always tighter. */
export const BUDGET = 1_000_000_000n;
/** The options on the page and in the code come from this one function, so they can't differ. */
export const policyRules = ({ perDay, perSeller, expiresAt, freezeAfter }: RuleValues) => ({
  test: { perDay: { lamports: perDay }, perSellerPerDay: { lamports: perSeller } }, expiresAt, freezeAfter,
});

/** A part that comes from a rule is an object, so the page can mark it. */
export type CodePart = string | { rule: RuleId; text: string };
const bigint = (value: bigint) => `${String(value).replace(/\B(?=(\d{3})+$)/g, '_')}n`;
export function codeParts(values: RuleValues): CodePart[] {
  const { test, expiresAt, freezeAfter } = policyRules(values);
  return [
    `import {
  createPq402Fetch,
  createSpendingPolicy,
} from "@pq402xyz/sdk/agents";

// Lamports of test SOL
const policy = createSpendingPolicy({
  test: {
    perDay: { lamports: `, { rule: 'perDay', text: bigint(test.perDay.lamports) }, ` },
    perSellerPerDay: { lamports: `, { rule: 'perSeller', text: bigint(test.perSellerPerDay.lamports) }, ` },
  },
  expiresAt: "`, { rule: 'ends', text: expiresAt }, `",
  freezeAfter: `, { rule: 'freezeAfter', text: String(freezeAfter) }, `,
});

export const pay = createPq402Fetch({
  allowedOrigins: ["https://pq402.com"],
  allowedMethods: ["POST"],
  maxPerCall: `, { rule: 'perPayment', text: bigint(values.perPayment) }, `,
  budget: ${bigint(BUDGET)},
  policy,
});

// Yours. Never give these to a model.
export const stop = () => policy.stop();
export const resume = () => policy.resume();`,
  ];
}
export const codeText = (parts: CodePart[]) => parts.map((part) => (typeof part === 'string' ? part : part.text)).join('');
