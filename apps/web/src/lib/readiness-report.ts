import type { ReadinessReport, ReadinessRule, Severity } from './readiness-types';

/** At most this many findings are sent and stored. The rest are only counted. */
export const MAX_FINDINGS = 100;
const ORDER: Severity[] = ['high', 'medium', 'low', 'info'];

/** What `pq402 scan --format json` writes, as far as it is used here. */
export interface EngineReport {
  score: number | null;
  complete: boolean;
  scanned: number;
  counts: Record<Severity, number>;
  when: { now: number; activation: number };
  inTests: number;
  suppressed: number;
  findings: Array<{ rule: string; severity: Severity; file: string; line: number; found: string; inTest: boolean }>;
  rules: Record<string, ReadinessRule>;
}

/** The line on github.com. Every part of the path is encoded, because a repository can name its files as it likes. */
export const lineUrl = (repo: string, commitSha: string, file: string, line: number) =>
  `https://github.com/${repo}/blob/${commitSha}/${file.split('/').map(encodeURIComponent).join('/')}#L${line}`;

/** Turns the engine's own JSON into what the page and the API show. Nothing in it is judged again. The baseline script uses it too. */
export function toReport(scan: EngineReport, { repo, commitSha, scannedAt, engine }: Pick<ReadinessReport, 'repo' | 'commitSha' | 'scannedAt' | 'engine'>): ReadinessReport {
  // The engine's order holds within a severity, because the sort is stable.
  const counted = scan.findings.filter(({ inTest }) => !inTest).sort((a, b) => ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity));
  const shown = counted.slice(0, MAX_FINDINGS);
  const used = [...new Set(shown.map(({ rule }) => rule))];
  return {
    repo, commitSha, scannedAt, engine,
    score: scan.score,
    summary: {
      complete: scan.complete, filesScanned: scan.scanned, ...scan.counts, now: scan.when.now, activation: scan.when.activation,
      inTests: scan.inTests, suppressed: scan.suppressed, notShown: counted.length - shown.length,
    },
    findings: shown.map(({ rule, severity, file, line, found }) => ({ rule, severity, file, line, found, url: lineUrl(repo, commitSha, file, line) })),
    rules: Object.fromEntries(used.map((id) => { const { title, severity, when, why, fix, link } = scan.rules[id]!; return [id, { title, severity, when, why, fix, link }]; })),
  };
}
