/**
 * Writes and checks test vectors for `ml-dsa-65` in the x402 http-message-signatures extension, as proposed in
 * x402-foundation/x402#4599.
 *
 *   node generate.ts                      write vectors.json next to this file
 *   node generate.ts --check              write nothing, fail if the file differs or a verdict is wrong
 *   node generate.ts --check --spec FILE  also compare the quotes and the appendix with http-message-signatures.md
 *
 * Needs Node.js 24 (node:crypto with ML-DSA) and @noble/post-quantum 0.8.1.
 * THE KEYS ARE TEST KEYS. Their seeds are public. Never use them for anything else.
 */
import { createHash, createPrivateKey, createPublicKey, sign as cryptoSign, verify as cryptoVerify } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { ml_dsa44, ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";

const SPEC_COMMIT = "2a54a71ba4a58270d194841d6ef108f957c83ae2";
const FILE = new URL("./vectors.json", import.meta.url);

type Jwk = Record<string, string>;
type Fields = Record<string, string>;
interface Message {
  request: { method: string; authority: string; path: string; fields?: Fields };
  response?: { status: number; fields: Fields };
}
interface Vector {
  name: string;
  description: string;
  message: Message;
  signatureInput: string;
  signature: string;
  /** Every key the signer publishes, as the verifier resolved them. */
  signerKeys: Jwk[];
  /** What the verifier accepts, and the components it relies on. */
  verifier: { signatureSchemes: string[]; reliesOn: string[] };
  expected: {
    verdict: "accept" | "reject";
    reason: string | null;
    /** must: the text of #4599 decides it. not-stated: the text leaves it open, the verdict is our reading. */
    requirement: "must" | "not-stated";
    /** The labels whose signature passes on its own, key and `alg` rules included. */
    validLabels: string[];
  };
  quote: string;
}

// ---------------------------------------------------------------- keys

const b64u = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
const seed = (first: number) => Uint8Array.from({ length: 32 }, (_, i) => first + i);
const thumbprint = (jwk: Jwk, members: string[]) =>
  createHash("sha256").update(JSON.stringify(Object.fromEntries(members.map(m => [m, jwk[m]])))).digest("base64url");

const pq = ml_dsa65.keygen(seed(0x00));
const PQ: Jwk = { kty: "AKP", alg: "ML-DSA-65", pub: b64u(pq.publicKey) };
const PQ_ID = thumbprint(PQ, ["alg", "kty", "pub"]);
const pq44 = ml_dsa44.keygen(seed(0x00));
const PQ44: Jwk = { kty: "AKP", alg: "ML-DSA-44", pub: b64u(pq44.publicKey) };
const PQ44_ID = thumbprint(PQ44, ["alg", "kty", "pub"]);

const edPrivate = createPrivateKey({
  key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed(0x40)]),
  format: "der",
  type: "pkcs8",
});
const ED: Jwk = { kty: "OKP", crv: "Ed25519", x: createPublicKey(edPrivate).export({ format: "jwk" }).x as string };
const ED_ID = thumbprint(ED, ["crv", "kty", "x"]);

type Sign = (base: Uint8Array) => Uint8Array;
const deterministic = { extraEntropy: new Uint8Array(32) };
const signPq: Sign = base => ml_dsa65.sign(base, pq.secretKey, deterministic);
const signPq44: Sign = base => ml_dsa44.sign(base, pq44.secretKey, deterministic);
const signEd: Sign = base => cryptoSign(null, base, edPrivate);

// ---------------------------------------------------------------- RFC 9421 signature base

function component(id: string, m: Message): string {
  const [, name, req] = /^"([^"]+)"(;req)?$/.exec(id) ?? [];
  if (!name) throw new Error(`component ${id}`);
  const onRequest = req !== undefined || !m.response;
  if (name === "@status") return String(m.response!.status);
  if (name === "@authority") return m.request.authority;
  if (name === "@path") return m.request.path;
  const value = (onRequest ? m.request.fields : m.response!.fields)?.[name];
  if (value === undefined) throw new Error(`missing component ${id}`);
  return value;
}
const base = (ids: string[], params: string, m: Message) =>
  Buffer.from([...ids.map(id => `${id}: ${component(id, m)}`), `"@signature-params": ${params}`].join("\n"));

// ---------------------------------------------------------------- making the vectors

