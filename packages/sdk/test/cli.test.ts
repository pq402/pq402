import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { version } from "../package.json";
import type { Io } from "../src/cli/io.js";
import { commonCauses } from "../src/cli/io.js";
import { run } from "../src/cli/run.js";
import {
  agentFromKeypair,
  base64ToBytes,
  bytesToBase64,
  createFacilitator,
  decodeHeaderJson,
  deriveMlDsa44Keypair,
  deriveMlDsa65Keypair,
  encodeHeaderJson,
  HEADER_PAYMENT_REQUIRED,
  HEADER_PQ402_RECEIPT,
  qavviPolicyHash,
  RpcError,
  signDeliveryReceipt,
  verifyDeliveryReceipt,
  withPq402Paywall,
  type FacilitatorRequest,
  type SignedDeliveryReceipt,
} from "../src/index.js";
import { FakeRpc } from "./fake-rpc.js";
import { stallingServer } from "./stuck-body.js";

const ADDRESS = "vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg";
const seed = (n: number) => new Uint8Array(32).fill(n);

/** FakeRpc plus the calls /status and the faucet make, so nothing leaves this computer. */
class OfflineRpc extends FakeRpc {
  override async getHealth() {
    return "ok";
  }
  override async getVersion() {
    return { "solana-core": "5.0.0", "feature-set": 1 };
  }
  override async getSlot() {
    return 42;
  }
  override async requestAirdrop() {
    return "airdrop";
  }
}

let dir: string;
let rpc: OfflineRpc;
let backend: (request: Request) => Promise<Response>;
/** Method and path of each request the backend received. */
let requests: string[];
/** Lets a test change the seller's answer to a payment. */
let tamper: (response: Response) => Response | Promise<Response>;
/** False for a facilitator older than 0.10.0. */
let recovers: boolean;

