import { access, constants, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { inTime } from "../client/in-time.js";
import { DEFAULT_MAX_LAMPORTS, NETWORK_LOCAL_SIM, paymentRecipients, preparePayment, recoverReceipt, refusalReason, sendPayment } from "../index.js";
import { apiBase, CliError, commonCauses, errorText, EXIT, parseUrl, printJson, rows, say, simulatorHint, solName, type Command, type Io } from "./io.js";
import { jsonText } from "./text.js";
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

A payment is never retried. If its answer or receipt is missing, the facilitator
is asked for the receipt once, and --json then says recovered: true. If the exit
code is 5, the payment was sent and may have gone through: look up the transaction
before paying again.`,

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
      const problem = errorText(error);
      throw new CliError(EXIT.notPaid, `Not paid. ${problem}${simulatorHint(problem, url, api)}`);
    });
    const { terms, transaction, payer } = payment;
    const { payTo, splits } = paymentRecipients(terms);
    const simulated = terms.network === NETWORK_LOCAL_SIM;
    rows(io.stderr, [
      ["paying", `${terms.amount} lamports of ${solName(terms.network)} to ${splits ? splits.map((item) => `${item.payTo} (${item.amount})`).join(", ") : payTo}`],
      ["transaction", transaction],
    ]);

    // From here on the payment may land, whatever the server answers.
    const problems: string[] = [];
    const failed = (error: unknown): undefined => {
      problems.push(errorText(error).replace(/[^.!?]$/, "$&."));
    };
    const sent = await sendPayment(payment, { method, headers, fetch: io.fetch }).catch(failed);
    const response = sent?.response;
    // Asked for before anything is printed, so that the output has it.
    const found = sent && !sent.receiptProblem ? null : await recoverReceipt(payment, { fetch: io.fetch }).catch(() => null);
    const recovered = found?.receipt ?? null;
    const receipt = recovered ?? sent?.receipt ?? null;
    const valid = recovered !== null || sent?.receiptProblem === null;
    const signedBy = simulated ? "local simulator" : "facilitator";
    rows(io.stderr, [
      ...(sent ? [["response", `HTTP ${sent.response.status}`], ["receipt", sent.receiptProblem ?? `valid, signed by the ${signedBy} for this payment`]] as [string, string][] : []),
      ...(recovered ? [["receipt", `recovered from the ${signedBy}, and valid for this payment`]] as [string, string][] : []),
      ...(simulated ? [["note", "simulated: no real network, SOL or value"]] as [string, string][] : []),
    ]);
    if (receipt && values.receipt !== undefined) await writeFile(values.receipt, `${JSON.stringify(receipt, null, 2)}\n`, { flag: "wx" }).catch(failed);
    // Nothing else would keep it. Standard output is only for the seller's answer.
    else if (recovered && !values.json) io.stderr(`${jsonText(recovered)}\n`);

    const refused = response?.status === 402;
    // What was paid for may be long, or a stream. Any other answer must not keep the result from the user.
    const shown = response && (response.ok ? response : inTime(response));
    if (values.json) {
      printJson(io, {
        url: url.href,
        status: response?.status ?? null,
        payment: { transaction, payer, payTo, ...(splits && { splits }), amount: terms.amount, network: terms.network },
        receiptValid: valid,
        recovered: recovered !== null,
        receipt,
        body: (await shown?.text().catch(failed)) ?? null,
      });
    } else if (shown && !refused) await printBody(shown, io).catch(failed);
    // Left open, it would keep the program running.
    else void shown?.body?.cancel().catch(() => undefined);

    if (response && refused) {
      const reason = refusalReason(response);
      problems.push(`The server refused the payment: ${reason}.${recovered ? "" : commonCauses(reason, terms.network, (splits ?? [terms]).map((item) => item.amount))}`);
    } else if (sent?.receiptProblem) problems.push(recovered ? "The server's answer had no receipt that proves this payment." : "The receipt doesn't prove this payment.");
    else if (response && response.status >= 400) problems.push("The payment settled, but the request failed.");
    if (problems.length === 0) return EXIT.ok;
    const problem = problems.join(" ");
    throw new CliError(
      EXIT.maybePaid,
      recovered
        ? `${problem} The payment ${simulated ? "was simulated and settled" : "went through"}, so don't pay again. If the seller owes you something, its receipt is the proof. Transaction ${transaction}.`
        : simulated
          ? `${problem} The payment was simulated, so no real money moved. Transaction ${transaction}.`
          : `${problem} You may have paid. Look up transaction ${transaction} before paying again.`,
    );
  },
};
