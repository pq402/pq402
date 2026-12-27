import { compare, readFiles, readMemory, type Files } from "./files.js";
import { checkPackageJson, checkSource, namesSolana, RULES, type RuleId, type Severity, type When } from "./rules.js";

export interface Finding {
  rule: RuleId;
  severity: Severity;
  when: When;
  file: string;
  line: number;
  found: string;
  /** In a test, a story, a fixture or a benchmark. Listed, but not counted in the score. */
  inTest: boolean;
}

export interface ScanResult {
  /** 0 to 100, or null if there is no Solana code to score. */
  score: number | null;
  /** False if a limit was reached or a file couldn't be read, so that findings may be missing. */
  complete: boolean;
  scanned: number;
  skipped: Files["skipped"];
  /** Findings that count, by severity. */
  counts: Record<Severity, number>;
  /** How many of those already matter on Mainnet, and how many only after an activation there. */
  when: Record<When, number>;
  inTests: number;
  suppressed: number;
  unknownRules: number;
  findings: Finding[];
}

const TEST_DIRECTORY = /^(?:tests?|specs?|e2e|fixtures|mocks|bench(?:es|marks)?|__\w+__)$/;
const TEST_FILE = /^tests?\.[cm]?[jt]sx?$|[.-](?:test|spec|e2e|bench|stories|typetest)\.[cm]?[jt]sx?$|(?:^|_)tests?\.rs$|^test_.*\.rs$/;

export function isTestPath(path: string): boolean {
  const parts = path.split("/");
  const name = parts.pop()!;
  return TEST_FILE.test(name) || parts.some((part) => TEST_DIRECTORY.test(part));
}

/** What a rule takes off the score: for the first file, for each further file, and at most. */
const PENALTY: Record<Severity, [first: number, more: number, most: number]> = {
  high: [20, 5, 40],
  medium: [10, 2, 20],
  low: [4, 1, 8],
  info: [0, 0, 0],
};

/** The same findings always give the same score. Counting files, not lines, keeps one repeated line from deciding it. */
export function scoreOf(findings: Finding[]): number {
  const files = new Map<RuleId, Set<string>>();
  for (const { rule, file, inTest } of findings) {
    if (!inTest) files.set(rule, (files.get(rule) ?? new Set()).add(file));
  }
  let score = 100;
  for (const [rule, { size }] of files) {
    const [first, more, most] = PENALTY[RULES[rule].severity];
    score -= Math.min(most, first + more * (size - 1));
  }
  return Math.max(0, score);
}

const RULE_ORDER = Object.keys(RULES);

/** Reads and checks everything under `root`. Runs nothing it finds, and uses no network. */
export const scan = (root: string): ScanResult => check(readFiles(root));

/** The same scan, for files that are in memory: each path from the root, with forward slashes, and its bytes. */
export const scanMemory = (files: Parameters<typeof readMemory>[0]): ScanResult => check(readMemory(files));

function check({ files, skipped, truncated }: Files): ScanResult {
  const directoryOf = (path: string) => path.slice(0, path.lastIndexOf("/") + 1);
  const isManifest = (path: string) => /(?:^|\/)(?:package\.json|Cargo\.toml)$/.test(path);
  const solanaDirectories = files.filter(({ path, text }) => isManifest(path) && namesSolana(text)).map(({ path }) => directoryOf(path));

  const findings: Finding[] = [];
  let suppressed = 0;
  let unknownRules = 0;
  let solana = solanaDirectories.length > 0;
  for (const { path, text } of files) {
    const test = isTestPath(path);
    const result = isManifest(path)
      ? { hits: path.endsWith("package.json") ? checkPackageJson(text, test) : [], suppressed: 0, unknownRules: 0, solana: false }
      : checkSource(text, path.endsWith(".rs") ? "rs" : "js", { solana: solanaDirectories.some((directory) => path.startsWith(directory)), test });
    solana ||= result.solana;
    suppressed += result.suppressed;
    unknownRules += result.unknownRules;
    // One line for each file is enough for a finding that asks for nothing now.
    const seen = new Set<string>();
    for (const hit of result.hits) {
      const { severity, when } = RULES[hit.rule];
      const key = `${hit.rule}:${hit.inTest}`;
      if (severity === "info" && seen.has(key)) continue;
      seen.add(key);
      findings.push({ rule: hit.rule, severity, when, file: path, line: hit.line, found: hit.found, inTest: hit.inTest });
    }
  }

  // A package.json that names @x402/svm says it for every file that imports it.
  const declared = findings.filter(({ rule, file }) => rule === "x402-svm" && isManifest(file)).map(({ file }) => directoryOf(file));
  const kept = findings.filter(({ rule, file }) => rule !== "x402-svm" || isManifest(file) || !declared.some((directory) => file.startsWith(directory)));
  kept.sort((a, b) => RULE_ORDER.indexOf(a.rule) - RULE_ORDER.indexOf(b.rule) || compare(a.file, b.file) || a.line - b.line);

  const counts: ScanResult["counts"] = { high: 0, medium: 0, low: 0, info: 0 };
  const when: ScanResult["when"] = { now: 0, activation: 0 };
  const counted = kept.filter(({ inTest }) => !inTest);
  for (const finding of counted) {
    counts[finding.severity]++;
    if (finding.severity !== "info") when[finding.when]++;
  }
  return {
    score: solana ? scoreOf(kept) : null,
    complete: !truncated && !skipped.large && !skipped.unreadable,
    scanned: files.length,
    skipped,
    counts,
    when,
    inTests: kept.length - counted.length,
    suppressed,
    unknownRules,
    findings: kept,
  };
}