const RESPONSE_IDS = ['"@status"', '"payment-response"', '"@authority";req', '"@path";req'];
const REQUEST_IDS = ['"@authority"', '"signature-agent"'];
const response: Message = {
  request: { method: "GET", authority: "api.example.com", path: "/premium-data" },
  response: {
    status: 200,
    fields: {
      "payment-response":
        "eyJhbW91bnQiOiI1IiwiYXNzZXQiOiJVU0QiLCJleHRlbnNpb25zIjp7InRlcm1zIjp7ImluZm8iOnsiZm9ybWF0IjoidXJpIiwidGVybXMiOiJodHRwczovL2V4YW1wbGUuY29tL3Rlcm1zLXYyLjAubWQifX19fQ==",
    },
  },
};
const request: Message = {
  request: { method: "GET", authority: "api.example.com", path: "/premium-data", fields: { "signature-agent": '"https://agent.example"' } },
};

interface Sig { label: string; keyid: string; alg?: string; ids?: string[]; sign: Sign }
const PQ_SIG: Sig = { label: "resp", keyid: PQ_ID, alg: "ml-dsa-65", sign: signPq };
const ED_SIG: Sig = { label: "classic", keyid: ED_ID, alg: "ed25519", sign: signEd };

function fields(m: Message, sigs: Sig[]): Pick<Vector, "signatureInput" | "signature"> {
  const inputs: string[] = [];
  const values: string[] = [];
  for (const s of sigs) {
    const ids = s.ids ?? (m.response ? RESPONSE_IDS : REQUEST_IDS);
    const tag = m.response ? "x402-response" : "web-bot-auth";
    const params = `(${ids.join(" ")});created=1700000000;keyid="${s.keyid}"${s.alg ? `;alg="${s.alg}"` : ""};tag="${tag}"`;
    inputs.push(`${s.label}=${params}`);
    values.push(`${s.label}=:${Buffer.from(s.sign(base(ids, params, m))).toString("base64")}:`);
  }
  return { signatureInput: inputs.join(", "), signature: values.join(", ") };
}

const Q = {
  pure: "The signer signs the signature base (RFC 9421 Section 2.5) with pure ML-DSA-65 and an empty context string.",
  prehash: "The signature base MUST NOT be prehashed.",
  length: "The `Signature` value is the 3309-byte FIPS 204 signature encoding, with no wrapping or prefix.",
  alg: "Verifiers MUST reject the signature if the key's `alg` is not `ML-DSA-65`, or if the `alg` signature parameter is present and is not `ml-dsa-65`.",
  both: "A signer MAY send an `ed25519` and an `ml-dsa-65` signature on the same message under different labels",
  require: "MUST require a valid `ml-dsa-65` signature from any signer whose published keys, as the verifier resolves them for that signer, include an `ml-dsa-65` key.",
  directions: "This applies to a network verifying client requests and to a client verifying server-signed responses.",
  unaffected: "Signers without an `ml-dsa-65` key, and verifiers that do not accept `ml-dsa-65`, are unaffected.",
};
const BOTH = ["ed25519", "ml-dsa-65"];

function vector(
  name: string, description: string, quote: string, verdict: "accept" | "reject", reason: string | null, validLabels: string[],
  o: { m?: Message; sigs?: Sig[]; received?: Message; edit?: (s: string) => string; keys?: Jwk[]; schemes?: string[]; requirement?: "not-stated" } = {},
): Vector {
  const m = o.m ?? response;
  const made = fields(m, o.sigs ?? [PQ_SIG]);
  return {
    name, description,
    message: o.received ?? m,
    signatureInput: made.signatureInput,
    signature: o.edit ? o.edit(made.signature) : made.signature,
    signerKeys: o.keys ?? [PQ],
    verifier: { signatureSchemes: o.schemes ?? BOTH, reliesOn: m.response ? RESPONSE_IDS : REQUEST_IDS },
    expected: { verdict, reason, requirement: o.requirement ?? "must", validLabels },
    quote,
  };
}
/** Changes the bytes of the signature under `resp`. */
const editPq = (change: (b: Buffer) => Buffer) => (field: string) =>
  field.replace(/resp=:([^:]*):/, (_, v) => `resp=:${change(Buffer.from(v, "base64")).toString("base64")}:`);
const flip = editPq(b => { b[0] ^= 1; return b; });
const withStatus = (status: number): Message => ({ ...response, response: { ...response.response!, status } });