function makeBackend() {
  const keypair = deriveMlDsa44Keypair(seed(11));
  const facilitator = createFacilitator({
    keys: {
      ephemeral: false,
      mldsa44: { ...agentFromKeypair(keypair), keypair },
      mldsa65: deriveMlDsa65Keypair(seed(12)),
    },
    rpc,
    autoAirdrop: false,
  });
  const paywall = (priceLamports: number) =>
    withPq402Paywall((request) => new Response(`paid\u001b[31m ${request.headers.get("x-test")}`), { priceLamports, facilitator });
  const cheap = paywall(1000);
  const expensive = paywall(10_000_001);

  return async (request: Request): Promise<Response> => {
    const { pathname } = new URL(request.url);
    const paying = request.headers.has("payment-signature");
    requests.push(`${request.method} ${pathname}`);
    if (pathname === "/api/status") return Response.json(await facilitator.getStatus());
    if (pathname === "/api/demo/faucet") {
      const { address } = (await request.json()) as { address: string };
      return Response.json(await facilitator.faucet(address));
    }
    if (pathname === "/api/settle/recover" && recovers) return Response.json(await facilitator.recoverReceipt((await request.json()) as FacilitatorRequest));
    if (pathname === "/free") return new Response("free");
    if (pathname === "/moved") return new Response(null, { status: 302, headers: { location: "/report" } });
    if (pathname === "/report") return paying ? tamper(await cheap(request)) : cheap(request);
    if (pathname === "/expensive") return expensive(request);
    return new Response("not here", { status: 404 });
  };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pq402-cli-"));
  rpc = new OfflineRpc();
  requests = [];
  tamper = (response) => response;
  recovers = false;
  backend = makeBackend();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function cli(args: string[], options: { fetch?: Io["fetch"]; stdin?: string } = {}) {
  let stdout = "";
  let stderr = "";
  const decoder = new TextDecoder();
  const code = await run(args, {
    fetch: options.fetch ?? ((input, init) => backend(new Request(input, init))),
    stdout: (data) => (stdout += typeof data === "string" ? data : decoder.decode(data)),
    stderr: (text) => (stderr += text),
    stdin: async () => options.stdin ?? "",
    untilStopped: async () => undefined,
  });
  return { code, stdout, stderr };
}

const answer = (body: unknown, status = 200): Io["fetch"] => async () => Response.json(body, { status });
const offline: Io["fetch"] = async () => {
  throw new TypeError("fetch failed", { cause: new Error("connect ECONNREFUSED") });
};

function makeReceipt(signer = 12, fields = {}): SignedDeliveryReceipt {
  return signDeliveryReceipt(
    {
      mode: "solana-edgenet-pq",
      network: "solana-edgenet-pq",
      transaction: "ab".repeat(32),
      payer: ADDRESS,
      payTo: ADDRESS,
      amount: "1000",
      asset: "SOL",
      resource: "https://example.com/report",
      settledAt: "2026-12-24T00:00:00.000Z",
      ...fields,
    },
    deriveMlDsa65Keypair(seed(signer)),
  );
}
const trustedKey = bytesToBase64(deriveMlDsa65Keypair(seed(12)).publicKey);

describe("pq402", () => {
  it("shows help for the program and every command, and the version", async () => {
    const help = await cli(["--help"]);
    expect(help.code).toBe(0);
    for (const name of ["keygen", "check", "audit", "pay", "verify", "status", "dev"]) {
      expect(help.stdout).toContain(`  ${name}`);
      const own = await cli([name, "--help"]);
      expect(own.code).toBe(0);
      expect(own.stdout).toContain(`Usage: pq402 ${name}`);
    }
    expect((await cli(["--version"])).stdout).toBe(`${version}\n`);
  });

  it("lists the same exit codes in --help and the README", async () => {
    const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
    const codes = (await cli(["--help"])).stdout.matchAll(/^ {2}(\d) {2}(.+)$/gm);
    const lines = [...codes].map(([, code, meaning]) => `| ${code} | ${meaning} |`);
    expect(lines).toHaveLength(6);
    expect(readme).toContain(lines.join("\n"));
  });

  it("exits with 2 on wrong usage", async () => {
    const wrong = [
      [], ["nope"], ["status", "--nope"], ["check"], ["audit"], ["pay"], ["pay", "not a url"], ["pay", "ftp://example.com"],
      ["pay", "https://a.test", "--max-lamports", "1.5"], ["pay", "https://a.test", "-H", "no colon"],
      ["pay", "https://a.test", "--key", "/nonexistent/key.json"], ["verify"], ["verify", "nonsense"],
      ["status", "--api", "http://example.com/api"],
    ];
    for (const args of wrong) expect([args, (await cli(args)).code]).toEqual([args, 2]);
    expect(requests).toEqual([]);
  });
});

describe("pq402 keygen", () => {
  it("saves a private file, prints no seed, and never overwrites", async () => {
    const file = join(dir, "key.json");
    const made = await cli(["keygen", "--out", file]);
    const saved = JSON.parse(readFileSync(file, "utf8")) as { address: string; seed: string };
    expect(made.code).toBe(0);
    expect(made.stdout).toContain(saved.address);
    expect(made.stdout + made.stderr).not.toContain(saved.seed);
    expect(statSync(file).mode & 0o777).toBe(0o600);

    const again = await cli(["keygen", "--out", file]);
    expect(again.code).toBe(2);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(saved);
  });

  it("prints only public parts as JSON", async () => {
    const file = join(dir, "key.json");
    const out = JSON.parse((await cli(["keygen", "--out", file, "--json"])).stdout) as object;
    expect(Object.keys(out)).toEqual(["address", "publicKey", "file"]);
  });
});

describe("pq402 check", () => {
  const chain = { lamports: 2_500_000_000, kind: "wallet", history: { transactions: 1000, capped: true, signed: null, read: 5 } };

  it("reports the verdict and what Mainnet shows", async () => {
    const result = await cli(["check", ADDRESS], { fetch: answer({ address: ADDRESS, verdict: "exposed", chain }) });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Public key exposed");
    expect(result.stdout).toContain("2.5 SOL");
    expect(result.stdout).toContain("1000+");
    expect(result.stdout).toContain("none in 5 sampled");
  });

  it("says when Mainnet could not be read", async () => {
    const result = await cli(["check", ADDRESS], { fetch: answer({ address: ADDRESS, verdict: "unconfirmed", chain: null }) });
    expect(result.code).toBe(1);
    expect(result.stdout).toMatch(/Mainnet data +couldn't be read/);
  });

  it("sends nothing that isn't an address, and doesn't repeat it", async () => {
    const secret = "5".repeat(88);
    const result = await cli(["check", secret]);
    expect(result.code).toBe(2);
    expect(result.stderr).not.toContain(secret);
    expect(requests).toEqual([]);
  });

  it("explains rate limits and network failures", async () => {
    const limited = await cli(["check", ADDRESS], { fetch: answer({ error: "rate_limited", retryAfterSeconds: 7 }, 429) });
    expect([limited.code, limited.stderr]).toEqual([1, "pq402 check: Too many checks right now. Try again in 7 seconds.\n"]);
    const down = await cli(["check", ADDRESS], { fetch: offline });
    expect([down.code, down.stderr]).toEqual([1, "pq402 check: fetch failed: connect ECONNREFUSED\n"]);
  });
});

describe("pq402 audit", () => {
  const OTHER = "5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1";
  const row = (address: string, over = {}) => ({ address, verdict: "exposed", grade: "D", reasons: [], lamports: 2_500_000_000, kind: "wallet", ...over });
  const program = row(OTHER, { verdict: "no_key", grade: null, lamports: 9_000_000_001 });
  const batch = (...results: unknown[]) => ({ results, checkedAt: "2026-12-26T08:00:00.000Z" });

  it("prints a table with totals, and leaves program-controlled SOL out of the exposed sum", async () => {
    let sent: unknown;
    const result = await cli(["audit", ADDRESS, OTHER, ADDRESS, "--api", "https://a.test/v1/"], {
      fetch: async (url, init) => {
        sent = [url, JSON.parse(String(init?.body))];
        return Response.json(batch(row(ADDRESS), program));
      },
    });
    expect(sent).toEqual(["https://a.test/v1/check/batch", { addresses: [ADDRESS, OTHER, ADDRESS] }]);
    expect(result).toEqual({
      code: 0,
      stderr: "",
      stdout: `ADDRESS                                       GRADE  VERDICT                     SOL
${ADDRESS}   D      Public key exposed          2.5
${OTHER}  -      No private key      9.000000001

addresses     2 (1 repeated, counted once)
grades        D 1, not graded 1
exposed keys  1
exposed SOL   2.5
checked       2026-12-26T08:00:00.000Z
`,
    });
  });

  it("prints only the server's answer with --json", async () => {
    const body = batch(row(ADDRESS), program);
    const result = await cli(["audit", ADDRESS, OTHER, "--json"], { fetch: answer(body) });
    expect([result.code, result.stderr, JSON.parse(result.stdout)]).toEqual([0, "", body]);
  });

  it("exits with 1 when any address couldn't be read, also with --json", async () => {
    for (const missing of [row(OTHER, { verdict: "unconfirmed", grade: null, lamports: null }), { ...program, lamports: null }]) {
      const body = batch(row(ADDRESS), missing);
      const result = await cli(["audit", ADDRESS, OTHER], { fetch: answer(body) });
      expect(result.code).toBe(1);
      expect(result.stdout).toContain("2.5 at least, because 1 couldn't be read");
      const json = await cli(["audit", ADDRESS, OTHER, "--json"], { fetch: answer(body) });
      expect([json.code, JSON.parse(json.stdout)]).toEqual([1, body]);
      expect(json.stderr).toContain("1 of 2 couldn't be read");
    }
  });

  it("sends nothing when an argument isn't an address, and names its position without repeating it", async () => {
    const secret = "5".repeat(88);
    const result = await cli(["audit", ADDRESS, secret, "nope"]);
    expect([result.code, result.stdout, result.stderr]).toEqual([2, "", "pq402 audit: Not a Solana address: argument 2, 3. Nothing was sent.\n"]);
    const many = await cli(["audit", ...Array<string>(26).fill(ADDRESS)]);
    expect([many.code, many.stderr]).toEqual([2, "pq402 audit: Give up to 25 addresses, not 26. Nothing was sent.\n"]);
    expect(requests).toEqual([]);
  });

  it("refuses an answer that doesn't cover every address in order", async () => {
    const bad = [batch(row(ADDRESS)), batch(program, row(ADDRESS)), batch(row(ADDRESS), { ...program, verdict: "fine" }), batch(row(ADDRESS), { ...program, lamports: "5" }), batch(row(ADDRESS), { ...program, grade: "Z" }), {}];
    for (const body of bad) {
      const result = await cli(["audit", ADDRESS, OTHER, "--json"], { fetch: answer(body) });
      expect([result.code, result.stdout, result.stderr]).toEqual([1, "", "pq402 audit: The audit failed (HTTP 200)\n"]);
    }
  });

  it("explains rate limits, server errors and network failures", async () => {
    const limited = await cli(["audit", ADDRESS], { fetch: answer({ error: "rate_limited", retryAfterSeconds: 7 }, 429) });
    expect([limited.code, limited.stderr]).toEqual([1, "pq402 audit: Too many checks right now. Try again in 7 seconds.\n"]);
    expect((await cli(["audit", ADDRESS], { fetch: answer({ error: "x" }, 500) })).code).toBe(1);
    expect((await cli(["audit", ADDRESS], { fetch: offline })).code).toBe(1);
  });
});

describe("pq402 status", () => {
  const api = ["--api", "http://localhost/api"];

  it("reports a healthy facilitator", async () => {
    const result = await cli(["status", ...api]);
    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/facilitator +healthy/);
    expect(result.stdout).toContain("slot 42");
  });

  it("exits with 1 when unhealthy, unable to track payments, or unreachable", async () => {
    expect((await cli(["status"], { fetch: answer({ ok: false }, 503) })).code).toBe(1);
    expect((await cli(["status"], { fetch: answer({ ok: true, replayProtection: { ready: false } }) })).code).toBe(1);
    expect((await cli(["status"], { fetch: offline })).code).toBe(1);
    expect((await cli(["status"], { fetch: async () => new Response("<html>") })).code).toBe(1);
  });

  it("never passes a server's escape sequences to the terminal", async () => {
    const hostile = { ok: true, cluster: "\u001b]0;owned\u0007\u009b2J\u202e\n" };
    const text = await cli(["status"], { fetch: answer(hostile) });
    const json = await cli(["status", "--json"], { fetch: answer(hostile) });
    for (const { stdout } of [text, json]) expect(stdout.replaceAll("\n", "")).not.toMatch(/[\p{Cc}\p{Cf}]/u);
    expect(JSON.parse(json.stdout)).toEqual(hostile);
  });
});

describe("pq402 verify", () => {
  it("accepts a file, JSON, a header value and standard input", async () => {
    const receipt = makeReceipt();
    const json = JSON.stringify(receipt);
    const file = join(dir, "receipt.json");
    const keyFile = join(dir, "key.txt");
    writeFileSync(file, json);
    writeFileSync(keyFile, `${trustedKey}\n`);
    expect((await cli(["verify", file, "--key", trustedKey])).code).toBe(0);
    expect((await cli(["verify", json, "--key", keyFile])).code).toBe(0);
    expect((await cli(["verify", encodeHeaderJson(receipt), "--key", trustedKey])).code).toBe(0);
    expect((await cli(["verify", "-", "--key", trustedKey], { stdin: json })).code).toBe(0);
  });

  describe("a Qavvi Capsule review", () => {
    const HEX = "cd".repeat(32);
    const reviewedFields = { mode: "solana-mainnet-bridge", network: "solana-mainnet-bridge", transactionDigest: "12".repeat(32), qavviCapsuleReview: HEX };
    const verdict = { verdictId: "1d".repeat(32), policyHash: qavviPolicyHash({ payer: ADDRESS, payTo: ADDRESS, amount: "1000", asset: "SOL" }), txDigest: reviewedFields.transactionDigest, reviewedAt: "2026-12-26T12:00:00.123Z" };
    /** Signed by the trusted key, so only the check of the verdict can refuse them. */
    const BAD_VERDICTS: Array<[string, object, string]> = [
      ["another amount", { amount: "9" }, "policy_mismatch"],
      ["another policy", { qavviVerdict: { ...verdict, policyHash: HEX } }, "policy_mismatch"],
      ["another network", { mode: "solana-edgenet-pq", network: "solana-edgenet-pq" }, "policy_mismatch"],
      ["another transaction", { qavviVerdict: { ...verdict, txDigest: HEX } }, "transaction_digest_mismatch"],
      ["no transaction digest", { transactionDigest: undefined }, "no_transaction_digest"],
      ["no review digest", { qavviCapsuleReview: undefined }, "no_review_digest"],
      ["a malformed verdict", { qavviVerdict: { ...verdict, verdictId: "\u001b[2J<b>" } }, "invalid_verdict"],
      ["a verdict that is text", { qavviVerdict: "ok" }, "invalid_verdict"],
      ["an empty verdict", { qavviVerdict: null }, "invalid_verdict"],
    ];
    const receiptWith = (over: object = {}, signer = 12) => JSON.stringify(makeReceipt(signer, { ...reviewedFields, qavviVerdict: verdict, ...over } as never));

    it("is shown and checked against the payment, offline", async () => {
      const receipt = receiptWith();
      const { code, stdout } = await cli(["verify", receipt, "--key", trustedKey], { fetch: () => Promise.reject(new Error("offline")) });
      expect(code).toBe(0);
      for (const part of ["Qavvi Capsule Review", "optional integration with @qavvi/capsules", "verified: it fits", verdict.verdictId, verdict.policyHash, verdict.txDigest, verdict.reviewedAt, "Neither PQ402's facilitator nor this command"]) expect(stdout).toContain(part);
      const json = JSON.parse((await cli(["verify", receipt, "--key", trustedKey, "--json"])).stdout);
      expect(json).toMatchObject({ valid: true, qavvi: { verified: true, verdict, reviewDigest: HEX, qavviSignatureChecked: false } });
      // Nothing from a stranger is called verified.
      const foreign = await cli(["verify", receiptWith({}, 13), "--key", trustedKey, "--json"]);
      expect([foreign.code, JSON.parse(foreign.stdout).qavvi.verified]).toEqual([3, false]);
      expect((await cli(["verify", receiptWith({}, 13), "--key", trustedKey])).stdout).not.toContain("verified: it fits");
    });

    it.each(BAD_VERDICTS)("is refused with %s", async (_name, over, reason) => {
      const receipt = receiptWith(over);
      const text = await cli(["verify", receipt, "--key", trustedKey]);
      expect([text.code, text.stdout]).toEqual([1, `Refused: the signature is valid, but the Qavvi Capsule verdict doesn't fit the payment: ${reason}\n`]);
      const json = await cli(["verify", receipt, "--key", trustedKey, "--json"]);
      expect([json.code, JSON.parse(json.stdout)]).toMatchObject([1, { valid: false, reason, qavvi: { verified: false, reason } }]);
      expect((await cli(["verify", receiptWith(over, 13)])).code).toBe(1);
    });

    it("fails like any other change if someone edits the signed verdict", async () => {
      const result = await cli(["verify", receiptWith().replace(verdict.verdictId, HEX), "--key", trustedKey, "--json"]);
      expect([result.code, JSON.parse(result.stdout).reason]).toEqual([1, "invalid_receipt_signature"]);
      expect(result.stdout).not.toContain('"qavvi"');
    });

    it("says when there is only a digest, and nothing without a review", async () => {
      const old = await cli(["verify", receiptWith({ qavviVerdict: undefined }), "--key", trustedKey]);
      expect([old.code, old.stdout]).toEqual([0, expect.stringContaining("none in this receipt")]);
      const plain = await cli(["verify", JSON.stringify(makeReceipt()), "--key", trustedKey]);
      expect([plain.code, plain.stdout]).toEqual([0, expect.not.stringContaining("Qavvi")]);
    });
  });

  it("exits with 1 for a changed receipt, whoever signed it", async () => {
    const receipt = makeReceipt();
    receipt.fields.amount = "1";
    const result = await cli(["verify", JSON.stringify(receipt), "--key", trustedKey]);
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("invalid_receipt_signature");
    expect((await cli(["verify", JSON.stringify(receipt)])).code).toBe(1);
  });

  it("exits with 3 when the signature is valid but the signer unknown", async () => {
    const receipt = JSON.stringify(makeReceipt(13));
    for (const args of [["verify", receipt], ["verify", receipt, "--key", trustedKey]]) {
      const result = await cli(args);
      expect(result.code).toBe(3);
      expect(result.stdout).toContain("the signer is unknown");
    }
    const json = await cli(["verify", receipt, "--json"]);
    expect(JSON.parse(json.stdout)).toMatchObject({ valid: true, trustedSigner: false });
  });

  it("checks what is required of the payment", async () => {
    const receipt = JSON.stringify(makeReceipt(12, { settledAt: new Date().toISOString() }));
    const verify = (...args: string[]) => cli(["verify", receipt, "--key", trustedKey, ...args]);
    const matching = ["--pay-to", ADDRESS, "--min-amount", "1000", "--amount", "1000", "--asset", "SOL", "--network", "solana-edgenet-pq", "--resource", "https://example.com/report", "--max-age", "60"];
    expect((await verify("--offline", ...matching)).code).toBe(0);
    for (const [option, value, reason] of [
      ["--pay-to", "x", "pay_to_mismatch"], ["--min-amount", "1001", "insufficient_amount"], ["--amount", "999", "amount_mismatch"], ["--asset", "USDC", "asset_mismatch"],
      ["--network", "solana-mainnet-bridge", "network_mismatch"], ["--resource", "https://example.com/", "resource_mismatch"], ["--order", "ab".repeat(32), "order_mismatch"], ["--checkout", "cs_1", "order_required"],
    ] as const) {
      const result = await verify(...matching, option, value, "--json");
      expect([result.code, JSON.parse(result.stdout)], option).toMatchObject([1, { valid: false, reason, trustedSigner: true }]);
    }
    expect((await verify("--min-amount", "1001")).stdout).toBe("Refused: the signature is valid, but insufficient_amount\n");
    const old = await cli(["verify", JSON.stringify(makeReceipt()), "--key", trustedKey, "--max-age", "60"]);
    expect([old.code, old.stdout]).toEqual([1, "Refused: the signature is valid, but receipt_too_old\n"]);
    // An unknown signer comes second to a mismatch.
    expect((await cli(["verify", receipt, "--amount", "1"])).code).toBe(1);
    expect((await cli(["verify", receipt, "--amount", "1000"])).code).toBe(3);
  });

  it("refuses a requirement that is empty or malformed, as from an unset variable", async () => {
    const receipt = JSON.stringify(makeReceipt());
    for (const args of [["--pay-to", ""], ["--pay-to="], ["--amount", "1.5"], ["--min-amount", "-1"], ["--max-age", "0"], ["--max-age", "1d"], ["--order", "x"], ["--payto", "x"]]) {
      expect((await cli(["verify", receipt, "--key", trustedKey, ...args])).code, args.join(" ")).toBe(2);
    }
  });

  it("never uses the network, and refuses a name that comes twice", async () => {
    const receipt = JSON.stringify(makeReceipt());
    const fetch = () => { throw new Error("used the network"); };
    expect((await cli(["verify", receipt, "--key", trustedKey], { fetch })).code).toBe(0);
    const twice = await cli(["verify", "-", "--key", trustedKey, "--json"], { stdin: receipt.replace('"amount":"1000"', '"amount":"9","amount":"1000"') });
    expect([twice.code, JSON.parse(twice.stdout)]).toMatchObject([1, { reason: "invalid_receipt" }]);
  });

  it("exits with 2 for input it can't read", async () => {
    const big = join(dir, "big.json");
    writeFileSync(big, " ".repeat(1_000_001));
    for (const input of ["{", "{}", "null", dir, big]) expect((await cli(["verify", input])).code).toBe(2);
    expect((await cli(["verify", JSON.stringify(makeReceipt()), "--key", "c2hvcnQ="])).code).toBe(2);
  });
});

describe("pq402 pay", () => {
  const url = "http://localhost/report";
  const api = ["--api", "http://localhost/api"];

  it("fetches a free URL without a wallet, the faucet or the facilitator", async () => {
    const result = await cli(["pay", "http://localhost/free", ...api]);
    expect([result.code, result.stdout]).toEqual([0, "free"]);
    expect(requests).toEqual(["GET /free"]);
    const missing = await cli(["pay", "http://localhost/missing", ...api]);
    expect([missing.code, missing.stdout]).toEqual([1, "not here"]);
  });

  it("pays from a saved wallet and describes the payment as JSON", async () => {
    const key = join(dir, "key.json");
    const { address } = JSON.parse((await cli(["keygen", "--out", key, "--json"])).stdout) as { address: string };
    const result = await cli(["pay", url, ...api, "--key", key, "--json", "-H", "X-Test: hello"]);
    expect(result.code).toBe(0);
    const out = JSON.parse(result.stdout) as { payment: { transaction: string } };
    expect(out).toMatchObject({
      status: 200,
      receiptValid: true,
      payment: { payer: address, amount: "1000" },
      body: "paid\u001b[31m hello",
    });
    expect([...rpc.landed]).toEqual([out.payment.transaction]);
    expect(requests).toEqual(["GET /report", "GET /api/status", "POST /report"]);
  });

  it("skips a null in the seller's list, and refuses if nothing else is in it", async () => {
    const listing = (change: (accepts: unknown[]) => unknown[]): Io["fetch"] => async (input, init) => {
      const response = await backend(new Request(input, init));
      if (response.status !== 402) return response;
      const body = (await response.json()) as { accepts: unknown[] };
      return Response.json({ ...body, accepts: change(body.accepts) }, { status: 402 });
    };
    expect((await cli(["pay", url, ...api], { fetch: listing((accepts) => [null, ...accepts]) })).code).toBe(0);
    const none = await cli(["pay", url, ...api], { fetch: listing(() => [null]) });
    expect([none.code, none.stdout]).toEqual([4, ""]);
    expect(none.stderr).toContain("Not paid. Malformed offer");
    expect(rpc.landed.size).toBe(1);
  });

  it("sends nothing to the seller when it refuses the terms", async () => {
    const otherFacilitator: Io["fetch"] = async (input, init) => {
      const response = await backend(new Request(input, init));
      if (!String(input).endsWith("/status")) return response;
      const body = (await response.json()) as { facilitator: object };
      return Response.json({ ...body, facilitator: { ...body.facilitator, address: ADDRESS } });
    };
    const refusals = [
      await cli(["pay", "http://localhost/expensive", ...api]),
      await cli(["pay", url, ...api, "--max-lamports", "999"]),
      await cli(["pay", "http://example.com/report", ...api]),
      await cli(["pay", url, ...api], { fetch: otherFacilitator }),
      await cli(["pay", url, ...api], { fetch: answer({ accepts: [] }, 402) }),
      await cli(["pay", url, ...api], { fetch: answer("pay me", 402) }),
    ];
    for (const { code, stdout, stderr } of refusals) {
      expect([code, stdout]).toEqual([4, ""]);
      expect(stderr).toContain("Not paid.");
    }
    expect(requests.filter((request) => request.startsWith("POST"))).toEqual([]);
  });

  it("tells the user a payment may have landed, and never retries it", async () => {
    const key = join(dir, "key.json");
    await cli(["keygen", "--out", key]);
    rpc.confirmError = new Error("timeout");
    const refused = await cli(["pay", url, ...api, "--key", key]);
    expect(refused.code).toBe(5);
    expect(refused.stderr).toContain("settlement_failed");
    expect(refused.stderr).toContain(`Look up transaction ${[...rpc.landed][0]}`);
    expect(requests.filter((request) => request === "POST /report")).toHaveLength(1);

    rpc.confirmError = null;
    tamper = () => {
      throw new Error("The server didn't answer in time.");
    };
    expect((await cli(["pay", url, ...api])).code).toBe(5);
    expect(requests.filter((request) => request === "POST /report")).toHaveLength(2);
  });

  it("doesn't suggest a simulator when pq402.com itself has a problem", async () => {
    const demo = "https://pq402.com/api/v1/demo/protected";
    const terms = await backend(new Request(url));
    const broken: Io["fetch"] = async (input) => (String(input) === demo ? terms.clone() : new Response("down", { status: 503 }));
    const { stderr } = await cli(["pay", demo], { fetch: broken });
    expect(stderr).toMatch(/Not paid\. https:\/\/pq402\.com\/api\/v1\/status did not answer with JSON \(HTTP 503\)\n$/);
  });

  it("names the common causes of settlement_failed, and still warns that the payment may land", async () => {
    // Nothing was sent, but the 402 doesn't say so, and the seller could still settle the same payment.
    rpc.sendError = new RpcError("Transaction simulation failed: insufficient funds for rent", -32002);
    const late = "Common causes: no confirmation in time (it may still land),", wallet = "too little test SOL in the paying wallet";
    const cheap = await cli(["pay", url, ...api]);
    expect(cheap.code).toBe(5);
    expect(cheap.stderr).toContain(`settlement_failed. ${late} ${wallet}, or a price under 890,880 lamports for an address that has never held SOL. You may have paid. Look up transaction `);
    // The price of this one is high enough for a new address.
    const dear = await cli(["pay", url.replace("/report", "/expensive"), ...api, "--max-lamports", "10000001"]);
    expect(dear.stderr).toContain(`settlement_failed. ${late} or ${wallet}. You may have paid. Look up transaction `);
    expect(rpc.sent).toEqual([]);

    rpc.sendError = null;
    recovers = true;
    tamper = () => new Response(null, { status: 402, headers: { [HEADER_PAYMENT_REQUIRED]: encodeHeaderJson({ error: "settlement_failed" }) } });
    const settled = await cli(["pay", url, ...api]);
    expect(settled.stderr).toContain("settlement_failed. The payment went through, so don't pay again.");
  });

  it("names the rent minimum only if a recipient gets less, and no causes for other refusals", () => {
    const edgenet = "solana-edgenet-pq";
    expect(commonCauses("settlement_failed", edgenet, ["890880", "2000000"])).not.toContain("890,880");
    expect(commonCauses("settlement_failed", edgenet, ["2000000", "890879"])).toContain("890,880");
    expect(commonCauses("transaction_replayed", edgenet, ["1"])).toBe("");
  });

  it("says that the payment may land even if the seller's reason can't be printed", async () => {
    tamper = () => new Response(null, { status: 402, headers: { [HEADER_PAYMENT_REQUIRED]: encodeHeaderJson({ error: { toString: 1, valueOf: 1 } }) } });
    const { code, stderr } = await cli(["pay", url, ...api]);
    expect(code).toBe(5);
    expect(stderr).toContain(`no reason given. You may have paid. Look up transaction ${[...rpc.landed][0]} before paying again.`);
  });

  it("gets a lost receipt from the facilitator, and pays once", async () => {
    recovers = true;
    tamper = () => {
      throw new Error("The server didn't answer in time.");
    };
    const file = join(dir, "lost.json");
    const lost = await cli(["pay", url, ...api, "--receipt", file]);
    // The seller's answer is still missing, so this isn't a success.
    expect(lost.code).toBe(5);
    expect(lost.stderr).toContain("recovered from the facilitator, and valid for this payment");
    expect(lost.stderr).toContain("The payment went through, so don't pay again.");
    const receipt = JSON.parse(readFileSync(file, "utf8")) as SignedDeliveryReceipt;
    expect([receipt.fields.transaction]).toEqual([...rpc.landed]);
    expect((await cli(["verify", file, "--key", trustedKey])).code).toBe(0);
    expect(requests.filter((request) => request.startsWith("POST /api/settle"))).toEqual(["POST /api/settle/recover"]);

    // A forged one doesn't stay in the file.
    tamper = () => new Response("paid", { headers: { [HEADER_PQ402_RECEIPT]: encodeHeaderJson(makeReceipt(13)) } });
    const forged = join(dir, "forged.json");
    expect((await cli(["pay", url, ...api, "--receipt", forged])).code).toBe(5);
    expect((await cli(["verify", forged, "--key", trustedKey])).code).toBe(0);
    expect(requests.filter((request) => request === "POST /report")).toHaveLength(2);
  });

  it("prints one JSON object with the recovered receipt, and shows the receipt when no file was named", async () => {
    recovers = true;
    const lose: Array<[() => Response, number | null, string | null]> = [
      [() => { throw new TypeError("fetch failed"); }, null, null],
      [() => new Response("late"), 200, "late"],
    ];
    for (const [lost, status, body] of lose) {
      tamper = lost;
      const { code, stdout, stderr } = await cli(["pay", url, ...api, "--json"]);
      const transaction = [...rpc.landed].at(-1);
      expect(code).toBe(5);
      const output = JSON.parse(stdout) as { receipt: SignedDeliveryReceipt };
      expect(output).toMatchObject({ status, body, receiptValid: true, recovered: true, payment: { transaction }, receipt: { fields: { transaction } } });
      expect(verifyDeliveryReceipt(output.receipt, base64ToBytes(trustedKey)).valid).toBe(true);
      if (status === null) expect(stderr).toContain("fetch failed. The payment went through, so don't pay again.");

      const plain = await cli(["pay", url, ...api]);
      expect(plain.stdout).toBe(body ?? "");
      const shown = /^\{$[^]*?^\}$/m.exec(plain.stderr)?.[0];
      expect((JSON.parse(shown!) as SignedDeliveryReceipt).fields.transaction).toBe([...rpc.landed].at(-1));
    }
    expect(requests.filter((request) => request === "POST /report")).toHaveLength(4);

    // Without recovery, the output still names the payment.
    recovers = false;
    tamper = lose[0]![0];
    const unproven = await cli(["pay", url, ...api, "--json"]);
    expect(unproven.code).toBe(5);
    expect(JSON.parse(unproven.stdout)).toMatchObject({ status: null, body: null, receiptValid: false, recovered: false, receipt: null, payment: { transaction: [...rpc.landed].at(-1) } });
    expect(unproven.stderr).toContain("fetch failed. You may have paid. Look up transaction");
    tamper = (response) => response;
    const good = await cli(["pay", url, ...api, "--json"]);
    expect([good.code, JSON.parse(good.stdout)]).toEqual([0, expect.objectContaining({ status: 200, receiptValid: true, recovered: false })]);
  });

  describe("when the server's answer starts and never ends", () => {
    let stall: Awaited<ReturnType<typeof stallingServer>>;
    beforeEach(async () => {
      stall = await stallingServer();
      vi.useFakeTimers({ toFake: ["setTimeout"] });
      return () => {
        vi.useRealTimers();
        stall.close();
      };
    });

    it.each([402, 500])("gives up on HTTP %i, names the transaction, and lets the program end", async (status) => {
      tamper = () => stall.answer({ status });
      for (const json of [[], ["--json"]]) {
        const { code, stdout, stderr } = await stall.wait(cli(["pay", url, ...api, ...json]));
        const transaction = [...rpc.landed].at(-1);
        expect(code).toBe(5);
        expect(stderr).toContain(`You may have paid. Look up transaction ${transaction}`);
        if (json.length) expect(JSON.parse(stdout)).toMatchObject({ status, body: null, receiptValid: false, payment: { transaction } });
        else expect(stdout).toBe(status === 402 ? "" : '{"error":');
        if (json.length || status !== 402) expect(stderr).toContain("The server didn't finish its answer in time.");
        // An open connection would keep the program running.
        await vi.waitFor(() => expect(stall.open.size).toBe(0), { timeout: 2_000 });
      }
      expect(requests.filter((request) => request === "POST /report")).toHaveLength(2);
    }, 10_000);

    it.each([[500, 100_000], [200, 200_000]])("still prints a slow HTTP %i that ends", async (status, afterMs) => {
      tamper = (response) => stall.answer({ status, headers: { [HEADER_PQ402_RECEIPT]: response.headers.get(HEADER_PQ402_RECEIPT)! } });
      const { code, stdout } = await stall.wait(cli(["pay", url, ...api, "--json"]), { afterMs, body: '"none"}' });
      expect(code).toBe(status === 200 ? 0 : 5);
      expect(JSON.parse(stdout)).toMatchObject({ status, body: '{"error":"none"}', receiptValid: true });
    }, 10_000);
  });

  it("rejects a receipt that isn't from the facilitator, or isn't for this payment", async () => {
    const answers: Array<[string, (receipt: SignedDeliveryReceipt) => SignedDeliveryReceipt | null]> = [
      ["missing or unreadable", () => null],
      ["facilitator_key_mismatch", ({ fields }) => makeReceipt(13, fields)],
      ["invalid_receipt_signature", (receipt) => ({ ...receipt, fields: { ...receipt.fields, amount: "1" } })],
      ["for another transaction", ({ fields }) => makeReceipt(12, { ...fields, transaction: "cd".repeat(32) })],
      ["for another payer", ({ fields }) => makeReceipt(12, { ...fields, payer: ADDRESS })],
      ["for another network", ({ fields }) => makeReceipt(12, { ...fields, network: "other" })],
      ["for another recipient", ({ fields }) => makeReceipt(12, { ...fields, payTo: ADDRESS })],
      ["for another amount", ({ fields }) => makeReceipt(12, { ...fields, amount: "1" })],
    ];
    for (const [problem, change] of answers) {
      tamper = (response) => {
        const receipt = decodeHeaderJson<SignedDeliveryReceipt>(response.headers.get(HEADER_PQ402_RECEIPT)!);
        const headers = new Headers(response.headers);
        headers.set(HEADER_PQ402_RECEIPT, encodeHeaderJson(change(receipt)));
        return new Response(response.body, { headers });
      };
      const result = await cli(["pay", url, ...api]);
      expect([problem, result.code]).toEqual([problem, 5]);
      expect(result.stderr).toContain(problem);
      expect(result.stdout).toContain("paid");
    }
  });

  it("reports a settled payment whose request failed", async () => {
    tamper = ({ headers }) => new Response("broken", { status: 500, headers });
    const result = await cli(["pay", url, ...api]);
    expect([result.code, result.stdout]).toEqual([5, "broken"]);
    expect(result.stderr).toContain("The payment settled, but the request failed.");
  });

  it("refuses an existing --receipt file before paying", async () => {
    const receipt = join(dir, "receipt.json");
    writeFileSync(receipt, "keep");
    expect((await cli(["pay", url, ...api, "--receipt", receipt])).code).toBe(2);
    expect(readFileSync(receipt, "utf8")).toBe("keep");
    expect(requests).toEqual([]);
  });
});

/** The real program, as a child process, against a real HTTP server on this computer. */
describe("pq402 as a program", () => {
  const bin = fileURLToPath(new URL("../src/cli/bin.ts", import.meta.url));
  let origin: string;
  const server = createServer((req, res) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const headers = req.headers as Record<string, string>;
      const response = await backend(new Request(`${origin}${req.url}`, { method: req.method, headers, body }));
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    })();
  });
  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => server.close());

  function program(...args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
    const child = spawn(process.execPath, ["--import", "tsx", bin, ...args]);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (data) => (stdout += data));
    child.stderr.on("data", (data) => (stderr += data));
    return new Promise((resolve, reject) => {
      child.on("error", reject);
      child.on("close", (code) => resolve({ code, stdout, stderr }));
    });
  }

  it("pays with a temporary wallet, saves the receipt, and verifies it", async () => {
    const receipt = join(dir, "receipt.json");
    const paid = await program("pay", `${origin}/report`, "--api", `${origin}/api`, "--receipt", receipt);
    expect(paid.stderr).toContain("valid, signed by the facilitator for this payment");
    expect([paid.code, paid.stdout]).toEqual([0, "paid\u001b[31m null"]);
    expect(paid.stderr).toContain([...rpc.landed][0]);
    expect(requests).toEqual(["GET /report", "GET /api/status", "POST /api/demo/faucet", "POST /report"]);

    expect((await program("verify", receipt, "--key", trustedKey)).code).toBe(0);
    expect((await program("verify", receipt)).code).toBe(3);
    writeFileSync(receipt, readFileSync(receipt, "utf8").replace('"amount": "1000"', '"amount": "9000"'));
    expect((await program("verify", receipt, "--key", trustedKey)).code).toBe(1);
  });

  it("refuses a price over the limit without signing or sending anything", async () => {
    const receipt = join(dir, "receipt.json");
    const result = await program("pay", `${origin}/expensive`, "--api", `${origin}/api`, "--receipt", receipt);
    expect([result.code, result.stdout]).toEqual([4, ""]);
    expect(result.stderr).toContain("The server asked for 10000001 lamports; the limit is 10000000");
    expect(requests).toEqual(["GET /expensive"]);
    expect(rpc.sent).toEqual([]);
    expect(existsSync(receipt)).toBe(false);
  });

  it("doesn't pay a URL that redirects", async () => {
    const result = await program("pay", `${origin}/moved`, "--api", `${origin}/api`);
    expect(result.code).toBe(4);
    expect(result.stderr).toContain(`${origin}/report`);
    expect(requests).toEqual(["GET /moved", "GET /report"]);
  });
});
