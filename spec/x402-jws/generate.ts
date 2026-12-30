/**
 * Writes test vectors for ML-DSA-65 offers and receipts in the x402 offer-receipt extension, as proposed in
 * x402-foundation/x402#4599, and decides each one with two independent ML-DSA-65 implementations.
 *
 *   node generate.ts                      write the vectors next to this file
 *   node generate.ts --check              write nothing, fail if a file differs or a verdict is wrong
 *   node generate.ts --check --spec FILE  also check every quote against extension-offer-and-receipt.md
 *
 * Needs @noble/post-quantum 0.8.1. The second implementation is node:crypto, which has ML-DSA with OpenSSL 3.5 or later.
 *
 * Everything is fixed: public seeds, fixed times, and FIPS 204 deterministic signing.
 * THE KEYS ARE TEST KEYS. Their seeds are public. Never use them for anything else.
 */
import { createPublicKey, verify as cryptoVerify } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { ml_dsa44, ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";

/** The commit of the pull request that the vectors were written against. */
export const SPEC_COMMIT = "2a54a71ba4a58270d194841d6ef108f957c83ae2";
const PUBLIC_KEY_BYTES = 1952;

type Json = Record<string, unknown>;
type Layer = "signature" | "key-or-header" | "application";
interface Artifact {
  format: "jws";
  signature: string;
  acceptIndex?: number;
}
export interface Vector {
  name: string;
  description: string;
  kind: "positive" | "negative" | "accepted-edge-case";
  artifact: "receipt" | "offer";
  /** The object as it is on the wire. */
  receipt?: Artifact;
  offer?: Artifact;
  /** What each `kid` resolves to. A `kid` that isn't here doesn't resolve. */
  resolvedKeys: Record<string, Json>;
  /** What the verifier knows from outside the artifact. */
  context: Json;
  /** The two decoded parts, as text. Only for reading: verify the bytes in `signature`. */
  decoded: { header: string; payload: string };
  expected: {
    verdict: "accept" | "reject";
    /** The layer that rejects it. Every layer before it passes. */
    layer: Layer | null;
    reason: string | null;
    /** What ML-DSA-65 verification alone says, under the key in `signatureKey`, with an empty context. */
    signatureValid: boolean;
    signatureKey: "kid" | "jwk";
    /** How strongly the specification asks for the verdict. */
    requirement: "must-reject" | "must" | "implied" | "verifier-policy" | "not-required";
  };
  specification: Array<{ section: string; quote: string }>;
}

// ------------------------------------------------------------------- signing

const b64u = (bytes: Uint8Array | string) => Buffer.from(bytes as Uint8Array).toString("base64url");
const seedFrom = (first: number) => Uint8Array.from({ length: 32 }, (_, i) => first + i);
const DETERMINISTIC = { extraEntropy: new Uint8Array(32) };

/** The seed of the vectors that #4599 already has. */
const SEED = seedFrom(0x00);
const OTHER_SEED = seedFrom(0x20);
const KEY = ml_dsa65.keygen(SEED);
const OTHER_KEY = ml_dsa65.keygen(OTHER_SEED);
const KEY_44 = ml_dsa44.keygen(SEED);

const KID = "did:web:api.example.com#key-1";
const OTHER_KID = "did:web:other.example#key-1";
const jwkOf = (publicKey: Uint8Array): Json => ({ kty: "AKP", alg: "ML-DSA-65", pub: b64u(publicKey) });
const JWK = jwkOf(KEY.publicKey);
const OTHER_JWK = jwkOf(OTHER_KEY.publicKey);
const PRIVATE_JWK = { ...JWK, priv: b64u(SEED) };

/** JCS, for flat objects with ASCII names and strings that JSON.stringify and JCS write the same way. */
const jcs = (value: Json) => JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))));

type Sign = (message: Uint8Array) => Uint8Array;
const signWith = (secretKey: Uint8Array, context?: Uint8Array): Sign => (message) =>
  ml_dsa65.sign(message, secretKey, { ...DETERMINISTIC, ...(context && { context }) });
const signNormally = signWith(KEY.secretKey);

