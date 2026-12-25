import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  agentFromKeypair, base58Encode, buildDualSignedPaymentMessage, bytesToBase64, bytesToHex, deriveMlDsa44Keypair, deriveMlDsa65Keypair,
  encodeHeaderJson, signDeliveryReceipt, signTransactionV2Message, serializeTransactionV2, unsignedTypedSignatures,
} from "@pq402xyz/sdk";
import { toCurl } from "@/lib/playground";
import { groups, legal, pages } from "@/content/site-map";
import * as home from "@/content/home";
import { decodeWire, inspectTransaction, type ChainTransaction } from "@/lib/inspect";
import { parseReceipt, verifyInput } from "@/lib/verify-proof";

const seed = (n: number) => new Uint8Array(32).fill(n);
const fee = agentFromKeypair(deriveMlDsa44Keypair(seed(1)));
const agent = agentFromKeypair(deriveMlDsa44Keypair(seed(2)));
const issuer = deriveMlDsa65Keypair(seed(3));
const { message } = buildDualSignedPaymentMessage({ feePayer: fee.address, payer: agent.address, payTo: fee.address, lamports: 1000n, recentBlockhash: seed(9) });
const wire = signTransactionV2Message(message, [fee, agent]);
const inspected = inspectTransaction(wire);

const makeReceipt = (over: Partial<Record<string, string>> = {}, key = issuer) => signDeliveryReceipt({
  mode: "solana-edgenet-pq", network: "solana-edgenet-pq", transaction: inspected.id, payer: base58Encode(agent.address), payTo: base58Encode(fee.address),
  amount: "1000", asset: "SOL", resource: "https://pq402.com/api/v1/demo/protected", settledAt: "2026-12-23T00:00:00.000Z", ...over,
}, key);
const chain = (over: Partial<ChainTransaction> = {}): ChainTransaction => ({ slot: 7, blockTime: 1, failed: false, wire, ...over });
const deps = { issuerKey: async () => bytesToBase64(issuer.publicKey), lookup: async () => chain() };
const stateOf = (proof: Awaited<ReturnType<typeof verifyInput>>, label: string) => proof.checks.find((c) => c.label === label)?.state;

describe("inspector", () => {
  it("accounts for every byte of a payment", () => {
    expect(inspected.total).toBe(7632);
    expect(inspected.messageBytes).toBe(164);
    expect(inspected.signatureBytes).toBe(7468);
    expect(inspected.signatures.map((s) => [s.bytes, s.state])).toEqual([[3734, "valid"], [3734, "valid"]]);
    expect(inspected.ed25519Signers).toBe(0);
    let offset = 0;
    for (const s of inspected.segments) { expect(s.offset).toBe(offset); offset += s.length; }
    expect(offset).toBe(wire.length);
  });
  it("reads base64, hex and whitespace, and refuses the rest", () => {
    expect(bytesToHex(decodeWire(bytesToBase64(wire)))).toBe(bytesToHex(wire));
    expect(bytesToHex(decodeWire(`0x${bytesToHex(wire)}\n`))).toBe(bytesToHex(wire));
    expect(() => decodeWire("not a transaction!")).toThrow();
    expect(() => decodeWire("  ")).toThrow();
  });
  it("tells unsigned and tampered signatures apart", () => {
    const unsigned = inspectTransaction(serializeTransactionV2(message, unsignedTypedSignatures([fee, agent])));
    expect(unsigned.signatures.map((s) => s.state)).toEqual(["unsigned", "unsigned"]);
    const bad = wire.slice(); bad[bad.length - 1]! ^= 1;
    expect(inspectTransaction(bad).signatures.map((s) => s.state)).toEqual(["valid", "invalid"]);
  });
  it("throws on truncated input at every length", () => {
    for (let n = 0; n < 400; n += 1) expect(() => inspectTransaction(wire.slice(0, n))).toThrow();
  });
});

