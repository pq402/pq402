/** What a readiness scan says. The page, the API and the checked-in baseline share these. Safe in the browser. */
export type Severity = 'high' | 'medium' | 'low' | 'info';

export interface ReadinessRule {
  title: string;
  severity: Severity;
  /** "now": Mainnet already behaves this way. "activation": it matters once Mainnet runs larger transactions or TransactionV2. */
  when: 'now' | 'activation';
  why: string;
  /** The migration note. */
  fix: string;
  link: string;
}

export interface ReadinessFinding {
  /** A key of `rules`. */
  rule: string;
  severity: Severity;
  file: string;
  line: number;
  /** Fixed text from the rule, never the repository's code. */
  found: string;
  /** The line on github.com, at the commit that was scanned. */
  url: string;
}

export interface ReadinessReport {
  /** owner/name */
  repo: string;
  commitSha: string;
  /** UTC, ISO 8601. */
  scannedAt: string;
  /** The version of @pq402xyz/sdk whose rules were used. */
  engine: string;
  /** 0 to 100, or null if there is no Solana code to score. */
  score: number | null;
  summary: {
    /** False if a file couldn't be read, so that findings may be missing. */
    complete: boolean;
    filesScanned: number;
    /** Findings that count, by severity. Those in tests aren't in here, or in `findings`. */
    high: number; medium: number; low: number; info: number;
    /** High, medium and low ones that matter on Mainnet now, and only after an activation. */
    now: number; activation: number;
    inTests: number;
    suppressed: number;
    /** How many findings `findings` left out. */
    notShown: number;
  };
  /** The most severe first, at most 100. */
  findings: ReadinessFinding[];
  /** The rules that `findings` names. */
  rules: Record<string, ReadinessRule>;
}

/** POST /api/v1/readiness/scan. `cached` is true if this commit was scanned before, by the live scanner. */
export type ReadinessScanAnswer = ReadinessReport & { cached: boolean };

/** `error` of an answer that isn't a report. */
export type ReadinessError =
  | 'invalid_json' | 'invalid_repo' | 'body_too_large' | 'repo_not_found' | 'repo_too_large' | 'nothing_to_scan'
  | 'rate_limited' | 'scanner_busy' | 'github_unavailable';

export const BADGE_PATH = '/api/v1/readiness/badge';
