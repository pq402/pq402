import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  blake3Hash,
  bytesToHex,
  isOnCurve,
  parseTransactionV2,
  verifyTypedSignature,
} from "../src/index.js";
import { base58Encode } from "../src/base58.js";
import * as constants from "../src/constants.js";
import { buildVector } from "./vector.js";

/** The documents make exact claims. These tests fail when the code stops matching them. */
const root = resolve(import.meta.dirname, "../../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    if (/^(node_modules|dist|target|\.next|\.git|\.vercel)$/.test(name)) return [];
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });

const vector = buildVector();
const hex = bytesToHex(vector.wire);

describe("WIRE-FORMAT.md", () => {
  const doc = read("docs/WIRE-FORMAT.md");

  it("publishes a vector the code reproduces", () => {
    const flat = doc.replace(/\s+/g, "");
    expect(flat).toContain(bytesToHex(vector.message));
    for (const value of [
      vector.transactionId,
      vector.indexKey,
      bytesToHex(blake3Hash(vector.wire)),
      `${base58Encode(vector.feePayer.address)}bump${vector.feePayer.bump}`,
      `${base58Encode(vector.payer.address)}bump${vector.payer.bump}`,
    ]) {
      expect(flat).toContain(value);
    }
    expect(vector.message).toHaveLength(164);
    expect(vector.wire).toHaveLength(7632);
  });

  /** Rows of a table whose first two columns are offset and length. */
  const rows = (heading: string) => {
    const section = doc.split(`\n## ${heading}\n`)[1]!.split("\n## ")[0]!;
    return [...section.matchAll(/^\| ([\d,]+) \| ([\d,]+) \| ([^|]+?) \|(?: ([^|]+?) \|)?$/gm)].map((m) => ({
      offset: Number(m[1]!.replace(",", "")),
      bytes: Number(m[2]!.replace(",", "")),
      value: m[4]?.match(/^`([0-9a-f ]+)`/)?.[1]?.replace(/ /g, ""),
    }));
  };
  const contiguous = (table: ReturnType<typeof rows>) => {
    let end = 0;
    for (const row of table) {
      expect(row.offset).toBe(end);
      end += row.bytes;
    }
    return end;
  };

  it("has a message table that covers every byte, with the values the code writes", () => {
    const table = rows("Message");
    expect(contiguous(table)).toBe(vector.message.length);
    const known = table.filter((row) => row.value);
    expect(known.length).toBeGreaterThan(12);
    for (const row of known) {
      expect(hex.slice(row.offset * 2, (row.offset + row.bytes) * 2)).toBe(row.value);
    }
  });

  it("has a signature table that covers every byte", () => {
    expect(contiguous(rows("Typed signature"))).toBe(constants.ML_DSA44_TYPED_SIGNATURE_LEN);
  });
});

describe("the claims behind it", () => {
  it("every signer address is off the Ed25519 curve", () => {
    expect(isOnCurve(vector.feePayer.address)).toBe(false);
    expect(isOnCurve(vector.payer.address)).toBe(false);
  });

  it("changing any byte of the message breaks both signatures or the format", () => {
    for (let i = 0; i < vector.message.length; i += 1) {
      const changed = vector.wire.slice();
      changed[i]! ^= 1;
      let accepted = false;
      try {
        const parsed = parseTransactionV2(changed);
        accepted = verifyTypedSignature(parsed, 0) || verifyTypedSignature(parsed, 1);
      } catch {
        // Refused by the parser.
      }
      expect(accepted, `byte ${i}`).toBe(false);
    }
  });

  it("a transaction cut at any point is refused", () => {
    for (let length = 0; length < vector.wire.length; length += 1) {
      expect(() => parseTransactionV2(vector.wire.subarray(0, length)), `${length} bytes`).toThrow();
    }
  });
});

