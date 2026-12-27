import { version } from "../../package.json";
import { audit } from "./audit.js";
import { check } from "./check.js";
import { dev } from "./dev.js";
import { CliError, errorText, EXIT, say, type Command, type Io } from "./io.js";
import { keygen } from "./keygen.js";
import { pay } from "./pay.js";
import { scan } from "./scan.js";
import { status } from "./status.js";
import { verify } from "./verify.js";

const COMMANDS = new Map<string, Command>(Object.entries({ keygen, check, audit, pay, verify, scan, status, dev }));

export const HELP = `Usage: pq402 <command> [options]

Quantum-safe Solana payments over HTTP 402. Beta and not audited. Payments run
on Solana Edgenet, a temporary test network whose SOL has no value, or offline
in the simulator that pq402 dev runs.

Commands:
${[...COMMANDS].map(([name, { summary }]) => `  ${name.padEnd(8)}${summary}`).join("\n")}

Options:
  --help     Show this help, or the help of a command
  --version  Show the version

Exit codes:
  0  Success
  1  The check failed, a score is under its limit, or a server gave an error or no answer
  2  Wrong usage, or a file or input that can't be used
  3  Valid receipt signature, but an unknown signer
  4  Not paid: refused or failed before the payment was sent
  5  Payment sent, but not proven or not followed by a good answer

Documentation: https://github.com/pq402/pq402`;

/** Runs one command and returns the exit code. */
export async function run(argv: string[], io: Io): Promise<number> {
  const [name = "--help", ...args] = argv;
  if (name === "--help" || name === "-h") {
    io.stdout(`${HELP}\n`);
    return argv.length ? EXIT.ok : EXIT.usage;
  }
  if (name === "--version") {
    io.stdout(`${version}\n`);
    return EXIT.ok;
  }
  const command = COMMANDS.get(name);
  if (!command) {
    say(io.stderr, `pq402: unknown command ${name}. Run pq402 --help.`);
    return EXIT.usage;
  }
  if (args.includes("--help") || args.includes("-h")) {
    io.stdout(`${command.help}\n`);
    return EXIT.ok;
  }
  try {
    return await command.run(args, io);
  } catch (error) {
    const badArguments = String((error as { code?: unknown }).code).startsWith("ERR_PARSE_ARGS");
    say(io.stderr, `pq402 ${name}: ${errorText(error)}`);
    if (badArguments) say(io.stderr, `Run pq402 ${name} --help.`);
    if (error instanceof CliError) return error.exitCode;
    return badArguments ? EXIT.usage : EXIT.failed;
  }
}
