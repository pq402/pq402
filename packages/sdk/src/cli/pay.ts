import { access, constants, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { DEFAULT_MAX_LAMPORTS, NETWORK_LOCAL_SIM, paymentRecipients, preparePayment, refusalReason, sendPayment } from "../index.js";
import { apiBase, CliError, errorText, EXIT, parseUrl, printJson, rows, say, solName, type Command, type Io } from "./io.js";
import { readWalletFile } from "./wallet.js";

function parseHeaders(lines: string[]): Headers {
  const headers = new Headers();
  for (const line of lines) {
    const colon = line.indexOf(":");
    try {
      headers.append(line.slice(0, colon), line.slice(colon + 1).trim());
    } catch {
      throw new CliError(EXIT.usage, "A header must look like 'Name: value'");
    }
  }
  return headers;
}

/** Runs before paying, because a receipt that can't be saved would be lost. */
async function assertCanCreate(path: string): Promise<void> {
  const exists = await access(path).then(() => true, () => false);
  if (exists) throw new CliError(EXIT.usage, `${path} already exists. Choose another file with --receipt.`);
  await access(dirname(path), constants.W_OK).catch((error: unknown) => {
    throw new CliError(EXIT.usage, errorText(error));
  });
}

async function printBody(response: Response, io: Io): Promise<void> {
  // Node.js can iterate the body. The DOM types don't say so.
  const body = response.body as unknown as AsyncIterable<Uint8Array> | null;
  if (body) for await (const chunk of body) io.stdout(chunk);
}

export const pay: Command = {
  summary: "Request a URL and pay for it if it asks",
  help: `Usage: pq402 pay <url> [options]

Requests a URL. If the server answers HTTP 402, signs one payment with ML-DSA-44,
sends it, and checks the receipt. Payments settle on Solana Edgenet, a test
network whose SOL has no value, or in the simulator that pq402 dev runs.

The response body goes to standard output and everything else to standard error,
so the output can be piped. A URL that asks for no payment is just fetched.

Options:
  --max-lamports <n>     The most to pay (default: ${DEFAULT_MAX_LAMPORTS}, which is 0.01 SOL)
  --key <file>           Pay from a wallet made by pq402 keygen. Without it, a
                         temporary wallet is funded with free SOL and forgotten.
  --receipt <file>       Save the receipt as JSON. Never overwrites a file.
  -X, --method <method>  HTTP method (default: GET). A payment travels in the
                         request body, so a paid GET is sent as POST.
  -H, --header <header>  Add a request header, 'Name: value'. Can be repeated.
  --json                 Print one JSON object with the body, payment and receipt
  --api <url>            The seller's facilitator (default: https://pq402.com/api/v1).
                         When a server on localhost asks for simulated SOL, the
                         default is /api/v1 on that same server.

A payment is never retried. If the exit code is 5, the payment was sent and may
have gone through: look up the transaction before paying again.`,

  async run(args, io) {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        "max-lamports": { type: "string", default: String(DEFAULT_MAX_LAMPORTS) },
        key: { type: "string" },
        receipt: { type: "string" },
        method: { type: "string", short: "X", default: "GET" },
        header: { type: "string", short: "H", multiple: true, default: [] },
        json: { type: "boolean" },
        api: { type: "string" },
      },
    });
    if (positionals.length !== 1) throw new CliError(EXIT.usage, "Give one URL");
    if (!/^[0-9]{1,20}$/.test(values["max-lamports"])) {
      throw new CliError(EXIT.usage, "--max-lamports must be a whole number");
    }
    const url = parseUrl(positionals[0]!);
    const method = values.method.toUpperCase();
    if (!/^[A-Z]+$/.test(method)) throw new CliError(EXIT.usage, "--method must be an HTTP method");
    const headers = parseHeaders(values.header);
    const api = values.api === undefined ? undefined : apiBase(values.api);
    const wallet = values.key === undefined ? undefined : await readWalletFile(values.key);
    if (values.receipt !== undefined) await assertCanCreate(values.receipt);

    const first = await io.fetch(url, { method, headers });
    if (first.status !== 402) {
      say(io.stderr, `HTTP ${first.status}. No payment was asked for.`);
      if (values.json) printJson(io, { url: url.href, status: first.status, payment: null, body: await first.text() });
      else await printBody(first, io);
      return first.status < 400 ? EXIT.ok : EXIT.failed;
    }

    const payment = await preparePayment(url, first, {
      api,
      signer: wallet?.signer,
      maxLamports: BigInt(values["max-lamports"]),
      fetch: io.fetch,
      onTemporaryWallet: (address, network) =>
        say(io.stderr, `No --key given. Funding a temporary wallet with ${solName(network)}: ${address}`),
    }).catch((error: unknown) => {
      throw new CliError(EXIT.notPaid, `Not paid. ${errorText(error)}`);
    });
    const { terms, transaction, payer } = payment;
    const { payTo, splits } = paymentRecipients(terms);
    const simulated = terms.network === NETWORK_LOCAL_SIM;
    rows(io.stderr, [
      ["paying", `${terms.amount} lamports of ${solName(terms.network)} to ${splits ? splits.map((item) => `${item.payTo} (${item.amount})`).join(", ") : payTo}`],
      ["transaction", transaction],
    ]);

    // From here on the payment may land, whatever the server answers.
    try {
      const { response, receipt, receiptProblem: problem } = await sendPayment(payment, { method, headers, fetch: io.fetch });
      if (receipt && values.receipt !== undefined) {
        await writeFile(values.receipt, `${JSON.stringify(receipt, null, 2)}\n`, { flag: "wx" });
      }
      rows(io.stderr, [
        ["response", `HTTP ${response.status}`],
        ["receipt", problem ?? `valid, signed by the ${simulated ? "local simulator" : "facilitator"} for this payment`],
        ...(simulated ? [["note", "simulated: no real network, SOL or value"] as [string, string]] : []),
      ]);
      const refused = response.status === 402;
      if (values.json) {
        printJson(io, {
          url: url.href,
          status: response.status,
          payment: { transaction, payer, payTo, ...(splits && { splits }), amount: terms.amount, network: terms.network },
          receiptValid: !problem,
          receipt,
          body: await response.text(),
        });
      } else if (!refused) await printBody(response, io);

      if (!problem && response.status < 400) return EXIT.ok;
      if (refused) throw new Error(`The server refused the payment: ${refusalReason(response)}.`);
      throw new Error(problem ? "The receipt doesn't prove this payment." : "The payment settled, but the request failed.");
    } catch (error) {
      throw new CliError(
        EXIT.maybePaid,
        simulated
          ? `${errorText(error)} The payment was simulated, so no real money moved. Transaction ${transaction}.`
          : `${errorText(error)} You may have paid. Look up transaction ${transaction} before paying again.`,
      );
    }
  },
};
