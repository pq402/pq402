import { MAINNET_TOOLS, type Budget, type Payment, type Preset, type ToolName } from './agent-chat-rules';
import { formatSol } from './agent-policy-rules';
import { formatAmount, MAINNET } from './pay-client';

/** Audits an address the visitor typed. */
export const auditPreset = (address: string): Preset => ({ id: `audit-${address}`, label: 'Audit this wallet', name: 'check_wallet', input: { address } });

/** Tasks that need no model. The addresses are the ones /check offers as examples. */
export const PRESETS: Preset[] = [
  // The sample wallet in Solana's own docs.
  { id: 'audit-wallet', label: 'Audit Solana’s sample wallet', name: 'check_wallet', input: { address: 'vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg' } },
  { id: 'read-solana', label: 'Read Solana right now', name: 'read_solana', input: {} },
  { id: 'over-limit', label: 'Audit the token program', name: 'check_wallet', input: { address: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' } },
];
/** Set this budget before running a wallet audit to see the limit refuse it: an audit costs 0.002 test SOL. */
export const LOW_BUDGET: Budget = { cap: 10_000_000, maxPerRequest: 1_000_000 };

type Fields = Record<string, unknown>;
const at = (value: unknown, ...path: string[]): unknown => path.reduce<unknown>((now, key) => (typeof now === 'object' && now !== null ? (now as Fields)[key] : undefined), value);
const count = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString('en-US') : null);

/** What a bought answer says, from its own fields. A field that is missing is left out, never guessed. */
export function describeData(name: ToolName, data: unknown): string {
  const lines: string[] = [];
  if (name === 'check_wallet') {
    const meaning = at(data, 'exposure', 'meaning'), sol = at(data, 'account', 'sol'), grade = at(data, 'exposure', 'grade', 'letter');
    const transactions = count(at(data, 'activity', 'transactions')), capped = at(data, 'activity', 'capped') === true;
    if (typeof meaning === 'string') lines.push(meaning);
    if (typeof sol === 'string') lines.push(`It holds ${sol} SOL on Mainnet.`);
    if (transactions) lines.push(capped ? `It has at least ${transactions} transactions.` : `Its transaction count is ${transactions}.`);
    if (typeof grade === 'string') lines.push(`PQ402 grades its exposure ${grade}.`);
  } else {
    const slot = count(at(data, 'mainnet', 'slot')), epoch = count(at(data, 'mainnet', 'epoch', 'number'));
    const percent = count(at(data, 'mainnet', 'epoch', 'percentComplete')), fee = count(at(data, 'mainnet', 'priorityFees', 'median'));
    const free = at(data, 'mainnet', 'priorityFees', 'zeroSlots'), sampled = at(data, 'mainnet', 'priorityFees', 'sampledSlots');
    // Leads with what a sender can use. A median of zero says the same thing with less in it.
    if (typeof free === 'number' && free > 0 && count(sampled)) lines.push(`In ${count(free)} of ${count(sampled)} recent blocks, a transaction got in without a priority fee.`);
    if (slot && epoch) lines.push(`Mainnet is at slot ${slot}, in epoch ${epoch}${percent ? `, which is ${percent}% complete` : ''}.`);
    if (fee && fee !== '0') lines.push(`Across recent blocks, the median of the lowest priority fee is ${fee} micro-lamports per compute unit.`);
  }
  return lines.join(' ') || 'The answer arrived. Its data is with the payment.';
}

/** The words under a preset task. */
export function describePayment(payment: Payment): string {
  const { call, lamports, state, bought, reason } = payment;
  if (payment.network === 'mainnet') return describeMainnet(payment);
  if (state === 'settled' && bought) return [describeData(call.name, bought.data), `The agent paid ${formatSol(lamports)} test SOL for this.`, reason].filter(Boolean).join(' ');
  if (state === 'refused') return `The payment was refused, so nothing was paid. ${reason ?? ''}`.trim();
  return reason ?? 'The task didn’t finish.';
}

/** Real money, so each ending says what is known about it, in the asset the visitor pays with. */
function describeMainnet({ call, asset, amount, state, bought, reason }: Payment): string {
  const cost = asset ? formatAmount(String(amount ?? MAINNET_TOOLS[call.name].price[asset]), asset, MAINNET) : null;
  const payment = cost ? `The payment of ${cost}` : 'The payment';
  if (state === 'settled') return [bought ? describeData(call.name, bought.data) : 'The data didn’t arrive.', `The agent paid${cost ? ` ${cost}` : ''} for this.`, reason].filter(Boolean).join(' ');
  if (state === 'refused') return reason && /nothing (new )?was (signed or )?paid/i.test(reason) ? reason : `${payment} didn’t go ahead, so nothing was paid. ${reason ?? ''}`.trim();
  if (state === 'failed') return `${payment} failed. ${reason ?? 'Check your wallet’s activity before you try again.'}`;
  // The reason can also say that the money arrived and only the data didn't, so nothing is put before it.
  return reason ? `${reason}${cost ? ` The amount is ${cost}.` : ''}` : `${payment} isn’t confirmed. It may have gone through, so don’t pay for the same thing again.`;
}

/** The data as the model gets it: whole when it fits, then without the general advice, then in words. Always valid JSON. */
export function trimData(name: ToolName, data: unknown, limit: number): unknown {
  const fits = (value: unknown) => (JSON.stringify(value) ?? 'null').length <= limit;
  if (fits(data)) return data;
  const smaller = name === 'check_wallet'
    ? { address: at(data, 'address'), checkedAt: at(data, 'checkedAt'), exposure: at(data, 'exposure'), account: at(data, 'account'), activity: at(data, 'activity'), findings: at(data, 'readiness', 'thisAddress') }
    : { readAt: at(data, 'readAt'), mainnet: at(data, 'mainnet') };
  if (fits(smaller)) return smaller;
  return { summary: describeData(name, data).slice(0, Math.max(0, Math.floor(limit / 2) - 20)) };
}
