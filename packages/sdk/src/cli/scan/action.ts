/**
 * The entry of .github/actions/solana3-scan. Inputs come as environment variables, so nothing in them
 * reaches a shell. The log gets only fixed text and numbers, because GitHub runs commands it finds there.
 */
import { appendFileSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { failure, isFormat, parseLimit, report, scan, scoreText } from "./report.js";

function main(env: NodeJS.ProcessEnv): string | null {
  const workspace = realpathSync(env.GITHUB_WORKSPACE || ".");
  let root: string;
  try {
    root = realpathSync(resolve(workspace, env.SCAN_PATH || "."));
  } catch {
    return "The path doesn't exist";
  }
  const inside = relative(workspace, root);
  if (inside === ".." || /^\.\.[\\/]/.test(inside) || isAbsolute(inside)) return "The path is outside the workspace";
  const format = env.SCAN_FORMAT || "markdown";
  if (!isFormat(format)) return "format must be text, markdown or json";
  const limit = env.SCAN_FAIL_UNDER ? parseLimit(env.SCAN_FAIL_UNDER) : undefined;
  if (limit === null) return "fail-under must be a whole number from 0 to 100";

  const result = scan(root);
  if (!result.scanned) return "There are no files to scan at that path";
  const findings = result.counts.high + result.counts.medium + result.counts.low;
  const file = join(env.RUNNER_TEMP || workspace, "solana3-scan-report");
  writeFileSync(file, report(result, format));
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, report(result, "markdown"));
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `score=${result.score ?? ""}\nfindings=${findings}\nreport=${file}\n`);
  console.log(`Solana 3.0 readiness: ${scoreText(result)}. ${findings} findings. See the job summary.`);
  return limit === undefined ? null : failure(result, limit);
}

let problem: string | null;
try {
  problem = main(process.env);
} catch {
  problem = "The scan couldn't finish";
}
if (problem) {
  console.log(`::error title=Solana 3.0 readiness::${problem}`);
  process.exitCode = 1;
}
