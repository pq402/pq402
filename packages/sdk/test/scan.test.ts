import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Io } from "../src/cli/io.js";
import { run } from "../src/cli/run.js";
import { LIMITS } from "../src/cli/scan/files.js";
import { lex, numberValue } from "../src/cli/scan/lex.js";
import { codeSpan, failure, report } from "../src/cli/scan/report.js";
import { checkSource, RULES, type RuleId } from "../src/cli/scan/rules.js";
import { isTestPath, scan, scoreOf, type Finding } from "../src/cli/scan/scan.js";

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/scan/${name}`, import.meta.url));
const found = (root: string) => scan(root).findings.map(({ rule, file, line, inTest }) => `${rule} ${file}:${line}${inTest ? " test" : ""}`);

const SOLANA = '{ "dependencies": { "@solana/web3.js": "^3.0.0" } }';
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pq402-scan-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
function write(files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}
const js = (source: string) => checkSource(source, "js", { solana: true, test: false }).hits.map(({ rule }) => rule);
const rs = (source: string) => checkSource(source, "rs", { solana: true, test: false }).hits.map(({ rule }) => rule);

async function cli(...args: string[]) {
  const output = { out: "", err: "" };
  const io: Io = {
    fetch: () => Promise.reject(new Error("The scan used the network")),
    stdout: (data) => void (output.out += String(data)),
    stderr: (text) => void (output.err += text),
    stdin: () => Promise.resolve(""),
    untilStopped: () => Promise.resolve(),
  };
  return { code: await run(["scan", ...args], io), ...output };
}

describe("fixtures", () => {
  it("finds every rule in an app with old assumptions", () => {
    expect(found(fixture("legacy-app"))).toEqual([
      "rpc-block-version-0 src/rpc.ts:4",
      "rpc-version-0 src/rpc.ts:10",
      "rpc-version-1 src/rpc.ts:15",
      "legacy-size-limit program/src/lib.rs:6",
      "legacy-size-limit program/src/lib.rs:30 test",
      "legacy-size-limit src/size.ts:3",
      "legacy-size-limit src/size.ts:4",
      "legacy-size-limit src/size.ts:5",
      "legacy-size-limit src/size.ts:8",
      "legacy-size-limit tests/size.ts:3 test",
      "v1-size-limit src/size-v1.ts:3",
      "version-byte program/src/lib.rs:11",
      "version-byte src/parse.ts:6",
      "signature-length src/parse.ts:10",
      "signature-length src/parse.ts:14",
      "first-signature-id src/rpc.ts:12",
      "curve-check src/parse.ts:19",
      "ata-owner-curve src/parse.ts:23",
      "ed25519-verify program/src/lib.rs:21",
      "ed25519-verify src/parse.ts:15",
      "ed25519-program program/src/lib.rs:17",
      "ed25519-program src/wallet.ts:8",
      "wallet-versions src/wallet.ts:4",
      "x402-svm package.json:8",
      "ed25519-signing src/wallet.ts:5",
    ]);
    const rules = new Set(scan(fixture("legacy-app")).findings.map(({ rule }) => rule));
    expect([...rules].sort()).toEqual(Object.keys(RULES).sort());
  });

  it("finds nothing in an app that handles every version", () => {
    expect(found(fixture("ready-app"))).toEqual([]);
    expect(scan(fixture("ready-app"))).toMatchObject({ score: 100, complete: true });
  });

  it("gives no score to code that has nothing to do with Solana", () => {
    expect(scan(fixture("not-solana"))).toMatchObject({ score: null, findings: [], scanned: 2 });
  });

  it("hides only the rules that an ignore comment names", () => {
    const result = scan(fixture("ignores"));
    expect(result.findings.map(({ line }) => line)).toEqual([4, 5]);
    expect(result).toMatchObject({ suppressed: 2, unknownRules: 1 });
  });
});

describe("tokens", () => {
  const texts = (source: string, language: "js" | "rs" = "js") => lex(source, language).tokens.map(({ text }) => text);

  it("keeps comments, strings and regular expressions apart from code", () => {
    expect(texts("a /* 1232 */ 'b // c' `x${y + `${z}`}w` // d")).toEqual(["a", "b // c", "x", "y", "+", "", "z", "", "w"]);
    expect(texts("x = /[/'\"]+/g; y / 2 / z")).toEqual(["x", "=", "", "g", ";", "y", "/", "2", "/", "z"]);
    expect(texts("<p>Don't</p>; ok")).toContain("ok");
    expect(texts("<A b={c} />; ok")).toContain("ok");
  });

  it("reads Rust's strings, lifetimes, characters and nested comments", () => {
    expect(texts(`fn a<'a>(b: &'a str) { '"'; b"c\\"d"; r#"e " f"#; '\\x41' } /* /* */ */ g`, "rs")).toEqual(
      ["fn", "a", "<", "'", "a", ">", "(", "b", ":", "&", "'", "a", "str", ")", "{", `'"'`, ";", 'c\\"d', ";", 'e " f', ";", "'\\x41'", "}", "g"],
    );
  });

  it("counts lines through every kind of token", () => {
    const { tokens } = lex("/*\n*/`\n${a}\n`\nb", "js");
    expect(tokens.find(({ text }) => text === "a")!.line).toBe(3);
    expect(tokens.at(-1)).toMatchObject({ text: "b", line: 5 });
  });

  it("reads numbers the way each language writes them", () => {
    expect(["1_232", "1232n", "1232usize", "0x81", "0x81u8", "0b10000001", "4_096_u64"].map(numberValue)).toEqual([1232, 1232, 1232, 129, 129, 129, 4096]);
  });

  it("stays fast and never throws on hostile input", () => {
    const started = performance.now();
    for (const piece of ["'\\", '"\\', "/[", "`${", "/*", "{", "(", "r#\"", "b'", "constructor.__proto__(", "import {", "getBlock({"]) {
      const source = piece.repeat(60_000 / piece.length);
      for (const language of ["js", "rs"] as const) checkSource(source, language, { solana: true, test: false });
    }
    expect(performance.now() - started).toBeLessThan(20_000);
  }, 30_000);
});