const HEADER = { alg: "ML-DSA-65", kid: KID };
function compact(payload: string, { header = HEADER as Json, sign = signNormally }: { header?: Json; sign?: Sign } = {}): string {
  const input = `${b64u(JSON.stringify(header))}.${b64u(payload)}`;
  return `${input}.${b64u(sign(Buffer.from(input)))}`;
}
/** The same header and signature with another payload, or the same input with another signature. */
function swap(jws: string, change: { payload?: string; signature?: (bytes: Uint8Array) => Uint8Array }): string {
  const [header, payload, signature] = jws.split(".") as [string, string, string];
  const bytes = new Uint8Array(Buffer.from(signature, "base64url"));
  return [header, change.payload === undefined ? payload : b64u(change.payload), change.signature ? b64u(change.signature(bytes)) : signature].join(".");
}

// ------------------------------------------------------------------ payloads

const ISSUED_AT = 1703123456;
const RESOURCE = "https://api.example.com/premium-data";
const PAYER = "0x857b06519E91e3A54538791bDbb0E22373e36b66";
const TRANSACTION = `0x${"1234567890abcdef".repeat(4)}`;
const ANOTHER_TRANSACTION = `0x${"fedcba0987654321".repeat(4)}`;
const TERMS = {
  scheme: "exact",
  network: "eip155:8453",
  amount: "10000",
  asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  payTo: "0x209693Bc6afc0C5328bA36FaF03C514EF312287C",
};
const RECEIPT = { version: 1, network: TERMS.network, resourceUrl: RESOURCE, payer: PAYER, issuedAt: ISSUED_AT };
const OFFER = { version: 1, resourceUrl: RESOURCE, ...TERMS, validUntil: ISSUED_AT + 60 };

const receiptText = jcs(RECEIPT);
const receiptJws = compact(receiptText);
const namedReceiptText = jcs({ ...RECEIPT, transaction: TRANSACTION });
const namedReceiptJws = compact(namedReceiptText);
const offerJws = compact(jcs(OFFER));

/** Ten seconds after the receipt was issued. The age limit is the default of the reference client; the skew is ours. */
const receiptContext = {
  now: ISSUED_AT + 10,
  maxAgeSeconds: 3600,
  clockSkewSeconds: 300,
  payment: { network: TERMS.network, resourceUrl: RESOURCE, payer: PAYER, transaction: TRANSACTION },
};
const offerContext = { now: ISSUED_AT, resource: { url: RESOURCE }, accepts: [{ ...TERMS, maxTimeoutSeconds: 60 }] };

// -------------------------------------------------------------- specification

const EXT = "x402 offer-receipt ";
const CITE = {
  signature: { section: `${EXT}§4.5, §5.5 (JWS)`, quote: "Verify the JWS signature over the complete payload" },
  encoding: { section: `${EXT}§3.3.1`, quote: "with the 3309-byte signature base64url-encoded" },
  context: { section: `${EXT}§3.3.1`, quote: "with an empty context string over the JWS Signing Input" },
  resolve: { section: `${EXT}§3.3.1`, quote: '`kid` MUST resolve to a JWK with `kty` `"AKP"`' },
  keyAlg: { section: `${EXT}§3.3.1`, quote: "MUST reject the signature if the key's `alg` differs from the JWS header `alg`" },
  priv: { section: `${EXT}§3.3.1`, quote: "Neither may contain `priv`, and verifiers MUST reject a key that does" },
  jwkMatch: { section: `${EXT}§4.5, §5.5 (JWS) step 4`, quote: "the verifier MUST reject the artifact if they differ" },
  kid: { section: `${EXT}§3.3`, quote: "the header MUST include `alg` and `kid`" },
  authorized: { section: `${EXT}§4.5.1`, quote: "Verifiers MUST confirm that the signing key is authorized" },
  issuedAt: { section: `${EXT}§5.5 (JWS) step 7`, quote: "Confirm `issuedAt` (from the payload) is within acceptable verifier policy" },
  transaction: { section: `${EXT}§5.5 (JWS) step 8`, quote: "If `transaction` is present, verifiers MAY check the blockchain" },
  noTransaction: { section: `${EXT}§5.2`, quote: "intentionally omits transaction references to reduce correlation risk" },
  network: { section: `${EXT}§5.2`, quote: "Blockchain network identifier (CAIP-2 format" },
  match: { section: `${EXT}§4.1`, quote: "clients MUST match offers to `accepts[]` entries by comparing payload fields" },
  expiry: { section: `${EXT}§4.6`, quote: "Clients SHOULD check expiration before paying" },
  canonical: { section: `${EXT}§10`, quote: "canonicalization rules are applied consistently (JCS for JWS payloads" },
} as const;