it("every document and page about Bridge Mode says that Mainnet still uses Ed25519", () => {
  for (const path of [
    "README.md", "packages/sdk/README.md", "spec/README.md", "spec/openapi.yaml", "docs/PROTOCOL.md", "docs/THREAT-MODEL.md", "CHANGELOG.md", "AGENTS.md", "llms.txt", "examples/README.md", "examples/agent-client/README.md", "examples/agent-client/src/bridge.ts", "examples/qavvi-capsule-bridge/README.md", "examples/qavvi-capsule-bridge/index.ts", "examples/qavvi-capsule-bridge/agent.ts",
    "apps/web/CLAIMS.md", "apps/web/src/app/docs/page.tsx", "apps/web/src/content/docs/bridge.tsx", "apps/web/src/app/quantum/page.tsx", "apps/web/src/app/terms/page.tsx",
    "apps/web/src/content/home.ts", "apps/web/src/components/Footer.tsx", "apps/web/src/content/home-copy.ts", "apps/web/src/components/tools/StatusTool.tsx",
    // The homepage says it in Security and in the footer, whose text is in home-copy.ts.
    "apps/web/src/components/site/SecurityBand.tsx",
  ]) {
    expect(read(path), path).toContain(constants.BRIDGE_NOTICE);
  }
  // The homepage FAQ says the same in its own words.
  const faq = read("apps/web/src/components/site/FaqBand.tsx");
  expect(faq).toContain("The payment authorization and the archival receipt, both signed with ML-DSA-65.");
  expect(faq).toContain("The transfer itself settles with Ed25519, Solana’s standard signature.");
});