describe("rules", () => {
  it.each<[RuleId | null, string]>([
    [null, "const PORT = 1232;"],
    [null, "const MAX_LEGACY_TX_BYTES = 1232;"],
    [null, "log(`over ${PACKET_DATA_SIZE} bytes`);"],
    [null, "const PAGE_SIZE = 4096;"],
    ["v1-size-limit", "const MAX_TX_SIZE = 4096;"],
    [null, "if (statusByte === 129) x();"],
    [null, "sdk.build({ maxSupportedTransactionVersion: 0 });"],
    ["rpc-version-0", "rpc.getTransaction(id, { maxSupportedTransactionVersion: 0 });"],
    ["rpc-version-0", "const options = { commitment, maxSupportedTransactionVersion: 0 };"],
    [null, "tx.signatures[0] = signature;"],
    [null, "tx.signatures[0].publicKey;"],
    [null, "multisig.signatures[0];"],
    [null, "const [first] = await rpc.getSignaturesForAddress(a); signatures[0];"],
    [null, "import { secp256k1 } from '@noble/curves/secp256k1'; if (signature.length !== 64) x();"],
    [null, "class A { static isOnCurve(key: Bytes): boolean { return true; } }"],
    [null, "[a, 'Ed25519SigVerify111111111111111111111111111', b]"],
    ["ed25519-verify", "import { verify as check } from '@noble/ed25519'; check(s, m, k);"],
    ["ed25519-verify", "crypto.subtle.verify('Ed25519', key, s, m);"],
    [null, "import { verify } from 'jsonwebtoken'; verify(token, key);"],
    [null, "import { getAssociatedTokenAddress } from './mine'; getAssociatedTokenAddress(a, b);"],
    ["ata-owner-curve", "import { getAssociatedTokenAddress as ata } from '@solana/spl-token'; ata(f(a, b), c, false);"],
    [null, "import { getAssociatedTokenAddress } from '@solana/spl-token'; getAssociatedTokenAddress(a, b, allow);"],
    [null, "import { getAssociatedTokenAddress } from '@solana/spl-token'; getAssociatedTokenAddress(...args);"],
  ])("%s: %s", (rule, source) => {
    expect(js(source)).toEqual(rule ? [rule] : []);
  });

  it("reads Rust configs and derivations", () => {
    expect(rs("rpc.get_block_with_config(s, RpcBlockConfig { max_supported_transaction_version: Some(0), ..x })")).toEqual(["rpc-block-version-0"]);
    expect(rs("let c = RpcTransactionConfig { max_supported_transaction_version: Some(1) };")).toEqual(["rpc-version-1"]);
    expect(rs("fn create_program_address() { if is_on_curve(hash) { return None; } }")).toEqual([]);
    expect(rs("struct CrdsData; const M: usize = PACKET_DATA_SIZE - 44;")).toEqual([]);
  });

  it("explains every rule, with a source", () => {
    for (const [id, rule] of Object.entries(RULES)) {
      expect(id).toMatch(/^[a-z\d-]+$/);
      expect(rule.link).toMatch(/^https:\/\/(?:github\.com\/solana-foundation|solana\.com|www\.npmjs\.com)\//);
      expect(rule.why.length + rule.fix.length).toBeGreaterThan(80);
    }
  });

  it("are all in the document, with their severity", () => {
    const text = readFileSync(new URL("../../../docs/READINESS-SCAN.md", import.meta.url), "utf8");
    for (const [id, { title, severity, when, link }] of Object.entries(RULES)) {
      expect(text).toContain(`| \`${id}\` | ${title} | ${severity} | ${when === "now" ? "Now" : "After activation"} | [Source](${link}) |`);
    }
  });

  it("never repeats text from the code, which may hold a secret key", () => {
    write({ "package.json": SOLANA, "a.ts": 'const k = Keypair.fromSecretKey(decode("SECRETSECRET")); const MAX_TX_SIZE = 1232;' });
    for (const format of ["text", "markdown", "json"] as const) expect(report(scan(dir), format)).not.toContain("SECRET");
  });
});

describe("score", () => {
  const finding = (rule: RuleId, file: string, inTest = false): Finding => ({ rule, file, line: 1, found: "", inTest, severity: RULES[rule].severity, when: RULES[rule].when });

  it("counts each rule once, then a little for each further file, up to a limit", () => {
    expect(scoreOf([])).toBe(100);
    expect(scoreOf([finding("rpc-block-version-0", "a")])).toBe(80);
    expect(scoreOf([finding("version-byte", "a"), finding("version-byte", "a")])).toBe(90);
    expect(scoreOf([finding("version-byte", "a"), finding("version-byte", "b")])).toBe(88);
    expect(scoreOf(Array.from({ length: 50 }, (_, i) => finding("version-byte", String(i))))).toBe(80);
    expect(scoreOf([finding("v1-size-limit", "a")])).toBe(96);
    expect(scoreOf([finding("ed25519-signing", "a"), finding("version-byte", "b", true)])).toBe(100);
  });

  it("never goes under 0", () => {
    const all = (Object.keys(RULES) as RuleId[]).flatMap((rule) => Array.from({ length: 9 }, (_, i) => finding(rule, String(i))));
    expect(scoreOf(all)).toBe(0);
  });

  it("knows tests by their path", () => {
    expect(["a.test.ts", "tests/a.rs", "src/__tests__/a.ts", "a/b_test.rs", "x.stories.tsx", "test.ts"].every(isTestPath)).toBe(true);
    expect(["contest.ts", "src/latest.rs", "attest/a.ts", "test-utils-x/a.ts"].some(isTestPath)).toBe(false);
  });
});

describe("files", () => {
  const big = "export const MAX_TX_SIZE = 1232;\n";

  it("skips dependencies, build output and hidden directories", () => {
    write({ "package.json": SOLANA, "a.ts": big, "node_modules/x/a.ts": big, "target/a.rs": big, ".git/a.ts": big, "dist/a.js": big, "a.d.ts": big, "a.min.js": big, "a.txt": big });
    expect(found(dir)).toEqual(["legacy-size-limit a.ts:1"]);
  });

  it("follows the common part of .gitignore", () => {
    const names = ["gen/a.ts", "src/gen/a.ts", "root.ts", "src/root.ts", "src/x.gen.ts", "src/keep.gen.ts", "deep/a/b/c.ts", "all/x/y.ts", "src/local.ts", "one1.ts", "#hash.ts"];
    write({
      "package.json": SOLANA,
      ".gitignore": "# comment\n\ngen/\n/root.ts\n*.gen.ts\n!keep.gen.ts\ndeep/**/c.ts\nall/**\none?.ts\n\\#hash.ts\n",
      "src/.gitignore": "/local.ts\n",
      ...Object.fromEntries(names.map((name) => [name, big])),
    });
    expect(found(dir)).toEqual(["legacy-size-limit src/keep.gen.ts:1", "legacy-size-limit src/root.ts:1"]);
  });

  it("isn't slowed down by a hostile .gitignore", () => {
    write({ "package.json": SOLANA, ".gitignore": `${"*a".repeat(400)}b\n${"**/a/".repeat(150)}b\n`.repeat(20), [`${"a".repeat(200)}.ts`]: big });
    const started = performance.now();
    expect(found(dir)).toHaveLength(1);
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  it("isn't slowed down by long runs of spaces in .gitignore", () => {
    write({ "package.json": SOLANA, ".gitignore": `${" ".repeat(1_000_000)}x\ngen/  \t\nkept\\  \n`, "gen/a.ts": big, "kept /a.ts": big, "kept/a.ts": big });
    const started = performance.now();
    expect(found(dir)).toEqual(["legacy-size-limit kept/a.ts:1"]);
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  it("never follows a symbolic link", () => {
    const outside = mkdtempSync(join(tmpdir(), "pq402-outside-"));
    try {
      writeFileSync(join(outside, "secret.ts"), big);
      write({ "package.json": SOLANA });
      symlinkSync(join(outside, "secret.ts"), join(dir, "file.ts"));
      symlinkSync(outside, join(dir, "directory"));
      symlinkSync(dir, join(dir, "loop"));
      expect(found(dir)).toEqual([]);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("says when files were left out, and then can't pass a limit", () => {
    write({ "package.json": SOLANA, "a.ts": `//${"\n".repeat(LIMITS.fileBytes)}`, "b.ts": `x = "${"y".repeat(LIMITS.lineLength)}"` });
    const result = scan(dir);
    expect(result).toMatchObject({ score: 100, complete: false, skipped: { large: 1, bundled: 1, unreadable: 0 } });
    expect(failure(result, 0)).toMatch(/incomplete/);
    expect(report(result, "text")).toContain("Findings may be missing");
  });
});

describe("reports", () => {
  it("gives the same bytes from any place", () => {
    write({ "b/package.json": SOLANA, "b/z.ts": "const MAX_TX_SIZE = 1232;", "b/Z.ts": "const MAX_TX_SIZE = 1232;" });
    write({ "c/d/package.json": SOLANA, "c/d/Z2.ts": "", "c/d/z.ts": "const MAX_TX_SIZE = 1232;" });
    for (const format of ["text", "markdown", "json"] as const) {
      const text = report(scan(fixture("legacy-app")), format);
      expect(report(scan(fixture("legacy-app")), format)).toBe(text);
      expect(text).not.toContain(fixture(""));
      expect(text).toContain("isn't an audit");
      expect(text).toContain("Mainnet doesn't run TransactionV2 yet");
    }
  });

  it("lets no file name add Markdown, a line or a workflow command", () => {
    const name = "`](x)<img src=x>\n::error::`` \u202e##[error].ts";
    write({ "package.json": SOLANA, [name]: "const MAX_TX_SIZE = 1232;" });
    const markdown = report(scan(dir), "markdown");
    expect(markdown).toContain("- ``` `](x)<img src=x>?::error::`` ?##[error].ts:1 ```: 1232");
    expect(report(scan(dir), "text")).not.toMatch(/^\s*::/m);
    expect(JSON.parse(report(scan(dir), "json")).findings[0].file).toBe(name);
    expect(codeSpan("a")).toBe("`a`");
  });
});

describe("pq402 scan", () => {
  it("prints a report and always exits with 0 without a limit", async () => {
    const { code, out, err } = await cli(fixture("legacy-app"));
    expect({ code, err }).toEqual({ code: 0, err: "" });
    expect(out).toContain("src/parse.ts:14");
  });

  it("fails under a limit", async () => {
    expect(await cli(fixture("legacy-app"), "--fail-under", "50")).toMatchObject({ code: 1, err: expect.stringContaining("under the limit of 50") });
    expect((await cli(fixture("ready-app"), "--fail-under", "100")).code).toBe(0);
    expect((await cli(fixture("not-solana"), "--fail-under", "0")).code).toBe(1);
  });

  it("writes the report to a file", async () => {
    const file = join(dir, "report.json");
    expect(await cli(fixture("legacy-app"), "--format", "json", "--output", file)).toEqual({ code: 0, out: "", err: "" });
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ format: 1, complete: true });
  });

  it("refuses wrong usage", async () => {
    for (const args of [["a", "b"], ["--format", "xml"], ["--fail-under", "101"], ["--fail-under", "x"], ["--nope"], [join(dir, "missing")], [dir]]) {
      expect((await cli(...args)).code, args.join(" ")).toBe(2);
    }
  });
});

describe("the GitHub Action", () => {
  const action = fileURLToPath(new URL("../../../.github/actions/solana3-scan/scan.mjs", import.meta.url));
  const act = (env: Record<string, string>) => {
    const files = { GITHUB_OUTPUT: join(dir, "output"), GITHUB_STEP_SUMMARY: join(dir, "summary"), RUNNER_TEMP: dir, GITHUB_WORKSPACE: fixture("") };
    for (const file of [files.GITHUB_OUTPUT, files.GITHUB_STEP_SUMMARY]) writeFileSync(file, "");
    let code = 0;
    let log: string;
    try {
      log = execFileSync(process.execPath, [action], { env: { PATH: process.env.PATH, ...files, ...env }, encoding: "utf8" });
    } catch (error) {
      ({ status: code, stdout: log } = error as { status: number; stdout: string });
    }
    return { code, log, output: readFileSync(files.GITHUB_OUTPUT, "utf8"), summary: readFileSync(files.GITHUB_STEP_SUMMARY, "utf8") };
  };

  it("matches its source", () => {
    execFileSync(process.execPath, [fileURLToPath(new URL("../../../scripts/build-scan-action.mjs", import.meta.url)), "--check"]);
  });

  it("writes the summary, the outputs and the report", () => {
    const { code, output, summary } = act({ SCAN_PATH: "legacy-app", SCAN_FORMAT: "json" });
    const result = scan(fixture("legacy-app"));
    expect(code).toBe(0);
    expect(output).toBe(`score=${result.score}\nfindings=${result.counts.high + result.counts.medium + result.counts.low}\nreport=${join(dir, "solana3-scan-report")}\n`);
    expect(summary).toBe(report(result, "markdown"));
    expect(readFileSync(join(dir, "solana3-scan-report"), "utf8")).toBe(report(result, "json"));
  });

  it("fails under the limit, and passes at it", () => {
    expect(act({ SCAN_PATH: "legacy-app", SCAN_FAIL_UNDER: "60" })).toMatchObject({ code: 1, log: expect.stringContaining("::error title=") });
    expect(act({ SCAN_PATH: "ready-app", SCAN_FAIL_UNDER: "100" }).code).toBe(0);
  });

  it("refuses paths outside the workspace and bad inputs, and never prints them", () => {
    const wrong: Array<Record<string, string>> = [{ SCAN_PATH: ".." }, { SCAN_PATH: "/" }, { SCAN_PATH: "x\n::error::pwned" }, { SCAN_FORMAT: "$(id)" }, { SCAN_FAIL_UNDER: "1; id" }];
    for (const env of wrong) {
      const { code, log, output } = act({ SCAN_PATH: "ready-app", ...env });
      expect({ code, output }).toEqual({ code: 1, output: "" });
      expect(log).not.toMatch(/pwned|\bid\b/);
      expect(log.trim().split("\n")).toHaveLength(1);
    }
  });
});
