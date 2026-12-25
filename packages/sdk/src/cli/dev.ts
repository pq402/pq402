import { parseArgs } from "node:util";
import { startSimulator } from "./dev/server.js";
import { CliError, errorText, EXIT, rows, say, type Command } from "./io.js";

const DEFAULT_PORT = "4020";

export const dev: Command = {
  summary: "Run a local simulator, to build and test offline",
  help: `Usage: pq402 dev [--port <n>]

Runs a PQ402 facilitator and a simulated chain on this computer, to build and
test payments offline. Only this computer can reach it. Everything is in memory
and is forgotten when it stops.

Signatures, transaction IDs, fees, replay protection and receipts are real code.
The network, the SOL and the payments are simulated, and every answer and
receipt says "local-sim". There is no consensus, rent, compute limit or other
program, and payments confirm at once.

Options:
  --port <n>  The port on localhost (default: ${DEFAULT_PORT}). 0 picks a free one.

Paths:
  /protected                A sample resource that asks for payment
  /api/v1                   The facilitator, like https://pq402.com/api/v1
  /api/v1/demo/faucet       Free simulated SOL
  /rpc                      The chain's JSON-RPC, with the methods PQ402 uses

To pay your own server, name the simulator:
  pq402 pay http://localhost:3000/report --api http://localhost:${DEFAULT_PORT}/api/v1

Press Ctrl+C to stop it.`,

  async run(args, io) {
    const { values } = parseArgs({ args, options: { port: { type: "string", default: DEFAULT_PORT } } });
    const port = Number(values.port);
    if (!/^\d{1,5}$/.test(values.port) || port > 65_535) {
      throw new CliError(EXIT.usage, "--port must be a number from 0 to 65535");
    }

    // Before anything is printed, so a signal is never missed once the simulator says it is ready.
    const stopped = io.untilStopped();
    const simulator = await startSimulator({ port, log: (line) => say(io.stdout, line) }).catch((error: unknown) => {
      const taken = (error as NodeJS.ErrnoException).code === "EADDRINUSE";
      throw new CliError(EXIT.usage, taken ? `Port ${port} is already in use. Choose another with --port.` : errorText(error));
    });
    const { origin } = simulator;
    say(io.stdout, "PQ402 local simulator: no real network, SOL or value.", "");
    rows(io.stdout, [
      ["sample", `${origin}/protected`],
      ["facilitator", `${origin}/api/v1`],
      ["rpc", `${origin}/rpc`],
    ]);
    say(
      io.stdout,
      "",
      "Pay for the sample from another terminal:",
      `  npx @pq402xyz/sdk pay ${origin}/protected`,
      "",
      "Press Ctrl+C to stop.",
    );
    await stopped;
    await simulator.close();
    return EXIT.ok;
  },
};
