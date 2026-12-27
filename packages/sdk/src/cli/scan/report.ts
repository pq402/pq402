import { clean, jsonText } from "../text.js";
import { RULES, type RuleId } from "./rules.js";
import type { Finding, ScanResult } from "./scan.js";

export { scan } from "./scan.js";

export const FORMATS = ["text", "markdown", "json"] as const;
export type Format = (typeof FORMATS)[number];

export const NOTICE =
  "The score only measures findings by these rules. It isn't an audit, and 100 doesn't prove that a project is ready. " +
  "Solana Mainnet doesn't run TransactionV2 yet, and its rules can still change.";
export const MAINNET_NOTICE = "Rules checked against their sources on 26 December 2026.";

const WHEN = { now: "Matters now", activation: "After activation" } as const;
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

function groups(findings: Finding[]): Array<[RuleId, Finding[]]> {
  const map = new Map<RuleId, Finding[]>();
  for (const finding of findings) {
    const group = map.get(finding.rule);
    if (group) group.push(finding);
    else map.set(finding.rule, [finding]);
  }
  return [...map];
}

export const scoreText = ({ score }: ScanResult) => (score === null ? "No Solana code found, so there is no score" : `${score} of 100`);

/** The lines that say what was counted, and what wasn't. */
function facts(result: ScanResult): string[] {
  const { counts, when, skipped } = result;
  const lines = [
    `${plural(result.scanned, "file")} scanned. Findings: ${counts.high} high, ${counts.medium} medium, ${counts.low} low, ${counts.info} for information.`,
    `${when.now} matter on Mainnet now, and ${when.activation} once Mainnet activates larger transactions or TransactionV2.`,
  ];
  if (result.inTests) lines.push(`${plural(result.inTests, "more finding")} in tests, not counted. The JSON report lists them.`);
  if (result.suppressed) lines.push(`${plural(result.suppressed, "finding")} hidden by pq402-scan-ignore comments.`);
  if (result.unknownRules) lines.push(`${plural(result.unknownRules, "ignore comment")} with a rule that doesn't exist.`);
  if (skipped.bundled) lines.push(`${plural(skipped.bundled, "bundled file")} skipped.`);
  if (!result.complete) {
    lines.push(`Incomplete: ${skipped.large} over the size limit, ${skipped.unreadable} unreadable, or too many files. Findings may be missing.`);
  }
  return lines;
}

function textReport(result: ScanResult): string {
  const lines = [`Solana 3.0 readiness: ${scoreText(result)}`, ...facts(result)];
  for (const [id, findings] of groups(result.findings.filter(({ inTest }) => !inTest))) {
    const rule = RULES[id];
    lines.push("", `${rule.severity.toUpperCase()}  ${rule.title}  [${id}]  ${WHEN[rule.when]}`, `  Why: ${rule.why}`, `  Do:  ${rule.fix}`, `  See: ${rule.link}`);
    const shown = findings.slice(0, 20);
    for (const { file, line, found } of shown) lines.push(`    ${file}:${line}  ${found}`);
    if (findings.length > shown.length) lines.push(`    and ${findings.length - shown.length} more. The JSON report lists all.`);
  }
  lines.push("", NOTICE, MAINNET_NOTICE);
  return `${lines.map(clean).join("\n")}\n`;
}

/** A code span that no file name can end: its fence is longer than any run of backticks inside. */
export function codeSpan(text: string): string {
  const content = clean(text);
  const fence = "`".repeat(Math.max(0, ...(content.match(/`+/g) ?? []).map((run) => run.length)) + 1);
  const space = /^[` ]|[` ]$/.test(content) ? " " : "";
  return `${fence}${space}${content}${space}${fence}`;
}

/** GitHub refuses a job summary over 1 MiB. */
const MARKDOWN_BYTES = 600_000;

function markdownReport(result: ScanResult): string {
  const lines = ["## Solana 3.0 readiness", "", `**${scoreText(result)}**`, "", ...facts(result).map((line) => `- ${line}`)];
  let left = MARKDOWN_BYTES;
  for (const [id, findings] of groups(result.findings.filter(({ inTest }) => !inTest))) {
    const rule = RULES[id];
    lines.push("", `### ${rule.title}`, "", `\`${id}\` · ${rule.severity} · ${WHEN[rule.when].toLowerCase()} · [source](${rule.link})`, "", rule.why, "", `**What to do:** ${rule.fix}`, "");
    let shown = 0;
    for (const { file, line, found } of findings) {
      const item = `- ${codeSpan(`${file}:${line}`)}: ${found}`;
      left -= Buffer.byteLength(item) + 1;
      if (shown === 50 || left < 0) break;
      lines.push(item);
      shown++;
    }
    if (findings.length > shown) lines.push(`- and ${findings.length - shown} more. The JSON report lists all.`);
  }
  lines.push("", `${NOTICE} ${MAINNET_NOTICE}`);
  return `${lines.join("\n")}\n`;
}

function jsonReport(result: ScanResult): string {
  const used = groups(result.findings).map(([id]) => [id, RULES[id]]);
  return `${jsonText({ format: 1, notice: `${NOTICE} ${MAINNET_NOTICE}`, ...result, rules: Object.fromEntries(used) })}\n`;
}

/** The same result always gives the same bytes: no date, no absolute path, and a fixed order. */
export function report(result: ScanResult, format: Format): string {
  if (format === "json") return jsonReport(result);
  return format === "markdown" ? markdownReport(result) : textReport(result);
}

/** Why the scan fails a `--fail-under` limit, or null if it passes. What wasn't read can't pass. */
export function failure(result: ScanResult, limit: number): string | null {
  if (result.score === null) return "No Solana code was found, so nothing was checked";
  if (!result.complete) return "The scan is incomplete, so it can't pass a limit";
  return result.score < limit ? `The score is ${result.score}, under the limit of ${limit}` : null;
}

/** Reads a whole number from 0 to 100, or returns null. */
export const parseLimit = (text: string): number | null => (/^(?:\d{1,2}|100)$/.test(text) ? Number(text) : null);
export const isFormat = (text: string): text is Format => (FORMATS as readonly string[]).includes(text);