// ------------------------------------------------------------------- vectors

const decode = (part: string) => Buffer.from(part, "base64url").toString();
interface Case {
  artifact?: "receipt" | "offer";
  resolvedKeys?: Vector["resolvedKeys"];
  context?: Json;
  signatureKey?: "kid" | "jwk";
  cite: Array<(typeof CITE)[keyof typeof CITE]>;
}

function vector(kind: Vector["kind"], name: string, description: string, jws: string, expected: Omit<Vector["expected"], "signatureKey">, c: Case): Vector {
  const artifact = c.artifact ?? "receipt";
  const [header, payload] = jws.split(".") as [string, string];
  return {
    name,
    description,
    kind,
    artifact,
    [artifact]: { format: "jws", ...(artifact === "offer" && { acceptIndex: 0 }), signature: jws },
    resolvedKeys: c.resolvedKeys ?? { [KID]: JWK },
    context: c.context ?? (artifact === "offer" ? offerContext : receiptContext),
    decoded: { header: decode(header), payload: decode(payload) },
    expected: { ...expected, signatureKey: c.signatureKey ?? "kid" },
    specification: [...c.cite],
  };
}
const accepted = (kind: "positive" | "accepted-edge-case", name: string, description: string, jws: string, c: Case) =>
  vector(kind, name, description, jws, { verdict: "accept", layer: null, reason: null, signatureValid: true, requirement: kind === "positive" ? "must" : "not-required" }, c);
const badSignature = (name: string, description: string, jws: string, c: Case) =>
  vector("negative", name, description, jws, { verdict: "reject", layer: "signature", reason: "invalid_signature", signatureValid: false, requirement: "must-reject" }, c);
const brokenRule = (name: string, reason: string, description: string, jws: string, c: Case, requirement: Vector["expected"]["requirement"] = "must-reject") =>
  vector("negative", name, description, jws, { verdict: "reject", layer: "key-or-header", reason, signatureValid: true, requirement }, c);
const refused = (name: string, reason: string, requirement: Vector["expected"]["requirement"], description: string, jws: string, c: Case) =>
  vector("negative", name, description, jws, { verdict: "reject", layer: "application", reason, signatureValid: true, requirement }, c);

