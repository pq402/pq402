import { access, constants, lstat, writeFile } from "node:fs/promises";
import { dirname, sep } from "node:path";
import { parseArgs } from "node:util";
import { hold } from "../client/hold.js";
import { inTime } from "../client/in-time.js";
import { bytesToBase64, concatBytes, DEFAULT_MAX_LAMPORTS, NETWORK_LOCAL_SIM, NETWORK_MAINNET_BRIDGE, paymentRecipients, preparePayment, readTerms, recoverReceipt, refusalReason, sendPayment, type PaymentRequired } from "../index.js";
import { apiBase, CliError, commonCauses, errorText, EXIT, parseUrl, printJson, rows, say, simulatorHint, solName, type Command, type Io } from "./io.js";
import { jsonText } from "./text.js";
import { readWalletFile } from "./wallet.js";

function parseHeaders(lines: string[]): Headers {
  const headers = new Headers();
  for (const line of lines) {
    const colon = line.indexOf(":");
    try {
      if (colon < 1) throw new TypeError("No name");
      headers.append(line.slice(0, colon), line.slice(colon + 1).trim());
    } catch {
      throw new CliError(EXIT.usage, "A header must look like 'Name: value'");
    }
  }
  return headers;
}

/** Runs before paying, because a receipt that can't be saved would be lost. */
async function assertCanCreate(path: string): Promise<void> {
  if (path === "" || path.endsWith("/") || path.endsWith(sep)) throw new CliError(EXIT.usage, "--receipt must name a file");
  // Not access(), which follows links and so doesn't see one that leads nowhere.
  const exists = await lstat(path).then(() => true, (error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return false;
    throw new CliError(EXIT.usage, errorText(error));
  });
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

/** What a PQ402 checkout can ask for before its price is final, by the `error` of its 402. */
const CHECKOUT_NEEDS = new Map([
  ["customer_required", "details from the buyer"],
  ["fulfillment_key_required", "a key to encrypt what it delivers"],
  ["credit_required", "a signed session for its agent credits"],
  ["qavvi_review_required", "a review by the optional @qavvi/capsules"],
]);

/** The API address or the page of a checkout, and its ID. */
const CHECKOUT_PATH = /^(\/api\/v1)?\/pay\/((?:pl|cs)_[1-9A-HJ-NP-Za-km-z]{16})\/?$/;

/** Why a payment alone can't pay this checkout, or null. The server would refuse it, or this client can't sign it. */
function checkoutProblem({ origin, pathname }: URL, { error, accepts }: PaymentRequired): string | null {
  const id = CHECKOUT_PATH.exec(pathname)?.[2];
  const [offer] = accepts;
  // A checkout makes one offer, or none if an older client could lose real money. Other sellers may use the same codes and fields.
  if (!id || accepts.length > 1 || (offer && offer.extra?.checkoutId !== id)) return null;
  const needs =
    CHECKOUT_NEEDS.get(error ?? "") ??
    // Its terms name the order once it can be paid.
    (offer && offer.extra!.orderDigest === undefined ? "more than a payment" : offer?.network === NETWORK_MAINNET_BRIDGE ? "a payment on Mainnet" : null);
  return needs && `This checkout needs ${needs}, which this command can't send. Pay it in a browser at ${origin}/pay/${id}, or with payCheckout from @pq402xyz/sdk`;
}

/** How to pay a PQ402 checkout, from the address of its page. Null unless this site really answers for it with terms. */
async function pageHint(page: URL, fetchImpl: typeof fetch): Promise<string | null> {
  const [, api, id] = CHECKOUT_PATH.exec(page.pathname) ?? [];
  if (api || !id) return null;
  const endpoint = `${page.origin}/api/v1/pay/${id}`;
  try {
    const answer = await fetchImpl(endpoint, { redirect: "manual", signal: AbortSignal.timeout(10_000) });
    if (answer.status === 402) {
      const required = await readTerms(answer);
      if (!required.resource.url.endsWith(`/api/v1/pay/${id}`)) return null;
      return checkoutProblem(page, required) ?? `This is the page of a PQ402 checkout. To pay it, use its API address: ${endpoint}`;
    }
    void answer.body?.cancel().catch(() => undefined);
  } catch {
    // Then it isn't known to be a checkout.
  }
  return null;
}

/** Stops an endless body. A shorter one may still not fit in one string, because JSON writes some characters as six. */
const MAX_JSON_BODY_BYTES = 256 * 1024 * 1024;
const TOO_LONG = "The answer is too long for --json";

/** The body for --json. Bytes that aren't UTF-8 would be lost in a string. */
async function jsonBody(response: Response): Promise<{ body: string | null; bodyBase64?: string }> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of (response.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > MAX_JSON_BODY_BYTES) throw new Error(TOO_LONG);
    chunks.push(chunk);
  }
  const bytes = concatBytes(...chunks);
  try {
    return { body: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch {
    return { body: null, bodyBase64: bytesToBase64(bytes) };
  }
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
  --json                 Print one JSON object with the body, payment and receipt.
                         A body that isn't UTF-8 is in bodyBase64, and body is null.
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
      const hint = first.ok ? await pageHint(first.redirected ? new URL(first.url) : url, io.fetch) : null;
      if (hint) {
        void first.body?.cancel().catch(() => undefined);
        throw new CliError(EXIT.notPaid, `Not paid. ${hint}`);
      }
      say(io.stderr, `HTTP ${first.status}. No payment was asked for.`);
      if (values.json) printJson(io, { url: url.href, status: first.status, payment: null, ...(await jsonBody(inTime(first))) });
      else await printBody(first, io);
      return first.status < 400 ? EXIT.ok : EXIT.failed;
    }

    const refuseCheckout = async () => {
      // preparePayment refuses a redirect, and names the new address.
      const problem = first.redirected ? null : checkoutProblem(url, await readTerms(hold(first, first.clone())));
      if (problem) throw new Error(problem);
    };
    const payment = await refuseCheckout().then(() => preparePayment(url, first, {
      api,
      signer: wallet?.signer,
      maxLamports: BigInt(values["max-lamports"]),
      fetch: io.fetch,
      onTemporaryWallet: (address, network) =>
        say(io.stderr, `No --key given. Funding a temporary wallet with ${solName(network)}: ${address}`),
    })).catch((error: unknown) => {
      // Left open, it would keep the program running.
      void first.body?.cancel().catch(() => undefined);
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
    const save = async (path: string) => {
      await writeFile(path, `${JSON.stringify(receipt, null, 2)}\n`, { flag: "wx" });
      return true;
    };
    const saved = receipt && values.receipt !== undefined && (await save(values.receipt).catch(failed));
    // Nothing else would keep it. Standard output is only for the seller's answer.
    if (receipt && !saved && !values.json && (recovered || values.receipt !== undefined)) io.stderr(`${jsonText(receipt)}\n`);

    const refused = response?.status === 402;
    // What was paid for may be long, or a stream. Any other answer must not keep the result from the user.
    const shown = response && (response.ok ? response : inTime(response));
    if (values.json) {
      const body = shown && (await jsonBody(shown).catch(failed));
      const output = {
        url: url.href,
        status: response?.status ?? null,
        payment: { transaction, payer, payTo, ...(splits && { splits }), amount: terms.amount, network: terms.network },
        receiptValid: valid,
        recovered: recovered !== null,
        receipt,
        body: null,
      };
      try {
        printJson(io, { ...output, ...body });
      } catch {
        failed(new Error(TOO_LONG));
        printJson(io, output);
      }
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
