// One small, real Mainnet Bridge payment through https://pq402.com, from your own burner wallet.
// Without --send it's a dry run: your Mainnet key signs nothing and no payment is sent.
//
//   PQ402_MAINNET_KEYPAIR="$(cat burner.json)" PQ402_SMOKE_RECIPIENT=<your other wallet> pnpm smoke:mainnet [--send] [--qavvi]
//   pnpm smoke:mainnet --resume <signature>
//
// Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const API = "https://pq402.com/api/v1";
/** This script sells itself nothing: the "resource" it pays for is the settlement itself. */
const RESOURCE = `${API}/settle`;
const PUBLIC_RPC = "https://api.mainnet-beta.solana.com";
const DEFAULT_LAMPORTS = 500_000n; // 0.0005 SOL
const MAX_LAMPORTS = 5_000_000n; // 0.005 SOL
const NOTICE = "Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.";
/** Refusals that leave the payment good, so the same proof can be shown again. */
const TEMPORARY = ["transaction_not_finalized", "mainnet_unavailable", "payment_store_unavailable", "rate_limited"];
const USAGE = `Usage: pnpm smoke:mainnet [--send] [--qavvi] | --resume <signature>

  (nothing)            Dry run. Checks everything, signs nothing with your Mainnet key, sends no payment
  --send               Pays once, with real SOL
  --qavvi              Also with a dry run. First has the optional @qavvi/capsules, a separate project, review the
                       payment. Sends its terms, encrypted for the worker, to qavvi.xyz. If it fails, nothing is signed
  --resume <signature> Finishes a payment that was already sent. Never sends one, and needs no key

  PQ402_MAINNET_KEYPAIR  The burner's secret key: base58, or the JSON array that solana-keygen writes
  PQ402_SMOKE_RECIPIENT  Another Mainnet wallet of yours. The payer can't pay itself
  PQ402_SMOKE_LAMPORTS   Optional. ${DEFAULT_LAMPORTS} by default, ${MAX_LAMPORTS} at most
  PQ402_MAINNET_RPC_URL  Optional. Solana's public server by default`;

/** A problem with a message that is safe to print. `code` 1 means nothing was paid, and 2 means look before you pay again. */
class Stop extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}

/** Ends a dry run just before the wallet would sign. */
class DryRun extends Error {}

const sol = (lamports) => {
  const digits = String(lamports).padStart(10, "0");
  return `${digits.slice(0, -9)}.${digits.slice(-9).replace(/0+$/, "") || "0"} SOL`;
};

function readWallet(sdk, text) {
  if (!text?.trim()) throw new Stop("Set PQ402_MAINNET_KEYPAIR to the burner wallet's secret key.");
  try {
    const value = text.trim();
    let bytes;
    if (value.startsWith("[")) {
      const list = JSON.parse(value);
      if (!list.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) throw new Error();
      bytes = Uint8Array.from(list);
    } else bytes = sdk.base58Decode(value);
    return sdk.mainnetWalletFromSecretKey(bytes);
  } catch {
    // The original error could quote the key.
    throw new Stop("PQ402_MAINNET_KEYPAIR is not a Solana secret key in base58 or as a JSON array.");
  }
}

function readAmount(text) {
  if (!text?.trim()) return DEFAULT_LAMPORTS;
  if (!/^[1-9][0-9]{0,15}$/.test(text.trim())) throw new Stop("PQ402_SMOKE_LAMPORTS must be a positive whole number.");
  const lamports = BigInt(text.trim());
  if (lamports > MAX_LAMPORTS) throw new Stop(`PQ402_SMOKE_LAMPORTS is above this script's hard limit of ${MAX_LAMPORTS} (${sol(MAX_LAMPORTS)}).`);
  return lamports;
}