function build(): Vector[] {
  return [
    vector("response-valid", "The response of the appendix.", Q.pure, "accept", null, ["resp"]),
    vector("response-valid-without-alg-parameter", "`alg` is optional in RFC 9421. The key decides the algorithm.", Q.alg, "accept", null, ["resp"],
      { sigs: [{ ...PQ_SIG, alg: undefined }] }),
    vector("response-valid-two-signatures", "`ed25519` and `ml-dsa-65` on the same message, over the same components.", Q.both, "accept", null, ["classic", "resp"],
      { sigs: [ED_SIG, PQ_SIG], keys: [ED, PQ] }),
    vector("request-valid", "A client request with the `web-bot-auth` tag.", Q.directions, "accept", null, ["resp"], { m: request }),
    vector("ed25519-only-signer-without-ml-dsa-key", "The signer publishes no `ml-dsa-65` key.", Q.unaffected, "accept", null, ["classic"],
      { sigs: [ED_SIG], keys: [ED] }),
    vector("ed25519-only-verifier-without-ml-dsa", "The signer publishes both keys. The verifier doesn't accept `ml-dsa-65`.", Q.unaffected, "accept", null, ["classic"],
      { sigs: [ED_SIG], keys: [ED, PQ], schemes: ["ed25519"] }),
    vector("response-ed25519-only-from-ml-dsa-signer", "The signer publishes both keys, and only a valid `ed25519` signature arrives. This is what someone with the Ed25519 key alone can make.", Q.require, "reject", "ml_dsa_65_required", ["classic"],
      { sigs: [ED_SIG], keys: [ED, PQ] }),
    vector("request-ed25519-only-from-ml-dsa-signer", "The same for a client request.", Q.directions, "reject", "ml_dsa_65_required", ["classic"],
      { m: request, sigs: [ED_SIG], keys: [ED, PQ] }),
    vector("two-signatures-ml-dsa-invalid", "Both arrive. `ed25519` is valid, `ml-dsa-65` has a flipped bit.", Q.require, "reject", "ml_dsa_65_required", ["classic"],
      { sigs: [ED_SIG, PQ_SIG], keys: [ED, PQ], edit: flip }),
    vector("signature-bit-flipped", "One bit of the signature is flipped.", Q.pure, "reject", "ml_dsa_65_required", [], { edit: flip }),
    vector("signature-too-short", "The last byte is missing: 3308 bytes.", Q.length, "reject", "ml_dsa_65_required", [], { edit: editPq(b => b.subarray(0, -1)) }),
    vector("signature-with-prefix", "The two length bytes 0x0ced come before the signature.", Q.length, "reject", "ml_dsa_65_required", [],
      { edit: editPq(b => Buffer.concat([Buffer.from([0x0c, 0xed]), b])) }),
    vector("status-changed", "Signed for 200, received with 402.", Q.pure, "reject", "ml_dsa_65_required", [], { received: withStatus(402) }),
    vector("base-prehashed", "The signer signed the SHA-512 hash of the signature base.", Q.prehash, "reject", "ml_dsa_65_required", [],
      { sigs: [{ ...PQ_SIG, sign: b => signPq(createHash("sha512").update(b).digest()) }] }),
    vector("context-not-empty", "The signer used the context string `x402`.", Q.pure, "reject", "ml_dsa_65_required", [],
      { sigs: [{ ...PQ_SIG, sign: b => ml_dsa65.sign(b, pq.secretKey, { ...deterministic, context: Buffer.from("x402") }) }] }),
    vector("alg-parameter-differs", "A valid ML-DSA-65 signature whose `alg` parameter says `ed25519`.", Q.alg, "reject", "ml_dsa_65_required", [],
      { sigs: [{ ...PQ_SIG, alg: "ed25519" }] }),
    vector("key-alg-ml-dsa-44", "A valid ML-DSA-44 signature under an ML-DSA-44 key, labeled `ml-dsa-65`.", Q.alg, "reject", "no_accepted_signature", [],
      { sigs: [{ ...PQ_SIG, keyid: PQ44_ID, sign: signPq44 }], keys: [PQ44] }),
    vector("ml-dsa-covers-less", "Both signatures are valid. `ed25519` covers all four components, `ml-dsa-65` only `@status`. Someone with the Ed25519 key can put any PAYMENT-RESPONSE next to that `ml-dsa-65` signature.", Q.require, "reject", "ml_dsa_65_coverage", ["classic", "resp"],
      { sigs: [ED_SIG, { ...PQ_SIG, ids: ['"@status"'] }], keys: [ED, PQ], requirement: "not-stated" }),
  ];
}

// ---------------------------------------------------------------- a verifier that reads only the vector

