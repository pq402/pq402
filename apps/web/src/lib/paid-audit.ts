import { base58Decode, isOnCurve } from '@pq402xyz/sdk';
import { isComplete } from './check-cache';
import { lookupExposure } from './check-lookup';
import { parseAddress, type Exposure, type Verdict } from './exposure';
import { formatSol } from './paid-endpoints';
import { BadInput, Unavailable } from './paid';
import { gradeOf, RUBRIC } from './risk-grade';

export function auditInput(value: unknown): string {
  const address = parseAddress(value);
  if (!address) throw new BadInput('invalid_address');
  return address;
}

export async function audit(address: string) {
  const found = await lookupExposure(address, true).catch(() => { throw new Unavailable('mainnet_unavailable'); });
  if ('retryAfterSeconds' in found) throw new Unavailable('lookup_busy', found.retryAfterSeconds);
  if (!isComplete(found)) throw new Unavailable('mainnet_unavailable');
  return auditReport(found);
}

/** On Solana an ordinary address is its Ed25519 public key, so none of these depends on whether it has signed. */
const meanings: Record<Verdict, string> = {
  exposed: 'This address is an Ed25519 public key, and Mainnet already shows it. That is a long-term risk, not a sign of compromise.',
  unused: 'This address is an Ed25519 public key, but Mainnet has no record of it. Its first transaction, sent or received, will publish the key.',
  no_key: 'This address isn’t an Ed25519 public key, so there is no secret key to work out. Only a program can control it.',
  not_wallet: 'This address isn’t an ordinary wallet, so a wallet audit doesn’t apply. If a wallet controls it, audit that wallet instead.',
  unconfirmed: 'Mainnet’s record of this address couldn’t be read.',
};
const KEY_ON_MAINNET: Record<Verdict, boolean | null> = { exposed: true, unused: false, no_key: null, not_wallet: null, unconfirmed: null };

type State = 'ok' | 'attention' | 'info' | 'not_applicable';
type Finding = { id: string; state: State; finding: string };

/** `exposure` must be complete. */
export function auditReport({ address, verdict, chain, checkedAt }: Exposure) {
  const { lamports, kind, history } = chain!;
  const { transactions, capped, signed, read, oldestAt, newestAt } = history!;
  const sol = formatSol(BigInt(lamports));
  const letter = gradeOf({ verdict, chain });
  return {
    address,
    network: 'solana-mainnet',
    access: 'Read-only · No signature',
    checkedAt,
    exposure: {
      status: verdict,
      keyScheme: isOnCurve(base58Decode(address)) ? 'ed25519' : null,
      /** Null when the question doesn't apply. */
      publicKeyOnMainnet: KEY_ON_MAINNET[verdict],
      meaning: meanings[verdict],
      grade: letter && { letter, rule: RUBRIC.find((step) => step.grade === letter)!.rule },
    },
    account: { kind, lamports: String(BigInt(lamports)), sol },
    activity: {
      transactions,
      /** At the cap, the count is a minimum and the first transaction wasn't reached. */
      capped,
      firstSeenAt: capped ? null : oldestAt,
      oldestCountedAt: oldestAt,
      lastSeenAt: newestAt,
      hasSigned: signed,
      transactionsReadForSigning: read,
      note: capped
        ? `Only the newest ${transactions.toLocaleString('en-US')} transactions were counted. The address was first used on or before oldestCountedAt.`
        : transactions === 0 ? 'The RPC server found no transactions for this address.' : 'Every transaction the RPC server has for this address was counted, sent or received.',
    },
    readiness: {
      /** Solana Mainnet accepts only Ed25519 signatures today. */
      mainnetMigrationAvailable: false,
      thisAddress: findings(verdict, lamports, sol, transactions, newestAt),
      generalGuidance: [
        'Mainnet transactions still need an Ed25519 signature. Some programs are testing post-quantum approvals. Be wary of anyone who offers a migration.',
        'List what this address controls. Tokens, stake accounts and program authorities aren’t part of this audit.',
        'Note who pays this address or has it saved. They will need a new address when a migration is possible.',
        'Try an ML-DSA-44 test wallet in your browser. It has no value and doesn’t protect a Mainnet wallet: https://pq402.com/wallet',
      ],
    },
  };
}

function findings(verdict: Verdict, lamports: number, sol: string, transactions: number, newestAt: string | null): Finding[] {
  const wallet = verdict === 'exposed' || verdict === 'unused';
  const key: Finding = {
    id: 'public_key',
    state: verdict === 'exposed' ? 'attention' : verdict === 'unused' ? 'ok' : 'not_applicable',
    finding: verdict === 'exposed' ? 'The Ed25519 public key is on Mainnet, and that can’t be undone.'
      : verdict === 'unused' ? 'The Ed25519 public key isn’t on Mainnet yet. Any use of the address will publish it.'
      : verdict === 'no_key' ? 'There is no Ed25519 key for this address.' : 'This isn’t a wallet, so its key wasn’t assessed.',
  };
  const value: Finding = {
    id: 'sol_at_stake',
    state: !wallet ? 'not_applicable' : verdict === 'exposed' && lamports > 0 ? 'attention' : 'ok',
    finding: !wallet ? `The address holds ${sol} SOL. It isn’t an ordinary wallet, so the balance isn’t graded.`
      : verdict === 'exposed' && lamports > 0 ? `${sol} SOL is held behind an exposed Ed25519 key.` : 'The address holds no SOL.',
  };
  const use: Finding = {
    id: 'last_activity',
    state: 'info',
    finding: newestAt ? `The latest transaction was on ${newestAt.slice(0, 10)}.` : transactions === 0 ? 'No transactions were found.' : 'The time of the latest transaction isn’t recorded.',
  };
  return [key, value, use];
}
