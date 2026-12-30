import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  agentFromKeypair, base58Encode, buildDualSignedPaymentMessage, bytesToBase64, bytesToHex, deriveMlDsa44Keypair, deriveMlDsa65Keypair,
  encodeHeaderJson, signDeliveryReceipt, signTransactionV2Message, serializeTransactionV2, unsignedTypedSignatures,
} from "@pq402xyz/sdk";
import { toCurl } from "@/lib/playground";
import { tokenConfig } from "@/config/token";
import { docContent } from "@/content/docs/pages";
import { GITHUB, groups, legal, MCP_NPM, pages } from "@/content/site-map";
import { markdown } from "@/lib/docs";
import * as home from "@/content/home";
import { decodeWire, inspectTransaction, type ChainTransaction } from "@/lib/inspect";
import { parseReceipt } from "@/lib/receipt-link";
import { checkOnEdgenet, verifyInput } from "@/lib/verify-proof";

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
const deps = { issuerKey: bytesToBase64(issuer.publicKey), lookup: async () => chain() };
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
      expect(proof.checks.map((c) => c.state)).toEqual(["pass", "pass", "pass"]);
      expect(proof.ok).toBe(true);
    }
  });
  it("matches a receipt with its transaction, only when asked", async () => {
    const proof = await checkOnEdgenet(makeReceipt(), deps.lookup);
    expect(proof.checks.map((c) => c.state)).toEqual(["pass", "pass", "pass", "pass"]);
    expect(proof.ok).toBe(true);
  });
  it("fails when the chain disagrees or has no record", async () => {
    for (const over of [{ amount: "5000" }, { amount: "-1" }, { amount: "" }, { payer: "someone" }, { payTo: "someone" }]) {
      const proof = await checkOnEdgenet(makeReceipt(over), deps.lookup);
      expect(stateOf(proof, "Payment details")).toBe("fail");
      expect(proof.ok).toBe(false);
    }
    expect((await checkOnEdgenet(makeReceipt(), async () => null)).ok).toBe(false);
    expect((await checkOnEdgenet(makeReceipt(), async () => chain({ failed: true }))).ok).toBe(false);
    expect((await checkOnEdgenet(makeReceipt({ transaction: "nope" }), deps.lookup)).ok).toBe(false);
  });
  it("never reports success when Edgenet can't be reached", async () => {
    const offline = async () => { throw new Error("offline"); };
    await expect(checkOnEdgenet(makeReceipt(), offline)).rejects.toThrow("offline");
    await expect(verifyInput(inspected.id, { lookup: offline })).rejects.toThrow("offline");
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

describe("token slot", () => {
  const ca = base58Encode(seed(5));
  it("stays empty until a valid address is set", () => {
    expect(tokenConfig({})).toEqual({ address: null, pumpUrl: null });
    for (const bad of ["", " ", "soon", "0OIl", ca.slice(0, 20)]) expect(tokenConfig({ PQ402_TOKEN_CA: bad }).address).toBeNull();
    expect(tokenConfig({ PQ402_TOKEN_CA: ` ${ca} ` }).address).toBe(ca);
  });
  it("links only to this token on pump.fun", () => {
    const link = (PQ402_PUMPFUN_URL: string) => tokenConfig({ PQ402_TOKEN_CA: ca, PQ402_PUMPFUN_URL }).pumpUrl;
    expect(link(`https://pump.fun/coin/${ca}`)).toBe(`https://pump.fun/coin/${ca}`);
    for (const bad of [`http://pump.fun/coin/${ca}`, `https://pump.fun.evil.com/coin/${ca}`, "https://pump.fun/coin/other", "javascript:alert(1)"]) expect(link(bad)).toBeNull();
    expect(tokenConfig({ PQ402_PUMPFUN_URL: `https://pump.fun/coin/${ca}` }).pumpUrl).toBeNull();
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
  /** The navigation, the homepage bands and the footer, with the parts they are made of. */
  const site = readdirSync(resolve(src, "components/site"), { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".tsx")).map((f) => `components/site/${f.replaceAll("\\", "/")}`);
  it("every internal link has a page and an anchor", () => {
    const files = ["content/home.ts", "components/home/content.ts", "content/home-copy.ts", "content/site-map.ts", ...Object.values(pages).map((p) => `app${p.path}/page.tsx`), ...site, "app/not-found.tsx", "lib/nearest-route.ts", "components/Demo.tsx", "components/LiveFeed.tsx", "components/tools/StatusTool.tsx"];
    const homeIds = [...read("app/page.tsx").matchAll(/from "@\/(components\/site\/\w+)"/g)].map(([, band]) => read(`${band}.tsx`)).join("") + read("app/layout.tsx");
    const problems: string[] = [];
    // A tab's id is in the page's data, not in its markup.
    const anchored = (source: string, hash: string) => source.includes(`id="${hash}"`) || source.includes(`{ id: '${hash}', name:`) || source.includes(`{ id: '${hash}', label:`);
    for (const file of files) {
      for (const [, href] of read(file).matchAll(/(?:href="|'|")((?:\/|#)[a-z][a-z0-9/-]*(?:#[a-z0-9-]+)?|\/#[a-z0-9-]+)["']/g)) {
        if (!href || /^\/(api|supported|settle|demo|feed|discovery|paid|agent-policy|sessions|mcp|check\/batch|checkout|pay\/links|readiness\/(?:scan|badge))\b/.test(href)) continue;
        const [path = "", hash] = href.split("#");
        const own = path === "" ? (file.startsWith("app/") ? file : "home") : path === "/" ? "home" : path.startsWith("/docs/") ? `content/docs/${path.slice(6).replaceAll("/", "-")}.tsx` : path === "/rob" ? "pages/rob/index.tsx" : `app${path}/page.tsx`;
        if (own !== "home" && !existsSync(resolve(src, own))) problems.push(`${file}: ${href}`);
        else if (hash && hash !== "top" && !anchored(own === "home" ? homeIds : read(own) + (read(own).includes("<LiveFeed") ? read("components/LiveFeed.tsx") : "") + (read(own).includes("<RobPrivacy") ? read("components/rob/Privacy.tsx") : "") + (read(own).includes("<AgentTabs") ? read("components/tools/AgentTabs.tsx") : "") + ["Demo", "Compare", "Roadmap", "Benchmarks"].filter((c) => read(own).includes(`<${c} `)).map((c) => read(`components/${c}.tsx`)).join(""), hash)) problems.push(`${file}: ${href}`);
      }
    }
    expect(problems).toEqual([]);
  });
  it("the homepage shows the ten bands in order, inside the new navigation and footer", () => {
    expect([...read("app/page.tsx").matchAll(/^ +<(\w+Band) \/>$/gm)].map(([, band]) => band)).toEqual(["HeroBand", "WhyBand", "StepsBand", "ProductBand", "CapabilitiesBand", "HubBand", "SecurityBand", "TiersBand", "FaqBand", "FinalBand"]);
    expect(read("app/layout.tsx")).toMatch(/<SiteNav[ />][\s\S]*<SiteFooter \/>/);
  });
  it("an old homepage anchor goes to a section that exists", () => {
    const moved = [...read("components/OldAnchors.tsx").matchAll(/'(#[a-z]+)': '([^']+)'/g)].map(([, from, to]) => [from, to]);
    expect(moved).toEqual([["#demo", "/#product"], ["#roadmap", "/docs/roadmap"], ["#feed", "/status#feed"], ["#compare", "/docs/comparison"], ["#benchmarks", "/quantum#benchmarks"], ["#budget", "/quantum#txv2"]]);
  });
  it("the documentation links to every tool page", () => {
    const text = markdown(docContent.tools);
    for (const [key, page] of Object.entries(pages)) if (!["docs", "privacy", "terms"].includes(key)) expect(text, key).toContain(`](https://pq402.com${page.path})`);
    for (const href of [MCP_NPM, `${GITHUB}/releases`, `${GITHUB}/issues`, "https://402index.io"]) expect(text).toContain(`](${href})`);
  });
  it("offers four menu groups on phones, and lists every page", () => {
    expect(groups.map((g) => g.title)).toEqual(["Product", "Developers", "Network", "Pricing"]);
    expect(groups.map((g) => g.links.length)).toEqual([10, 10, 6, 0]);
    const linked = new Set([...groups.flatMap((g) => g.links), ...legal].map((l) => l.href));
    for (const page of Object.values(pages)) expect(linked.has(page.path)).toBe(true);
    expect(read("components/site/SiteNav.tsx")).toContain("{groups.map((g) => (");
    expect(read("components/site/FooterView.tsx")).toContain("{legal.map((l) => ");
    expect(home.cta.href).toBe("/pay");
    expect(home.closing.action.href).toBe("/pay");
    const official = ["https://x.com/usepqpay", "https://github.com/pq402/pq402", "https://www.npmjs.com/package/@pq402xyz/sdk", "https://crates.io/crates/pq402-wire"];
    expect(home.socials.map((l) => l.href)).toEqual(official);
    expect(read("app/layout.tsx")).toContain("sameAs: [X, GITHUB, NPM, CRATE]");
  });
});