describe("PROTOCOL.md", () => {
  const doc = read("docs/PROTOCOL.md");

  it("explains every reason the code can return, and no others", () => {
    const source = [...walk(join(root, "packages/sdk/src")), ...walk(join(root, "apps/web/src/app/api/v1"))]
      .filter((path) => /(facilitator|bridge|verify|settle)/.test(path.slice(root.length)))
      .map((path) => readFileSync(path, "utf8"))
      .join("\n");
    const codes = new Set(
      [...source.matchAll(/(?:invalidReason:|errorReason:|reason:|fail\(|refuse\(|Refused\(|asRefusal\(error,|none\(|(?:NOT_FOUND|UNKNOWN|UNREADABLE|UNAVAILABLE) = \[)\s*"([a-z0-9_]+)"/g)].map((m) => m[1]!),
    );
    codes.delete("");
    // Named constants in the facilitator for standard payments.
    for (const m of source.matchAll(/"(invalid_exact_svm_transaction_\w+)"/g)) codes.add(m[1]!);
    // The other parts have a section each. Every quoted code in their files counts.
    const parts = ["encryption", "sessions", "webhooks", "agents", "receipts"].map((name) => `packages/sdk/src/${name}`);
    const files = [
      ...parts.flatMap((dir) => walk(join(root, dir))),
      ...walk(join(root, "apps/web/src/app/api/v1/sessions")),
      ...["qavvi/binding", "qavvi/verdict", "qavvi/edgenet", "middleware/charge", "middleware/next", "middleware/hono", "middleware/express", "middleware/drop-in"].map((name) => join(root, `packages/sdk/src/${name}.ts`)),
      ...walk(join(root, "packages/sdk/src/checkout")),
      ...["pay", "checkout"].flatMap((dir) => walk(join(root, "apps/web/src/app/api/v1", dir))),
      ...["pay-chain", "pay-checkout", "pay-dashboard", "pay-http", "pay-input", "pay-order", "pay-qr", "pay-refusal", "pay-settle", "pay-state", "pay-vault", "pay-webhook", "ssrf"].map((name) => join(root, `apps/web/src/lib/${name}.ts`)),
      ...["session", "session-http", "session-refund", "check-batch", "agent-mainnet"].map((name) => join(root, `apps/web/src/lib/${name}.ts`)),
    ];
    const notCodes = ["pay_and_fetch"];
    for (const file of files) for (const m of readFileSync(file, "utf8").matchAll(/["']([a-z0-9]+(?:_[a-z0-9]+)+)["']/g)) if (!notCodes.includes(m[1]!)) codes.add(m[1]!);
    for (const m of readFileSync(join(root, "packages/sdk/src/agents/payer.ts"), "utf8").split("const MESSAGES = {")[1]!.split("\n}")[0]!.matchAll(/^ {2}(\w+):/gm)) codes.add(m[1]!);
    for (const m of readFileSync(join(root, "apps/web/src/lib/session.ts"), "utf8").split("const REFUSALS = {")[1]!.split("\n}")[0]!.matchAll(/^ {2}(\w+):/gm)) codes.add(m[1]!);
    expect(codes.size).toBeGreaterThan(25);
    const documented = new Set(
      [...doc.split("\n## Errors\n")[1]!.split("\n## ")[0]!.matchAll(/`([a-z0-9]+(?:_[a-z0-9]+)+)`/g)].map((m) => m[1]!),
    );
    // PQ402 Pay names the field in the code, and the table explains `invalid_<field>` once.
    expect(doc).toContain("| `invalid_<field>`");
    const input = readFileSync(join(root, "spec/openapi.yaml"), "utf8").split("    PayInputProblem:\n")[1]!.split("]")[0]!;
    const fieldCodes = new Set(input.match(/\binvalid_\w+/g));
    // x402's own codes have a section that explains them by how they start. The API document lists each.
    const standard = doc.split("\n### Codes of standard payments\n")[1]!.split("\n### ")[0]!;
    const listed = new Set(readFileSync(join(root, "spec/openapi.yaml"), "utf8").split("    StandardReason:\n")[1]!.split("\n\n")[0]!.match(/\w+(?=\n|$)/g));
    const isStandard = (code: string) => listed.has(code) && (/^(invalid_exact_svm|split|unsupported)_/.test(code) || standard.includes(`\`${code}\``));
    expect([...codes].filter((code) => !documented.has(code) && !fieldCodes.has(code) && !isStandard(code))).toEqual([]);
    expect([...documented].filter((code) => !codes.has(code))).toEqual([]);
  });

  it("uses the header, network and domain names the code uses", () => {
    const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
    for (const name of [
      constants.HEADER_PAYMENT_REQUIRED,
      constants.HEADER_PAYMENT_SIGNATURE,
      constants.HEADER_PAYMENT_RESPONSE,
      constants.HEADER_PQ402_RECEIPT,
      constants.HEADER_PQ402_TRANSACTION,
      constants.NETWORK_EDGENET_PQ,
      constants.NETWORK_LOCAL_SIM,
      constants.NETWORK_MAINNET_BRIDGE,
      constants.BRIDGE_AUTH_DOMAIN,
      constants.BRIDGE_RECEIPT_DOMAIN,
      decode(constants.BRIDGE_CONTEXT),
      decode(constants.RECEIPT_CONTEXT),
    ]) {
      expect(doc).toContain(name);
    }
  });
});

it("every relative link in the documents points to a real file and heading", () => {
  const slug = (heading: string) => heading.toLowerCase().replace(/[^\w\- ]/g, "").trim().replace(/ /g, "-");
  const broken: string[] = [];
  for (const path of walk(root).filter((name) => name.endsWith(".md"))) {
    for (const [, target] of readFileSync(path, "utf8").matchAll(/\]\((?!https?:|mailto:)([^)\s]+)\)/g)) {
      const [file, anchor] = target!.split("#") as [string, string | undefined];
      const full = file ? resolve(dirname(path), file) : path;
      const ok =
        existsSync(full) &&
        (!anchor || [...readFileSync(full, "utf8").matchAll(/^#+ (.+)$/gm)].some((m) => slug(m[1]!) === anchor));
      if (!ok) broken.push(`${path.slice(root.length + 1)} -> ${target}`);
    }
  }
  expect(broken).toEqual([]);
});