describe("verify page", () => {
  it("passes a genuine receipt, in each accepted form", async () => {
    const receipt = makeReceipt();
    for (const input of [JSON.stringify(receipt), JSON.stringify({ ok: true, receipt }), encodeHeaderJson(receipt)]) {
      const proof = await verifyInput(input, deps);
      expect(proof.checks.map((c) => c.state)).toEqual(["pass", "pass", "pass", "pass", "pass", "pass"]);
      expect(proof.ok).toBe(true);
    }
  });
  it("fails an edited receipt", async () => {
    const receipt = makeReceipt();
    receipt.fields.amount = "9999";
    const proof = await verifyInput(JSON.stringify(receipt), deps);
    expect(proof.ok).toBe(false);
    expect(proof.checks).toHaveLength(1);
  });
  it("fails a validly signed receipt from someone else", async () => {
    const proof = await verifyInput(JSON.stringify(makeReceipt({}, deriveMlDsa65Keypair(seed(4)))), deps);
    expect(stateOf(proof, "ML-DSA-65 signature")).toBe("pass");
    expect(stateOf(proof, "Issued by PQ402")).toBe("fail");
    expect(proof.ok).toBe(false);
  });
  it("fails when the chain disagrees or has no record", async () => {
    expect(stateOf(await verifyInput(JSON.stringify(makeReceipt({ amount: "5000" })), deps), "Payment details")).toBe("fail");
    expect((await verifyInput(JSON.stringify(makeReceipt()), { ...deps, lookup: async () => null })).ok).toBe(false);
    expect((await verifyInput(JSON.stringify(makeReceipt()), { ...deps, lookup: async () => chain({ failed: true }) })).ok).toBe(false);
  });
  it("never reports success when a check could not run", async () => {
    const offline = async () => { throw new Error("offline"); };
    expect((await verifyInput(JSON.stringify(makeReceipt()), { ...deps, issuerKey: offline })).ok).toBe(false);
    expect((await verifyInput(JSON.stringify(makeReceipt()), { ...deps, lookup: offline })).ok).toBe(false);
  });
  it("checks a bare transaction ID against its own bytes", async () => {
    expect((await verifyInput(inspected.id, deps)).ok).toBe(true);
    expect((await verifyInput(inspected.id.toUpperCase(), deps)).ok).toBe(true);
    const other = await verifyInput("a".repeat(64), deps);
    expect(stateOf(other, "BLAKE3 ID")).toBe("fail");
    expect(other.ok).toBe(false);
  });
  it("explains input that is not a receipt", () => {
    for (const bad of ["hello", "{}", "null", "[]", '{"receipt":{}}', "1"]) expect(() => parseReceipt(bad)).toThrow(/receipt|transaction ID/i);
  });
});

describe("playground curl", () => {
  it("quotes the body so pasted text cannot run", () => {
    expect(toCurl("status", "")).toBe("curl https://pq402.com/api/v1/status");
    expect(toCurl("verify", `{"a":"'; rm -rf ~ #"}`)).toContain(`--data '{"a":"'\\''; rm -rf ~ #"}'`);
  });
});

describe("links", () => {
  const src = resolve(import.meta.dirname, "../src");
  const read = (file: string) => readFileSync(resolve(src, file), "utf8");
  it("every internal link has a page and an anchor", () => {
    const files = ["content/home.ts", "content/site-map.ts", ...Object.keys(pages).map((p) => `app/${p}/page.tsx`), "components/Footer.tsx", "components/Demo.tsx", "components/LiveFeed.tsx", "components/tools/StatusTool.tsx"];
    const homeIds = ["Hero", "Questions", "Services", "Features", "Flow", "Demo", "Budget", "Networks", "LiveFeed", "Benchmarks", "Roadmap", "Compare"].map((c) => read(`components/${c}.tsx`)).join("") + read("app/layout.tsx");
    const problems: string[] = [];
    for (const file of files) {
      for (const [, href] of read(file).matchAll(/(?:href="|'|")((?:\/|#)[a-z][a-z0-9/-]*(?:#[a-z0-9-]+)?|\/#[a-z0-9-]+)["']/g)) {
        if (!href || /^\/(api|supported|settle|demo|feed|discovery)/.test(href)) continue;
        const [path = "", hash] = href.split("#");
        const own = path === "" ? (file.startsWith("app/") ? file : "home") : path === "/" ? "home" : `app${path}/page.tsx`;
        if (own !== "home" && !existsSync(resolve(src, own))) problems.push(`${file}: ${href}`);
        else if (hash && hash !== "top" && !(own === "home" ? homeIds : read(own) + (read(own).includes("<LiveFeed") ? read("components/LiveFeed.tsx") : "")).includes(`id="${hash}"`)) problems.push(`${file}: ${href}`);
      }
    }
    expect(problems).toEqual([]);
  });
  it("offers three footer columns and lists every page", () => {
    expect(groups.map((g) => g.title)).toEqual(["Tools", "Developers", "Network"]);
    expect(groups.map((g) => g.links.length)).toEqual([6, 7, 3]);
    const linked = new Set([...groups.flatMap((g) => g.links), ...legal].map((l) => l.href));
    for (const page of Object.values(pages)) expect(linked.has(page.path)).toBe(true);
    expect(home.cta.href).toBe("/check");
    expect(home.closing.action.href).toBe("/playground");
    const official = ["https://x.com/pq402dev", "https://github.com/pq402/pq402", "https://www.npmjs.com/package/@pq402xyz/sdk", "https://crates.io/crates/pq402-wire"];
    expect(home.socials.map((l) => l.href)).toEqual(official);
    expect(read("app/layout.tsx")).toContain("sameAs: [X, GITHUB, NPM, CRATE]");
  });
});