/** Everything outside this process comes in through the arguments, so tests can replace it. Returns the exit code. */
export async function run({ argv, env, sdk, qavvi, dir, fetch: fetchImpl = fetch, print = console.log, pollMs = 2_000 }) {
  const wait = (times = 1) => new Promise((resolve) => setTimeout(resolve, pollMs * times));
  const file = (signature) => join(dir, `${signature}.json`);
  const save = (record) => {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const path = file(record.signature);
    writeFileSync(`${path}.tmp`, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
  };
  const again = (signature) => `Don't pay again. To finish checking: pnpm smoke:mainnet --resume ${signature}`;

  const makeRpc = () => {
    const own = env.PQ402_MAINNET_RPC_URL?.trim();
    // Its URL may hold a key, so only say whose it is.
    print(`RPC         ${own ? "yours, from PQ402_MAINNET_RPC_URL" : "Solana's public server"}`);
    return new sdk.MainnetRpc({ url: own || PUBLIC_RPC, fetch: fetchImpl, pollMs });
  };
  const checkNetwork = async (rpc) => {
    try {
      await rpc.assertMainnet();
    } catch (error) {
      throw new Stop(/not on Solana Mainnet/.test(error.message) ? error.message : "The Mainnet RPC server didn't answer. Try again, or set PQ402_MAINNET_RPC_URL.");
    }
    print("Network     Solana Mainnet, checked by its genesis hash");
  };
  /** The live key must be the one pinned in the SDK, or its receipts prove nothing. */
  const checkFacilitator = async () => {
    const { body: status } = await sdk.callJson(fetchImpl, `${API}/status`).catch(() => ({ body: {} }));
    const key = sdk.decodeReceiptKey(status.receiptPublicKey);
    if (!key) throw new Stop(`${API}/status didn't answer with a receipt key. Try again later.`);
    if (sdk.receiptKeyFingerprint(key) !== sdk.HOSTED_RECEIPT_KEY) throw new Stop("pq402.com shows another receipt key than the one pinned in this SDK. Nothing was paid.");
    if (!status.modes?.includes(sdk.NETWORK_MAINNET_BRIDGE) || status.replayProtection?.ready === false) {
      throw new Stop("pq402.com can't check Mainnet payments right now. Try again later.");
    }
    print("Facilitator pq402.com, Bridge Mode ready, receipt key matches the pinned one");
    return { key, receiptPublicKey: status.receiptPublicKey };
  };

  /** Settles a finalized payment, checks its receipt and looks for it in the feed. */
  const finish = async (record) => {
    const { signature, payload } = record;
    const { accepted } = payload;
    let { receipt } = record;
    for (let attempt = 1; !receipt; attempt += 1) {
      let result;
      try {
        const answer = await sdk.callJson(fetchImpl, `${API}/settle`, { x402Version: sdk.X402_VERSION, paymentPayload: payload, paymentRequirements: accepted });
        result = answer.body;
      } catch {
        throw new Stop(`The transfer is final, but pq402.com didn't answer. ${again(signature)}`, 2);
      }
      if (result.success === true) {
        if (!result.receipt) throw new Stop(`pq402.com settled the payment without a receipt. ${again(signature)}`, 2);
        receipt = result.receipt;
        save({ ...record, receipt });
      } else {
        // Refusal codes come from outside, so only print one that looks like a code.
        const reason = /^[a-z0-9_]{1,64}$/.test(String(result.errorReason)) ? result.errorReason : "no reason given";
        if (reason === "transaction_replayed") {
          save({ ...record, state: "closed" });
          throw new Stop("Paid, and settled before. Its receipt was in that answer and isn't issued twice. Don't pay again.", 2);
        }
        if (!TEMPORARY.includes(reason)) throw new Stop(`The transfer is final, but pq402.com refused it: ${reason}. Don't pay again.`, 2);
        if (attempt === 5) throw new Stop(`The transfer is final, but pq402.com can't settle it yet: ${reason}. ${again(signature)}`, 2);
        print(`Waiting     pq402.com says ${reason}`);
        await wait(attempt);
      }
    }

    const problem = receiptProblem(receipt, record);
    if (problem) throw new Stop(`Paid, but the receipt doesn't prove it: ${problem}. Don't pay again.`, 2);
    save({ ...record, receipt, state: "settled" });
    print(`\nReceipt     valid ML-DSA-65 signature, checked on this computer against the pinned pq402.com key\n${JSON.stringify(receipt, null, 2)}`);
    print(`Saved       ${file(signature)}\n`);

    for (let look = 0; look < 10; look += 1) {
      if (look > 0) await wait();
      const { body: feed } = await sdk.callJson(fetchImpl, `${API}/feed`).catch(() => ({ body: {} }));
      if (Array.isArray(feed.items) && feed.items.some((item) => item?.id === signature && item.mode === sdk.NETWORK_MAINNET_BRIDGE)) {
        print(`Feed        listed at ${API}/feed`);
        print("\nDone. One real Mainnet Bridge payment, settled and proven.");
        return 0;
      }
    }
    throw new Stop(`The payment settled and its receipt is valid, but it isn't in ${API}/feed. The feed holds the last 25 settlements. Don't pay again.`, 2);
  };

  const receiptProblem = (receipt, { signature, payer, payload, qavvi: review }) => {
    const key = sdk.decodeReceiptKey(receipt?.publicKey);
    if (!key || sdk.receiptKeyFingerprint(key) !== sdk.HOSTED_RECEIPT_KEY) return "it isn't signed with the pinned pq402.com key";
    const { valid, reason } = sdk.verifyDeliveryReceipt(receipt, key);
    if (!valid) return reason;
    const { accepted, payload: proof } = payload;
    const expected = {
      mode: accepted.network, network: accepted.network, transaction: signature, payer, payTo: accepted.payTo,
      amount: accepted.amount, asset: accepted.asset, resource: RESOURCE, authorizationHash: proof.authorization.hash,
    };
    const wrong = Object.keys(expected).find((name) => receipt.fields[name] !== expected[name]);
    if (wrong) return `it names another ${wrong}`;
    return review ? reviewProblem(receipt, key, proof.authorization, review) : null;
  };

  /** Whether the receipt proves the saved review too, with the evidence that only this computer has. */
  const reviewProblem = (receipt, receiptKey, authorization, { evidence, verdict }) => {
    if (!receipt.fields.qavviVerdict) return "it leaves out the Qavvi verdict";
    const checked = sdk.verifyQavviReviewBinding({ evidence, authorization, receipt, receiptKey });
    if (!checked.valid) return `its Qavvi review doesn't match (${checked.reason})`;
    if (["verdictId", "policyHash", "txDigest", "reviewedAt"].some((name) => receipt.fields.qavviVerdict[name] !== verdict[name])) return "it names another Qavvi verdict";
    print("\nQavvi       the receipt names the same review, policy and transaction digest as the saved evidence");
    return null;
  };

  const resume = async (signature) => {
    if (!existsSync(file(signature))) {
      throw new Stop(`There is no saved payment ${signature} in ${dir}. Look it up on https://solscan.io/tx/${signature}. pq402.com can't settle it without its saved authorization.`, 2);
    }
    const record = JSON.parse(readFileSync(file(signature), "utf8"));
    print(`Transaction https://solscan.io/tx/${signature}`);
    if (record.state === "closed") throw new Stop("This payment is closed. There is nothing left to finish.");
    // A saved receipt means that Mainnet and the facilitator have both answered.
    if (!record.receipt) {
      const rpc = makeRpc();
      await checkNetwork(rpc);
      await checkFacilitator();
      let missing = 0;
      for (let look = 0; ; look += 1) {
        if (look === 60) throw new Stop(`The transfer still isn't final, so its outcome is unknown. ${again(signature)}`, 2);
        if (look > 0) await wait();
        try {
          // In this order: a transfer that is missing after its last valid block can't land anymore.
          const height = await rpc.getFinalizedBlockHeight();
          const status = await rpc.getSignatureStatus(signature);
          if (status?.confirmationStatus === "finalized") {
            if (!status.err) break;
            save({ ...record, state: "closed" });
            throw new Stop("Not paid. The transfer failed on Mainnet, and only the network fee was charged.");
          }
          missing = !status && height > record.lastValidBlockHeight ? missing + 1 : 0;
          if (missing === 3) {
            save({ ...record, state: "closed" });
            throw new Stop("Not paid. The transfer didn't land in time and no longer can.");
          }
        } catch (error) {
          if (error instanceof Stop) throw error;
          // The RPC server may answer the next time.
        }
      }
      print("Transfer    final on Mainnet");
    }
    return finish(record);
  };

  const describe = (item) => {
    if (item.type === "compute-unit-limit") return `compute unit limit ${item.units}`;
    if (item.type === "compute-unit-price") return `priority fee ${item.microLamports} micro-lamports for each compute unit`;
    if (item.type === "memo") return `memo pq402:${item.authorizationHash}`;
    return `transfer ${item.amount} lamports from ${item.source} to ${item.destination}`;
  };

  const pay = async (send, withQavvi) => {
    const wallet = readWallet(sdk, env.PQ402_MAINNET_KEYPAIR);
    const lamports = readAmount(env.PQ402_SMOKE_LAMPORTS);
    const recipient = env.PQ402_SMOKE_RECIPIENT?.trim();
    if (!recipient) throw new Stop("Set PQ402_SMOKE_RECIPIENT to another Mainnet wallet of yours. It receives the payment.");
    if (!sdk.isMainnetWallet(recipient)) throw new Stop("PQ402_SMOKE_RECIPIENT is not an ordinary Mainnet wallet address.");
    if (recipient === wallet.address) throw new Stop("PQ402_SMOKE_RECIPIENT is the paying wallet. The protocol refuses a payment to yourself, so use another wallet.");
    if (send && existsSync(dir)) {
      const open = readdirSync(dir).find((name) => name.endsWith(".json") && JSON.parse(readFileSync(join(dir, name), "utf8")).state === "open");
      if (open) throw new Stop(`An earlier payment isn't finished, so no new one was sent. ${again(open.slice(0, -5))}`, 2);
    }

    print(send ? "Mode        SEND: real money\n" : "Mode        dry run\n");
    print(`Payer       ${wallet.address}\nRecipient   ${recipient}\nAmount      ${sol(lamports)} (${lamports} lamports)`);
    const rpc = makeRpc();
    await checkNetwork(rpc);
    const { receiptPublicKey } = await checkFacilitator();

    let balances;
    try {
      balances = await Promise.all([rpc.getBalance(wallet.address), rpc.getBalance(recipient), rpc.call("getMinimumBalanceForRentExemption", [0])]);
    } catch {
      throw new Stop("The Mainnet RPC server didn't return the balances. Nothing was signed.");
    }
    const [balance, held, rent] = balances.map(BigInt);
    print(`Balance     ${sol(balance)}`);

    /** Set once the optional review has passed. Its evidence holds the payment in clear text, so it is saved and never printed. */
    let reviewed;
    const review = async (request) => {
      print("Qavvi       asking the optional @qavvi/capsules for a review");
      let result;
      try {
        result = await qavvi.createQavviBridgeReview()(request);
      } catch (error) {
        const reason = String(error?.message ?? error).replace(/[^ -~]/g, "?").slice(0, 300);
        throw new Stop(`Qavvi's review didn't pass: ${reason}\nYour Mainnet key signed nothing, and no payment was sent.`);
      }
      const { evidence, verdict } = result;
      reviewed = { evidence, verdict };
      print(`Qavvi       the review passed. It covers the payment's terms; PQ402 compares the whole transaction itself
  verdict ID          ${verdict.verdictId}
  policy hash         ${verdict.policyHash}
  transaction digest  ${verdict.txDigest}
  reviewed at         ${verdict.reviewedAt}`);
      return result;
    };

    /** Runs on the exact transaction, before the wallet sees it. */
    const beforeSign = async ({ transaction }) => {
      if (reviewed) {
        const { instructions, transactionDigest } = sdk.inspectBridgeTransaction(transaction);
        if (transactionDigest !== reviewed.verdict.txDigest) throw new Stop("The transaction isn't the one that was reviewed. Your Mainnet key signed nothing.");
        print(`Instructions, exactly as they would be signed:\n${instructions.map((item, i) => `  ${i + 1}. ${describe(item)}`).join("\n")}`);
      }
      const problems = [];
      const message = sdk.bytesToBase64(transaction.subarray(65));
      let fee, simulation;
      try {
        fee = (await rpc.call("getFeeForMessage", [message, { commitment: "confirmed" }])).value;
        simulation = (await rpc.call("simulateTransaction", [sdk.bytesToBase64(transaction), { encoding: "base64", sigVerify: false, commitment: "confirmed" }])).value;
      } catch {
        throw new Stop("The Mainnet RPC server couldn't check the transaction. Your Mainnet key signed nothing.");
      }
      if (typeof fee !== "number" || !simulation) throw new Stop("The Mainnet RPC server couldn't check the transaction. Your Mainnet key signed nothing.");
      const total = lamports + BigInt(fee);
      print(`Network fee ${sol(fee)} (${fee} lamports)\nTotal       ${sol(total)}`);
      const left = balance - total;
      if (left < 0n) problems.push(`The payer has ${sol(balance)}, but needs ${sol(total)}.`);
      else if (left > 0n && left < rent) problems.push(`The payer would keep ${sol(left)}. Mainnet requires at least ${sol(rent)}, or exactly zero.`);
      if (held + lamports < rent) problems.push(`The recipient would hold ${sol(held + lamports)}. Mainnet requires at least ${sol(rent)}, so fund it first or pay more.`);
      if (problems.length === 0 && simulation.err !== null) problems.push("Mainnet's simulation of the transfer failed.");
      if (problems.length > 0) throw new Stop(`Not ready:\n${problems.map((text) => `  - ${text}`).join("\n")}\nYour Mainnet key signed nothing, and no payment was sent.`);
      print("Simulation  Mainnet accepts the transfer");
      if (!send) throw new DryRun();
    };

    // This script is both buyer and seller, so it writes the terms itself. pq402.com checks the transfer against them.
    const terms = {
      scheme: sdk.SCHEME_EXACT, network: sdk.NETWORK_MAINNET_BRIDGE, amount: String(lamports), asset: sdk.ASSET_SOL,
      payTo: recipient, maxTimeoutSeconds: 60, extra: { receiptPublicKey },
    };
    const answer = Response.json({ x402Version: sdk.X402_VERSION, resource: { url: RESOURCE, description: "PQ402 Mainnet Bridge smoke test" }, accepts: [terms] }, { status: 402 });
    let payment;
    try {
      payment = await sdk.prepareBridgePayment(RESOURCE, answer, {
        wallet, rpc, api: API, fetch: fetchImpl, maxLamports: lamports, beforeSign, ...(withQavvi && { review }),
        // New for each run: here it only has to tie this authorization to this receipt.
        authorizationKey: sdk.generateMlDsa65Keypair(),
      });
    } catch (error) {
      if (error instanceof DryRun) {
        print("\nReady. Your Mainnet key signed nothing, and no payment was sent. Add --send to pay with real SOL.");
        return 0;
      }
      if (error instanceof Stop) throw error;
      throw new Stop("The payment couldn't be prepared, and nothing was sent. Try again.");
    }

    const signature = payment.transaction;
    const record = { state: "open", signature, payer: payment.payer, lastValidBlockHeight: payment.lastValidBlockHeight, payload: payment.payload, ...(reviewed && { qavvi: reviewed }) };
    // Saved before it is sent. Without the authorization in it, a payment that lands can't be settled.
    save(record);
    print(`\nTransaction https://solscan.io/tx/${signature}\nSending     then waiting for Mainnet to finalize it, usually 10 to 30 seconds`);
    try {
      await sdk.broadcastBridgePayment(payment, rpc);
    } catch (error) {
      if (error instanceof sdk.BridgePaymentError && error.paid === "no") {
        save({ ...record, state: "closed" });
        throw new Stop("Not paid. Mainnet refused the transfer, or it can no longer land.");
      }
      throw new Stop(`The outcome is unknown. The transfer may still land. ${again(signature)}`, 2);
    }
    print("Transfer    final on Mainnet");
    return finish(record);
  };

  try {
    print(`PQ402 Mainnet Bridge smoke test\n${NOTICE}\n`);
    if (argv.length === 1 && argv[0] === "--help") {
      print(USAGE);
      return 0;
    }
    if (new Set(argv).size === argv.length && argv.every((arg) => arg === "--send" || arg === "--qavvi")) return await pay(argv.includes("--send"), argv.includes("--qavvi"));
    if (argv.length === 2 && argv[0] === "--resume" && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(argv[1])) return await resume(argv[1]);
    // Doesn't repeat the arguments: one could be a key, pasted by mistake.
    throw new Stop(USAGE);
  } catch (error) {
    print(`\n${error instanceof Stop ? error.message : "Something unexpected went wrong. If a transaction is shown above, look it up before you pay again."}`);
    return error instanceof Stop ? error.code : 2;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  let sdk, qavvi;
  try {
    sdk = await import("@pq402xyz/sdk");
    // Loads @qavvi/capsules only when a review starts.
    qavvi = await import("@pq402xyz/sdk/qavvi");
  } catch {
    console.error("Build the SDK first: pnpm install && pnpm --filter @pq402xyz/sdk build");
    process.exit(1);
  }
  process.exitCode = await run({
    argv: process.argv.slice(2),
    env: process.env,
    sdk,
    qavvi,
    dir: fileURLToPath(new URL("../.pq402-smoke", import.meta.url)),
  });
}