const inBoth = { noble: 0, node: 0 };
function verifyMlDsa65(key: Jwk, message: Uint8Array, signature: Uint8Array): boolean {
  let noble = false;
  // noble throws on a wrong length, node:crypto returns false.
  try { noble = ml_dsa65.verify(signature, message, new Uint8Array(Buffer.from(key.pub, "base64url"))); } catch { /* wrong length */ }
  const node = cryptoVerify(null, message, createPublicKey({ key, format: "jwk" } as never), signature);
  if (noble !== node) throw new Error("@noble/post-quantum and node:crypto disagree");
  inBoth.noble++; inBoth.node++;
  return node;
}

function decide(v: Vector): { verdict: string; reason: string | null; validLabels: string[] } {
  const signatures = new Map([...v.signature.matchAll(/([a-z]+)=:([^:]*):/g)].map(x => [x[1], Buffer.from(x[2], "base64")]));
  const valid: Array<{ label: string; scheme: string; ids: string[] }> = [];
  for (const [, label, params, list, rest] of v.signatureInput.matchAll(/([a-z]+)=(\(([^)]*)\)((?:;[a-z]+=(?:"[^"]*"|\d+))*))/g)) {
    const parameter = (name: string) => new RegExp(`;${name}="([^"]*)"`).exec(rest)?.[1];
    const ids = list.split(" ");
    const key = v.signerKeys.find(k => thumbprint(k, k.kty === "AKP" ? ["alg", "kty", "pub"] : ["crv", "kty", "x"]) === parameter("keyid"));
    const scheme = key?.alg === "ML-DSA-65" ? "ml-dsa-65" : key?.crv === "Ed25519" ? "ed25519" : undefined;
    if (!key || !scheme || (parameter("alg") ?? scheme) !== scheme) continue;
    const message = base(ids, params, v.message);
    const ok = scheme === "ml-dsa-65"
      ? verifyMlDsa65(key, message, signatures.get(label)!)
      : cryptoVerify(null, message, createPublicKey({ key, format: "jwk" }), signatures.get(label)!);
    if (ok) valid.push({ label, scheme, ids });
  }
  const validLabels = valid.map(s => s.label).sort();
  const no = (reason: string) => ({ verdict: "reject", reason, validLabels });
  const required = v.verifier.signatureSchemes.includes("ml-dsa-65") && v.signerKeys.some(k => k.alg === "ML-DSA-65");
  const usable = valid.filter(s => (required ? s.scheme === "ml-dsa-65" : v.verifier.signatureSchemes.includes(s.scheme)));
  if (usable.length === 0) return no(required ? "ml_dsa_65_required" : "no_accepted_signature");
  if (!usable.some(s => v.verifier.reliesOn.every(id => s.ids.includes(id)))) return no(required ? "ml_dsa_65_coverage" : "coverage");
  return { verdict: "accept", reason: null, validLabels };
}

// ---------------------------------------------------------------- main

const vectors = build();
const text = `${JSON.stringify({ format: 1, specification: { pullRequest: "x402-foundation/x402#4599", commit: SPEC_COMMIT, file: "specs/extensions/http-message-signatures.md" }, warning: "Test keys from public seeds. Never use them for anything else.", vectors }, null, 2)}\n`;
if (process.argv.includes("--check")) {
  if (readFileSync(FILE, "utf8") !== text) throw new Error("vectors.json differs from what this script makes");
} else writeFileSync(FILE, text);

const stored = JSON.parse(readFileSync(FILE, "utf8")).vectors as Vector[];
for (const v of stored) {
  const got = decide(v);
  const { requirement, ...want } = v.expected;
  if (JSON.stringify(got) !== JSON.stringify({ verdict: want.verdict, reason: want.reason, validLabels: want.validLabels })) {
    throw new Error(`${v.name}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
  }
}
const specAt = process.argv.indexOf("--spec");
if (specAt > 0) {
  const spec = readFileSync(process.argv[specAt + 1], "utf8");
  for (const v of stored) if (!spec.includes(v.quote)) throw new Error(`${v.name}: the quote isn't in the specification`);
  const appendix = stored[0];
  for (const part of [PQ.pub, `Signature-Input: ${appendix.signatureInput}\n`, `Signature: ${appendix.signature}\n`]) {
    if (!spec.includes(part)) throw new Error("response-valid differs from the appendix");
  }
  console.log("quotes and appendix match the specification");
}
console.log(`${stored.length} vectors, all as expected. ML-DSA-65 checks made by both libraries: ${inBoth.node}`);
