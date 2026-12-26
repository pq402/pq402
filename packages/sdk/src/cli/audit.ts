import { parseArgs } from "node:util";
import { isAddress, tooMany, VERDICTS } from "./check.js";
import { apiBase, callApi, CliError, EXIT, printJson, rows, say, type Command } from "./io.js";

const MAX = 25;

/** One address in the answer of `POST /check/batch`. */
interface Row {
  address: string;
  verdict: string;
  grade: string | null;
  lamports: number | null;
}

function isRow(value: unknown): value is Row {
  const { verdict, grade, lamports } = (value ?? {}) as Partial<Row>;
  return (
    VERDICTS.has(verdict as string) &&
    (grade === null || /^[A-F]$/.test(String(grade))) &&
    (lamports === null || (typeof lamports === "number" && Number.isFinite(lamports) && lamports >= 0))
  );
}

const sol = (lamports: number) => (lamports / 1e9).toFixed(9).replace(/\.?0+$/, "");
const isUnread = ({ verdict, lamports }: Row) => verdict === "unconfirmed" || lamports === null;

function table(results: Row[]): string[] {
  const cells = [
    ["ADDRESS", "GRADE", "VERDICT", "SOL"],
    ...results.map(({ address, grade, verdict, lamports }) => [
      address,
      grade ?? "-",
      VERDICTS.get(verdict)![0],
      lamports === null ? "not read" : sol(lamports),
    ]),
  ];
  const widths = [0, 1, 2, 3].map((column) => Math.max(...cells.map((line) => line[column]!.length)));
  return cells.map((line) =>
    line.map((cell, column) => (column === 3 ? cell.padStart(widths[3]!) : cell.padEnd(widths[column]!))).join("  "),
  );
}

export const audit: Command = {
  summary: "Grade up to 25 Mainnet addresses at once",
  help: `Usage: pq402 audit <mainnet-address...> [--json] [--api <url>]

Grades up to ${MAX} Solana Mainnet addresses, A to F: whether each one's Ed25519
public key is public, and how much SOL that key holds. Repeats count once.

The addresses are sent to pq402.com (or to --api), which reads their public
records from a Mainnet server. Never paste a seed phrase or secret key.

Options:
  --json       Print the full answer as JSON
  --api <url>  Use another PQ402 API (default: https://pq402.com/api/v1)

Exits with 0 when every address was read, whatever the grades, and with 1 if
any couldn't be. The rubric is at https://pq402.com/check.`,

  async run(args, io) {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: { json: { type: "boolean" }, api: { type: "string" } },
    });
    const addresses = positionals.map((value) => value.trim());
    if (!addresses.length) throw new CliError(EXIT.usage, "Give at least one Mainnet address");
    // Checked before sending, so a secret pasted by mistake stays on this computer. Not repeated either.
    const wrong = addresses.flatMap((value, i) => (isAddress(value) ? [] : [i + 1]));
    if (wrong.length) {
      throw new CliError(EXIT.usage, `Not a Solana address: argument ${wrong.join(", ")}. Nothing was sent.`);
    }
    if (addresses.length > MAX) {
      throw new CliError(EXIT.usage, `Give up to ${MAX} addresses, not ${addresses.length}. Nothing was sent.`);
    }

    const { status, body } = await callApi(io, `${apiBase(values.api)}/check/batch`, { addresses });
    if (status === 429) throw tooMany(body);
    const { results, checkedAt } = body as { results?: unknown; checkedAt?: unknown };
    const expected = [...new Set(addresses)];
    // A missing, extra or swapped address would let a CI job pass on data it never got.
    const complete =
      status === 200 &&
      Array.isArray(results) &&
      results.length === expected.length &&
      results.every((row, i) => isRow(row) && row.address === expected[i]);
    if (!complete) throw new CliError(EXIT.failed, `The audit failed (HTTP ${status})`);

    const list = results as Row[];
    const unread = list.filter(isUnread).length;
    if (values.json) printJson(io, body);
    else {
      const exposed = list.filter(({ verdict }) => verdict === "exposed");
      const total = sol(exposed.reduce((sum, { lamports }) => sum + (lamports ?? 0), 0));
      const grades = ["A", "B", "C", "D", "E", "F", null].flatMap((grade) => {
        const count = list.filter((row) => row.grade === grade).length;
        return count ? [`${grade ?? "not graded"} ${count}`] : [];
      });
      const repeats = addresses.length - expected.length;
      say(io.stdout, ...table(list), "");
      rows(io.stdout, [
        ["addresses", `${list.length}${repeats ? ` (${repeats} repeated, counted once)` : ""}`],
        ["grades", grades.join(", ")],
        ["exposed keys", String(exposed.length)],
        ["exposed SOL", unread ? `${total} at least, because ${unread} couldn't be read` : total],
        ["checked", String(checkedAt)],
      ]);
    }
    if (unread) say(io.stderr, `pq402 audit: ${unread} of ${list.length} couldn't be read. Try again later.`);
    return unread ? EXIT.failed : EXIT.ok;
  },
};