export function buildVectors(): Vector[] {
  const withJwk = (jwk: Json) => ({ ...HEADER, jwk });
  const payment = (change: Json) => ({ ...receiptContext, payment: { ...receiptContext.payment, ...change } });
  const accepts = (change: Json) => ({ ...offerContext, accepts: [{ ...offerContext.accepts[0], ...change }] });
  return [
    accepted("positive", "receipt-valid", "The receipt of Appendix A, byte for byte.", receiptJws, { cite: [CITE.signature, CITE.context, CITE.resolve] }),
    accepted("positive", "receipt-valid-with-header-jwk", "The same payload, with the public key also in the header as `jwk`.", compact(receiptText, { header: withJwk(JWK) }), { cite: [CITE.signature, CITE.jwkMatch] }),
    accepted("positive", "receipt-valid-with-transaction", "A receipt with the optional field `transaction`.", namedReceiptJws, { cite: [CITE.signature, CITE.transaction] }),
    accepted("positive", "offer-valid", "A signed offer with the terms of the example in §4.4.", offerJws, { artifact: "offer", cite: [CITE.signature, CITE.match] }),

    badSignature("wrong-public-key", "`kid` resolves to the public key of another key pair (seed 0x20..0x3f).", receiptJws, { resolvedKeys: { [KID]: OTHER_JWK }, cite: [CITE.signature, CITE.resolve] }),
    badSignature("signature-bit-flipped", "The lowest bit of the signature's first byte is flipped.", swap(receiptJws, { signature: (s) => Uint8Array.of(s[0]! ^ 1, ...s.slice(1)) }), { cite: [CITE.signature] }),
    badSignature("payload-bit-flipped", "One bit of the payload is flipped: `payer` starts with 0x957b instead of 0x857b. It is still valid JSON.", swap(receiptJws, { payload: receiptText.replace("0x857b", "0x957b") }), { cite: [CITE.signature] }),
    badSignature("signature-too-short", "The last byte of the signature is missing, so it has 3308 bytes.", swap(receiptJws, { signature: (s) => s.slice(0, -1) }), { cite: [CITE.encoding] }),
    badSignature("signature-too-long", "A zero byte follows the signature, so it has 3310 bytes.", swap(receiptJws, { signature: (s) => Uint8Array.of(...s, 0) }), { cite: [CITE.encoding] }),
    badSignature("signature-empty", "The third part of the JWS is empty.", swap(receiptJws, { signature: () => new Uint8Array() }), { cite: [CITE.encoding] }),
    badSignature("ml-dsa-44-signature-labeled-65", "A genuine ML-DSA-44 signature (2420 bytes, from the same seed) under a header that says ML-DSA-65.", compact(receiptText, { sign: (m) => ml_dsa44.sign(m, KEY_44.secretKey, DETERMINISTIC) }), { cite: [CITE.encoding, CITE.signature] }),
    badSignature("context-not-empty", "Signed by the right key with the FIPS 204 context string \"x402-receipt\" instead of the empty one.", compact(receiptText, { sign: signWith(KEY.secretKey, Buffer.from("x402-receipt")) }), { cite: [CITE.context] }),
    badSignature("payload-reordered-after-signing", "The fields are written in another order after signing. A verifier that parses the payload and canonicalizes it again before it verifies would accept this.", swap(receiptJws, { payload: JSON.stringify(RECEIPT) }), { cite: [CITE.signature] }),

    brokenRule("key-alg-differs-from-header", "alg_mismatch", "The resolved JWK says ML-DSA-44, the header ML-DSA-65. `pub` is the right ML-DSA-65 key, so only the rule catches it.", receiptJws, { resolvedKeys: { [KID]: { ...JWK, alg: "ML-DSA-44" } }, cite: [CITE.keyAlg] }),
    brokenRule("header-alg-differs-from-key", "alg_mismatch", "The header says ML-DSA-44, the resolved JWK ML-DSA-65. The signature is a valid ML-DSA-65 signature over this header.", compact(receiptText, { header: { ...HEADER, alg: "ML-DSA-44" } }), { cite: [CITE.keyAlg] }),
    brokenRule("resolved-key-contains-priv", "private_key_published", "The JWK that `kid` resolves to contains `priv`. Anyone who can read it can sign.", receiptJws, { resolvedKeys: { [KID]: PRIVATE_JWK }, cite: [CITE.priv] }),
    brokenRule("header-jwk-contains-priv", "private_key_published", "The `jwk` in the header contains `priv`. The resolved key is fine.", compact(receiptText, { header: withJwk(PRIVATE_JWK) }), { cite: [CITE.priv] }),
    brokenRule("header-jwk-differs-from-kid", "jwk_mismatch", "Signed by another key, whose public half is in the header. The signature is valid under `jwk` and invalid under the key that `kid` resolves to.", compact(receiptText, { header: withJwk(OTHER_JWK), sign: signWith(OTHER_KEY.secretKey) }), { signatureKey: "jwk", cite: [CITE.jwkMatch] }),
    brokenRule("kid-missing", "kid_missing", "The header has `alg` and `jwk` but no `kid`. The key in `jwk` is the right one and the signature is valid under it. The specification requires `kid` but doesn't say that a verifier must reject a header without it.", compact(receiptText, { header: { alg: "ML-DSA-65", jwk: JWK } }), { signatureKey: "jwk", cite: [CITE.kid] }, "implied"),

    refused("signer-not-authorized", "signer_not_authorized", "must", "Correctly signed by the key of did:web:other.example, for a resource of api.example.com. The specification leaves the way to check this open; here the host in `kid` has to be the resource's.", compact(receiptText, { header: { ...HEADER, kid: OTHER_KID }, sign: signWith(OTHER_KEY.secretKey) }), { resolvedKeys: { [KID]: JWK, [OTHER_KID]: OTHER_JWK }, cite: [CITE.authorized] }),
    refused("receipt-for-another-transaction", "transaction_mismatch", "verifier-policy", "A genuine receipt, presented for a payment with another transaction.", namedReceiptJws, { context: payment({ transaction: ANOTHER_TRANSACTION }), cite: [CITE.transaction] }),
    refused("receipt-too-old", "receipt_too_old", "verifier-policy", "A genuine receipt, one second older than this verifier allows even if it adds its clock skew to the age limit.", receiptJws, { context: { ...receiptContext, now: ISSUED_AT + 3901 }, cite: [CITE.issuedAt] }),
    refused("receipt-issued-in-future", "receipt_issued_in_future", "verifier-policy", "A correctly signed receipt, issued one second further ahead than this verifier's clock skew allows.", receiptJws, { context: { ...receiptContext, now: ISSUED_AT - 301 }, cite: [CITE.issuedAt] }),
    refused("receipt-network-mismatch", "network_mismatch", "verifier-policy", "A genuine receipt for eip155:8453, presented for a payment on eip155:84532. The specification has no step that compares them.", receiptJws, { context: payment({ network: "eip155:84532" }), cite: [CITE.network] }),
    refused("offer-expired", "offer_expired", "verifier-policy", "A genuine offer, one second after `validUntil`.", offerJws, { artifact: "offer", context: { ...offerContext, now: OFFER.validUntil + 1 }, cite: [CITE.expiry] }),
    refused("offer-network-mismatch", "no_matching_terms", "must", "A genuine offer for eip155:8453, where `accepts` asks for eip155:84532.", offerJws, { artifact: "offer", context: accepts({ network: "eip155:84532" }), cite: [CITE.match] }),
    refused("offer-asset-mismatch", "no_matching_terms", "must", "A genuine offer for one token, where `accepts` asks for another.", offerJws, { artifact: "offer", context: accepts({ asset: "0x036CbD53842c5426634e7929541eC2318f3dCF7e" }), cite: [CITE.match] }),

    accepted("accepted-edge-case", "payload-not-canonical-but-signed", "The payload was signed in the order of the table in §5.2, not in JCS order. A JWS signs the bytes it carries, so this is valid, and no verification step asks for JCS order.", compact(JSON.stringify(RECEIPT)), { cite: [CITE.signature, CITE.canonical] }),
    accepted("accepted-edge-case", "receipt-without-transaction-reused", "The receipt of Appendix A, presented for a second payment by the same payer for the same resource. It names no transaction, so nothing in it shows the reuse.", receiptJws, { context: payment({ transaction: ANOTHER_TRANSACTION }), cite: [CITE.noTransaction] }),
  ];
}

