import { site } from '@/config/site';
import { BADGE_PATH, type ReadinessFinding, type ReadinessReport, type ReadinessRule, type ReadinessScanAnswer } from './readiness-types';

/** Browser side of /readiness. Nothing here reads a repository: the server does, with the engine of `pq402 scan`. */
export const SCAN_COMMAND = 'npx @pq402xyz/sdk scan path/to/repository';
const SCAN_PATH = '/api/v1/readiness/scan';

const SLUG = /^(?:https?:\/\/(?:www\.)?github\.com\/)?([a-z\d](?:[a-z\d-]{0,38}))\/([\w.-]{1,100}?)(?:\.git)?\/?$/i;
/** owner/name from a slug or a link to a repository, or null. The server decides what is valid; this only spares a round trip. */
export function readRepo(input: string): string | null {
  const [, owner, name] = SLUG.exec(input.trim()) ?? [];
  return owner && name && !/^\.+$/.test(name) ? `${owner}/${name}` : null;
}
export const sameRepo = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export const badgeUrl = (repo: string, base = '') => `${base}${BADGE_PATH}?repo=${repo}`;
export const badgeMarkdown = (repo: string) => `[![Solana 3.0 Readiness](${badgeUrl(repo, site.url)})](${site.url}/readiness?repo=${repo})`;

/** Links in a report point at github.com or nowhere. */
export const safeLink = (url: string): string | null => (url.startsWith('https://github.com/') ? url : null);
export const commitUrl = ({ repo, commitSha }: Pick<ReadinessReport, 'repo' | 'commitSha'>) => `https://github.com/${repo}/tree/${commitSha}`;

/** 2026-12-26 20:01 UTC. The same on the server and in every browser. */
export const utc = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;

/** What takes points off. Notes for information don't. */
export const countOf = ({ summary }: ReadinessReport) => summary.high + summary.medium + summary.low;

export type SortKey = 'score' | 'findings' | 'repo';
export type Sort = { key: SortKey; descending: boolean };
/** Best score first. A repository without a score always comes last. */
export const DEFAULT_SORT: Sort = { key: 'score', descending: true };
export const nextSort = (current: Sort, key: SortKey): Sort => (current.key === key ? { key, descending: !current.descending } : { key, descending: key !== 'repo' });

const byName = (a: ReadinessReport, b: ReadinessReport) => (a.repo.toLowerCase() < b.repo.toLowerCase() ? -1 : 1);
export function sortReports(reports: readonly ReadinessReport[], { key, descending }: Sort): ReadinessReport[] {
  const sign = descending ? -1 : 1;
  return [...reports].sort((a, b) => {
    if (key === 'repo') return sign * byName(a, b);
    if (key === 'findings') return sign * (countOf(a) - countOf(b)) || byName(a, b);
    if (a.score === null || b.score === null) return a.score === b.score ? byName(a, b) : a.score === null ? 1 : -1;
    return sign * (a.score - b.score) || byName(a, b);
  });
}

export type RuleGroup = { id: string; rule: ReadinessRule; findings: ReadinessFinding[] };
/** Findings by rule, in the order of the report. */
export function groupFindings({ findings, rules }: ReadinessReport): RuleGroup[] {
  const groups = new Map<string, RuleGroup>();
  for (const finding of findings) {
    const rule = Object.hasOwn(rules, finding.rule) ? rules[finding.rule] : undefined;
    if (!rule) continue;
    const group = groups.get(finding.rule);
    if (group) group.findings.push(finding);
    else groups.set(finding.rule, { id: finding.rule, rule, findings: [finding] });
  }
  return [...groups.values()];
}

export class ScanProblem extends Error {
  constructor(message: string, readonly showCommand = false) { super(message); }
}

const wait = (seconds: unknown) => {
  if (typeof seconds !== 'number' || !(seconds > 0)) return 'in a few minutes';
  return seconds < 90 ? `in ${Math.ceil(seconds)} seconds` : `in ${Math.ceil(seconds / 60)} minutes`;
};
export function scanProblem(answer: { error?: unknown; retryAfterSeconds?: unknown }): ScanProblem {
  switch (answer.error) {
    case 'invalid_repo': case 'invalid_json': case 'body_too_large': return new ScanProblem('Enter a public GitHub repository, such as https://github.com/owner/name.');
    case 'repo_not_found': return new ScanProblem('GitHub has no public repository with that name. Private repositories can only be scanned on your own computer.', true);
    case 'repo_too_large': return new ScanProblem('This repository is too large for the live scanner. Clone it and scan it on your own computer.', true);
    case 'nothing_to_scan': return new ScanProblem('There is no TypeScript, JavaScript or Rust code to scan in this repository.');
    case 'rate_limited': return new ScanProblem(`Too many scans from your network, or in total. Try again ${wait(answer.retryAfterSeconds)}, or scan on your own computer.`, true);
    case 'scanner_busy': return new ScanProblem(`The scanner is busy with other repositories. Try again ${wait(answer.retryAfterSeconds)}.`);
    case 'github_unavailable': return new ScanProblem('GitHub didn’t answer in time. Nothing was scanned. Try again in a moment.');
    default: return new ScanProblem('The scan didn’t finish. Try again in a moment, or scan on your own computer.', true);
  }
}

export async function scanRepo(repo: string): Promise<ReadinessScanAnswer> {
  let response: Response;
  try {
    response = await fetch(SCAN_PATH, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ repo }), signal: AbortSignal.timeout(65_000) });
  } catch { throw new ScanProblem('No answer from the scanner. Check your connection and try again.'); }
  const body = (await response.json().catch(() => ({}))) as ReadinessScanAnswer & { error?: string; retryAfterSeconds?: number };
  if (!response.ok) throw scanProblem(body);
  return body;
}
