import { writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { CliError, errorText, EXIT, say, type Command } from "./io.js";

export const scan: Command = {
  summary: "Look for code that Solana 3.0 will break",
  help: `Usage: pq402 scan [path] [--format text|markdown|json] [--output <file>]
                  [--fail-under <score>]

Reads TypeScript, JavaScript and Rust code for things that don't work with
Solana's larger transactions, TransactionV2 or ML-DSA-44 wallets: 1,232-byte
limits, 64-byte signatures, Ed25519-only checks, and more. Each finding has a
file, a line and what to do.

Works offline. It never runs the code, and doesn't follow symbolic links.
Without a path, it scans the current directory.

The score, 0 to 100, only measures findings by these rules. It isn't an audit,
and 100 doesn't prove that a project is ready. Solana Mainnet doesn't run
TransactionV2 yet.

To hide a finding, write this at the end of its line, or alone above it:
  // pq402-scan-ignore <rule>

Options:
  --format <name>       text (default), markdown or json
  --output <file>       Write the report to a file instead
  --fail-under <score>  Exit with 1 if the score is lower, if the scan is
                        incomplete, or if there is no Solana code

Exits with 0 when the scan is done, whatever the score, unless --fail-under
says otherwise, and with 2 if there is nothing to read.`,

  async run(args, io) {
    // Loaded here, so that no other command reads the rules.
    const { failure, isFormat, parseLimit, report, scan: scanPath } = await import("./scan/report.js");
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: { format: { type: "string", default: "text" }, output: { type: "string" }, "fail-under": { type: "string" } },
    });
    const { format, output, "fail-under": under } = values;
    if (positionals.length > 1) throw new CliError(EXIT.usage, "Give one path");
    if (!isFormat(format)) throw new CliError(EXIT.usage, "--format must be text, markdown or json");
    const limit = under === undefined ? undefined : parseLimit(under);
    if (limit === null) throw new CliError(EXIT.usage, "--fail-under must be a whole number from 0 to 100");

    let result;
    try {
      result = scanPath(positionals[0] ?? ".");
    } catch (error) {
      throw new CliError(EXIT.usage, errorText(error));
    }
    if (!result.scanned) throw new CliError(EXIT.usage, "There are no files to scan there");

    const text = report(result, format);
    if (output === undefined) io.stdout(text);
    else {
      try {
        await writeFile(output, text);
      } catch (error) {
        throw new CliError(EXIT.usage, errorText(error));
      }
    }
    const problem = limit === undefined ? null : failure(result, limit);
    if (problem) say(io.stderr, `pq402 scan: ${problem}.`);
    return problem ? EXIT.failed : EXIT.ok;
  },
};