// ------------------------------------------------------------ implementations

export type VerifyMlDsa65 = (signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array) => boolean;

/** A signature that the library refuses to read isn't valid. */
export const nobleVerify: VerifyMlDsa65 = (signature, message, publicKey) => {
  try {
    return ml_dsa65.verify(signature, message, publicKey);
  } catch {
    return false;
  }
};

/** SubjectPublicKeyInfo of an ML-DSA-65 key (OID 2.16.840.1.101.3.4.3.18), up to the key itself. */
const SPKI_PREFIX = Buffer.from("308207b2300b0609608648016503040312038207a100", "hex");
export const opensslVerify: VerifyMlDsa65 = (signature, message, publicKey) => {
  const key = createPublicKey({ key: Buffer.concat([SPKI_PREFIX, publicKey]), format: "der", type: "spki" });
  return cryptoVerify(null, message, key, signature);
};
/** False if this Node.js can't do ML-DSA. An error while verifying is never taken for a rejection. */
export const hasOpenssl = (() => {
  try {
    return opensslVerify(signNormally(SEED), SEED, KEY.publicKey);
  } catch {
    return false;
  }
})();

// ----------------------------------------------------------------- the rules

export interface Verdict {
  verdict: "accept" | "reject";
  layer: Layer | null;
  reason: string | null;
}
const reject = (layer: Layer, reason: string): Verdict => ({ verdict: "reject", layer, reason });

/** Null if the JWK is an ML-DSA-65 public key, or the rule of §3.3.1 that it breaks. */
function keyProblem(jwk: Json, alg: unknown): string | null {
  if ("priv" in jwk) return "private_key_published";
  if (jwk.alg !== alg) return "alg_mismatch";
  if (jwk.kty !== "AKP" || jwk.alg !== "ML-DSA-65" || typeof jwk.pub !== "string") return "unsupported_key";
  const pub = Buffer.from(jwk.pub, "base64url");
  return pub.length === PUBLIC_KEY_BYTES && b64u(pub) === jwk.pub ? null : "unsupported_key";
}

const parts = (v: Vector) => (v.receipt ?? v.offer)!.signature.split(".") as [string, string, string];

/** ML-DSA-65 alone, under the key named in `expected.signatureKey`. No other rule is applied. */
export function signatureAlone(v: Vector, verify: VerifyMlDsa65): boolean {
  const [header, payload, signature] = parts(v);
  const { kid, jwk } = JSON.parse(decode(header)) as { kid: string; jwk?: Json };
  const key = v.expected.signatureKey === "jwk" ? jwk! : v.resolvedKeys[kid]!;
  return verify(Buffer.from(signature, "base64url"), Buffer.from(`${header}.${payload}`), Buffer.from(key.pub as string, "base64url"));
}

/** Steps 1 to 7 of §4.5 and §5.5 for a JWS, in order, then the checks against the payment. Never reads `expected`. */
export function decide(v: Vector, verify: VerifyMlDsa65): Verdict {
  const [headerPart, payloadPart, signaturePart] = parts(v);
  const header = JSON.parse(decode(headerPart)) as { alg?: unknown; kid?: unknown; jwk?: Json };
  const payload = JSON.parse(decode(payloadPart)) as Json;

  if (typeof header.kid !== "string") return reject("key-or-header", "kid_missing");
  if (payload.version !== 1) return reject("key-or-header", "unsupported_version");
  const key = v.resolvedKeys[header.kid];
  if (!key) return reject("key-or-header", "kid_not_resolved");
  for (const jwk of [header.jwk, key]) {
    const problem = jwk && keyProblem(jwk, header.alg);
    if (problem) return reject("key-or-header", problem);
  }
  // Both are ML-DSA-65 keys in the one accepted spelling, so equal `pub` means equal thumbprints.
  if (header.jwk && header.jwk.pub !== key.pub) return reject("key-or-header", "jwk_mismatch");

  const message = Buffer.from(`${headerPart}.${payloadPart}`);
  if (!verify(Buffer.from(signaturePart, "base64url"), message, Buffer.from(key.pub as string, "base64url"))) return reject("signature", "invalid_signature");

  if (header.kid.split("#")[0] !== `did:web:${new URL(payload.resourceUrl as string).host}`) return reject("application", "signer_not_authorized");
  const problem = v.artifact === "offer" ? offerProblem(payload, v.context as typeof offerContext) : receiptProblem(payload, v.context as typeof receiptContext);
  return problem ? reject("application", problem) : { verdict: "accept", layer: null, reason: null };
}

function receiptProblem(payload: Json, { now, maxAgeSeconds, clockSkewSeconds, payment }: typeof receiptContext): string | null {
  const issuedAt = payload.issuedAt as number;
  if (now - issuedAt > maxAgeSeconds) return "receipt_too_old";
  if (issuedAt - now > clockSkewSeconds) return "receipt_issued_in_future";
  if (payload.network !== payment.network) return "network_mismatch";
  if (payload.resourceUrl !== payment.resourceUrl) return "resource_mismatch";
  if (payload.payer !== payment.payer) return "payer_mismatch";
  if (payload.transaction && payload.transaction !== payment.transaction) return "transaction_mismatch";
  return null;
}

function offerProblem(payload: Json, { now, resource, accepts }: typeof offerContext): string | null {
  if (payload.resourceUrl !== resource.url) return "resource_mismatch";
  const names = ["scheme", "network", "asset", "payTo", "amount"] as const;
  if (!accepts.some((terms) => names.every((name) => terms[name] === payload[name]))) return "no_matching_terms";
  if (payload.validUntil && now > (payload.validUntil as number)) return "offer_expired";
  return null;
}

// --------------------------------------------------------------- the files

/** Writes or compares the files, and decides every vector. Returns the problems found. */
export function run({ check, spec, log = console.log }: { check: boolean; spec?: string; log?: (line: string) => void }): string[] {
  const problems: string[] = [];
  const vectors = buildVectors();
  const count = (kind: Vector["kind"], layer: Layer | null) => vectors.filter((v) => v.kind === kind && v.expected.layer === layer).length;
  const index = {
    format: 1,
    specification: { pullRequest: "x402-foundation/x402#4599", commit: SPEC_COMMIT, file: "specs/extensions/extension-offer-and-receipt.md" },
    warning: "Test keys from public seeds. Never use them for anything else.",
    seeds: { [KID]: Buffer.from(SEED).toString("hex"), "the other key": Buffer.from(OTHER_SEED).toString("hex") },
    counts: {
      positive: count("positive", null),
      negative: { signature: count("negative", "signature"), "key-or-header": count("negative", "key-or-header"), application: count("negative", "application") },
      "accepted-edge-case": count("accepted-edge-case", null),
    },
    vectors: vectors.map((v) => v.name),
  };

  const files = new Map<string, unknown>([["index.json", index], ...vectors.map((v): [string, unknown] => [`${v.name}.json`, v])]);
  const directory = new URL("./", import.meta.url);
  for (const [name, content] of files) {
    const path = new URL(name, directory);
    const text = `${JSON.stringify(content, null, 2)}\n`;
    if (!check) writeFileSync(path, text);
    else if (!existsSync(path) || readFileSync(path, "utf8") !== text) problems.push(`${name} doesn't match what this script makes`);
  }
  const extra = readdirSync(directory).filter((name) => name.endsWith(".json") && !files.has(name) && !/^package(-lock)?\.json$/.test(name));
  for (const name of extra) problems.push(`${name} isn't made by this script`);

  const implementations: Array<[string, VerifyMlDsa65]> = [["noble", nobleVerify]];
  if (hasOpenssl) implementations.push(["openssl", opensslVerify]);
  log(`${"vector".padEnd(36)}${implementations.map(([name]) => `${name}: signature`.padEnd(20)).join("")}verdict`);
  for (const v of vectors) {
    const { verdict, layer, reason } = v.expected;
    const signatures = implementations.map(([name, verify]) => {
      const valid = signatureAlone(v, verify);
      if (valid !== v.expected.signatureValid) problems.push(`${v.name}: ${name} says the signature is ${valid ? "valid" : "invalid"}`);
      const got = decide(v, verify);
      if (got.verdict !== verdict || got.layer !== layer || got.reason !== reason) problems.push(`${v.name}: with ${name}, the verdict is ${JSON.stringify(got)}`);
      return valid ? "valid" : "invalid";
    });
    log(`${v.name.padEnd(36)}${signatures.map((s) => s.padEnd(20)).join("")}${layer ? `reject, ${layer}: ${reason}` : "accept"}`);
  }
  if (!hasOpenssl) log("NOT cross-checked: this Node.js has no ML-DSA in node:crypto, so only @noble/post-quantum ran.");

  if (spec !== undefined) {
    const text = readFileSync(spec, "utf8");
    for (const { section, quote } of Object.values(CITE)) if (!text.includes(quote)) problems.push(`Not in the specification: ${section} "${quote}"`);
    if (!text.includes(`"${receiptJws}"`)) problems.push("receipt-valid isn't the receipt in Appendix A");
    if (!text.includes(`"${JWK.pub as string}"`)) problems.push("The public key isn't the one in Appendix A");
    log(`Compared ${Object.keys(CITE).length} quotes, the key and the receipt of Appendix A with ${spec.split("/").at(-1)}.`);
  }
  log(`${vectors.length} vectors, Node.js ${process.versions.node}, OpenSSL ${process.versions.openssl}. ${problems.length ? `${problems.length} problems.` : check ? "Everything matches." : "Written."}`);
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const spec = args.includes("--spec") ? args[args.indexOf("--spec") + 1] : undefined;
  if (args.includes("--spec") && !spec) throw new Error("--spec needs the path of extension-offer-and-receipt.md");
  const problems = run({ check: args.includes("--check"), spec });
  for (const problem of problems) console.error(problem);
  if (problems.length) process.exitCode = 1;
}
