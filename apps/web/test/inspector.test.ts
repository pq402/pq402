import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  agentFromKeypair, base58Encode, buildDualSignedPaymentMessage, bytesToBase64, bytesToHex, concatBytes, deriveMlDsa44Keypair, encodeMlDsaTypedSignature,
  hexToBytes, serializeMessageV2, serializeTransactionV2, signMlDsa44, transactionIndexKey, unsignedTypedSignatures,
} from "@pq402xyz/sdk";
import { allPassed, byteRects, dissect, hexLines, locate, planChecks, readInput, runCheck, type Region } from "@/lib/inspect-dissect";

const root = resolve(import.meta.dirname, "../../..");
type Vector = { name: string; wireHex: string; transactionId: string };
type Invalid = { name: string; from?: string; wireHex?: string; truncateTo?: number; patch?: { offset: number; hex: string }[]; append?: { hex: string; repeat: number } };
const vectors = JSON.parse(readFileSync(resolve(root, "spec/vectors/transaction-v2.json"), "utf8")) as { valid: Vector[]; invalid: Invalid[] };
const ids = JSON.parse(readFileSync(resolve(root, "spec/vectors/transaction-id.json"), "utf8")) as { valid: { name: string; transactionId: string; wireHex: string[] }[] };
const find = (name: string) => vectors.valid.find((v) => v.name === name)!;
const same = find("facilitator-is-recipient"), separate = find("separate-recipient");
const wire = hexToBytes(same.wireHex);

function invalid(name: string): Uint8Array {
  const v = vectors.invalid.find((entry) => entry.name === name)!;
  let bytes = hexToBytes(v.wireHex ?? find(v.from!).wireHex);
  if (v.truncateTo !== undefined) bytes = bytes.slice(0, v.truncateTo);
  for (const { offset, hex } of v.patch ?? []) bytes.set(hexToBytes(hex), offset);
  return v.append ? concatBytes(bytes, hexToBytes(v.append.hex.repeat(v.append.repeat))) : bytes;
}
const flip = (at: number) => { const copy = wire.slice(); copy[at]! ^= 1; return copy; };
const check = (bytes: Uint8Array, id?: string) => planChecks(dissect(bytes), id).map(runCheck);
const states = (bytes: Uint8Array, id?: string) => Object.fromEntries(check(bytes, id).map((c) => [c.key, c.state]));
const PASS = { "address-0": "pass", "signature-0": "pass", "address-1": "pass", "signature-1": "pass", id: "computed" };

/** Regions, and the fields in each, must follow one another without a gap or an overlap. */
function expectWhole(regions: Region[], total: number) {
  let at = 0;
  for (const region of regions) {
    expect(region.offset).toBe(at);
    if (region.parts.length) {
      for (const part of region.parts) { expect(part.offset).toBe(at); expect(part.meaning).not.toBe(""); at += part.length; }
    } else { expect(region.kind).toBe("headroom"); expect(at).toBe(total); at += region.length; }
    expect(at).toBe(region.offset + region.length);
  }
  expect(at).toBe(8192);
}

describe("dissector regions", () => {
  it("adds up to 8,192 for every valid vector", () => {
    for (const { wireHex } of [...vectors.valid, ...ids.valid.flatMap((v) => v.wireHex.map((hex) => ({ wireHex: hex })))]) {
      const bytes = hexToBytes(wireHex);
      expectWhole(dissect(bytes).regions, bytes.length);
    }
  });
  it("reads the 7,632 and 7,664-byte layouts from the bytes", () => {
    const sizes = (v: Vector) => dissect(hexToBytes(v.wireHex)).regions.map((r) => [r.kind, r.offset, r.length]);
    expect(sizes(same)).toEqual([["header", 0, 42], ["message", 42, 122], ["signer", 164, 3734], ["signer", 3898, 3734], ["headroom", 7632, 560]]);
    expect(sizes(separate)).toEqual([["header", 0, 42], ["message", 42, 154], ["signer", 196, 3734], ["signer", 3930, 3734], ["headroom", 7664, 528]]);
    const signer = dissect(wire).regions[2]!;
    expect(signer.parts.map((p) => [p.name, p.offset, p.length])).toEqual([["Signer 1 · scheme", 164, 1], ["Signer 1 · bump", 165, 1], ["Signer 1 · public key", 166, 1312], ["Signer 1 · signature", 1478, 2420]]);
  });
  it("matches the message table in WIRE-FORMAT.md", () => {
    const doc = readFileSync(resolve(root, "docs/WIRE-FORMAT.md"), "utf8");
    const table = doc.slice(doc.indexOf("## Message"), doc.indexOf("## Typed signature"));
    const rows = [...table.matchAll(/^\| (\d+) \| (\d+) \| ([^|]+) \| ([^|]+) \|$/gm)].map(([, offset, length, name, value]) => ({ offset: Number(offset), length: Number(length), name: name!.trim(), value: value! }));
    expect(rows.length).toBe(19);
    const parts = dissect(wire).regions.filter((r) => r.kind === "header" || r.kind === "message").flatMap((r) => r.parts);
    // The table is as fine as the fields or finer, so each field is one or more whole rows.
    for (const part of parts) {
      const inside = rows.filter((r) => r.offset >= part.offset && r.offset < part.offset + part.length);
      expect(inside[0]?.offset, part.name).toBe(part.offset);
      expect(inside.reduce((sum, r) => sum + r.length, 0), part.name).toBe(part.length);
    }
    expect(rows.at(-1)!.offset + rows.at(-1)!.length).toBe(parts.at(-1)!.offset + parts.at(-1)!.length);
    // And the bytes the table prints are the bytes at those offsets.
    let compared = 0;
    for (const row of rows) {
      const hex = /^`([0-9a-f ]+)`/.exec(row.value)?.[1]?.replace(/ /g, "");
      if (hex?.length !== row.length * 2) continue;
      expect(bytesToHex(wire.subarray(row.offset, row.offset + row.length)), row.name).toBe(hex);
      compared += 1;
    }
    expect(compared).toBeGreaterThanOrEqual(12);
  });
  it("handles one signer, as in a transaction confirmed on Edgenet", () => {
    const real = ids.valid.find((v) => v.name === "confirmed-on-edgenet")!;
    const bytes = hexToBytes(real.wireHex[0]!);
    expect(dissect(bytes).regions.filter((r) => r.kind === "signer")).toHaveLength(1);
    expect(states(bytes, real.transactionId)).toEqual({ "address-0": "pass", "signature-0": "pass", id: "pass" });
  });
  it("shows an Ed25519 signer at its own size", () => {
    const d = dissect(invalid("ed25519-payer"));
    expect(d.regions[3]).toMatchObject({ name: "Signer 2 · Ed25519", length: 65 });
    expect(d.regions[3]!.parts.map((p) => p.length)).toEqual([1, 64]);
    expectWhole(d.regions, d.wire.length);
  });
  it("has no headroom region when a transaction fills the frame", () => {
    const [a, b, c] = [1, 2, 3].map((n) => new Uint8Array(32).fill(n)) as [Uint8Array, Uint8Array, Uint8Array];
    const make = (size: number) => {
      const message = serializeMessageV2({ numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1, lifetimeSpecifier: c, addresses: [a, b], instructions: [{ programIndex: 1, accountIndexes: [0], data: new Uint8Array(size) }] });
      return serializeTransactionV2(message, [new Uint8Array(65)]);
    };
    const full = make(8192 - make(0).length);
    expect(full.length).toBe(8192);
    expect(dissect(full).regions.map((r) => r.kind)).toEqual(["header", "message", "signer"]);
    expectWhole(dissect(full).regions, 8192);
  });
  it("claims nothing about signatures before they are checked", () => {
    expect(dissect(wire).inspection.signatures.map((s) => s.state)).toEqual(["unchecked", "unchecked"]);
    expect(dissect(flip(1478)).inspection.signatures.map((s) => s.state)).toEqual(["unchecked", "unchecked"]);
  });
});

describe("byte map", () => {
  it("covers exactly the bytes of each range", () => {
    for (const [offset, length] of [[0, 42], [42, 122], [164, 1], [166, 1312], [1478, 2420], [7632, 560], [0, 8192], [128, 128], [100, 60]] as const) {
      const cells = byteRects(offset, length, 128).flatMap((r) => Array.from({ length: r.width * r.height }, (_, i) => (r.y + Math.floor(i / r.width)) * 128 + r.x + (i % r.width)));
      expect(cells.sort((a, b) => a - b)).toEqual(Array.from({ length }, (_, i) => offset + i));
    }
  });
  it("finds the region and field at a byte", () => {
    const d = dissect(wire);
    const names = [0, 41, 42, 163, 164, 165, 166, 1478, 3897, 3898, 7631].map((at) => locate(d, at)?.part?.name);
    expect(names).toEqual(["Version byte", "Counts", "Address 0 · fee payer", "Instruction 0 payload", "Signer 1 · scheme", "Signer 1 · bump", "Signer 1 · public key", "Signer 1 · signature", "Signer 1 · signature", "Signer 2 · scheme", "Signer 2 · signature"]);
    expect(locate(d, 7632)).toMatchObject({ region: { kind: "headroom" }, part: undefined });
    expect(locate(d, 8192)).toBeNull();
  });
  it("prints the real bytes, and none past the end", () => {
    expect(hexLines(wire, 0, 20, 16)).toBe("0000  82 02 00 01 0c 00 00 00 05 05 05 05 05 05 05 05\n0016  05 05 05 05");
    expect(hexLines(wire, 0, wire.length, 16).replace(/^\d{4} /gm, "").replace(/\s/g, "")).toBe(same.wireHex);
    expect(hexLines(wire, 7632, 560, 16)).toBe("");
  });
});

describe("inspector input", () => {
  it("tells IDs, Mainnet signatures and bytes apart", () => {
    expect(readInput(`  ${same.transactionId.toUpperCase()}\n`)).toEqual({ kind: "id", id: same.transactionId });
    expect(readInput(transactionIndexKey(same.transactionId))).toEqual({ kind: "id", id: same.transactionId });
    const signature = base58Encode(new Uint8Array(64).fill(7));
    expect(readInput(signature)).toEqual({ kind: "mainnet", signature });
    for (const text of [same.wireHex, `0x${same.wireHex}`, bytesToBase64(wire)]) {
      const input = readInput(text);
      expect(input.kind === "wire" && bytesToHex(input.wire)).toBe(same.wireHex);
    }
  });
  it("refuses empty, odd, foreign and huge text", () => {
    expect(() => readInput(" ")).toThrow("Paste a transaction first");
    expect(() => readInput(same.wireHex.slice(1))).toThrow("odd number of digits");
    expect(() => readInput("not a transaction!")).toThrow("not base64 or hex");
    expect(() => readInput("8".repeat(60_001))).toThrow("too long");
  });
  it("says what is wrong with bytes it can't read", () => {
    const cases: [string, RegExp][] = [
      ["wrong-version-byte", /starts with 0x81/], ["message-cut-short", /cut short\. It has 100 bytes/], ["last-byte-missing", /cut short.*signature 2 of 2 would end at byte 7,632/],
      ["trailing-byte", /is 1 extra byte/], ["padded-to-exactly-the-cap", /are 560 extra bytes/], ["one-byte-over-the-cap", /is 8,193 bytes.*at most 8,192/],
      ["unknown-scheme", /Signature 2 has scheme byte 0x02/], ["claims-one-signer-but-has-two", /3,734 extra bytes/], ["claims-three-signers-but-has-two", /scheme byte of signature 3 of 3/],
      ["address-listed-twice", /rule: An address appears twice/], ["thirteen-signers", /./],
    ];
    for (const [name, message] of cases) expect(() => dissect(invalid(name)), name).toThrow(message);
    expect(() => dissect(new Uint8Array())).toThrow("Paste a transaction first");
  });
  it("refuses every malformed vector, and a cut at any length, in plain words", () => {
    const malformed = vectors.invalid.filter((v) => ["malformed", "too_large"].includes((v as { error?: string }).error ?? "") && v.name !== "one-signer");
    expect(malformed.length).toBeGreaterThan(20);
    for (const { name } of malformed) expect(() => dissect(invalid(name)), name).toThrow(Error);
    for (let length = 1; length < wire.length; length += length < 300 ? 1 : 97) expect(() => dissect(wire.slice(0, length)), String(length)).toThrow("cut short");
  });
});

describe("local verification", () => {
  it("passes every valid vector", () => {
    for (const { wireHex, transactionId } of vectors.valid) {
      const done = check(hexToBytes(wireHex), transactionId);
      expect(done.map((c) => c.state)).toEqual(["pass", "pass", "pass", "pass", "pass"]);
      expect(allPassed(done)).toBe(true);
      for (const { ms } of done) expect(ms).toBeGreaterThanOrEqual(0);
    }
    expect(states(wire)).toEqual(PASS);
    expect(allPassed(check(wire))).toBe(true);
  });
  it("catches each kind of tampering", () => {
    const cases: [string, number, Partial<Record<keyof typeof PASS, string>>][] = [
      ["message", 156, { "signature-0": "fail", "signature-1": "fail" }],
      ["signature 1", 1478, { "signature-0": "fail" }],
      ["signature 2", 7631, { "signature-1": "fail" }],
      ["key 1", 166, { "address-0": "fail", "signature-0": "fail" }],
      ["key 2", 3900, { "address-1": "fail", "signature-1": "fail" }],
      // The signature doesn't cover the bump. Only the address check can catch it.
      ["bump 1", 165, { "address-0": "fail" }],
      ["bump 2", 3899, { "address-1": "fail" }],
    ];
    for (const [name, at, changed] of cases) {
      expect(states(flip(at)), name).toEqual({ ...PASS, ...changed });
      expect(allPassed(check(flip(at))), name).toBe(false);
    }
    // The ID covers the message and nothing else.
    expect(states(flip(156), same.transactionId).id).toBe("fail");
    expect(states(flip(1478), same.transactionId).id).toBe("pass");
  });
  it("catches swapped signatures", () => {
    const only = wire.slice(); only.set(wire.subarray(5212, 7632), 1478); only.set(wire.subarray(1478, 3898), 5212);
    expect(states(only)).toEqual({ ...PASS, "signature-0": "fail", "signature-1": "fail" });
    const whole = wire.slice(); whole.set(wire.subarray(3898, 7632), 164); whole.set(wire.subarray(164, 3898), 3898);
    expect(states(whole)).toEqual({ ...PASS, "address-0": "fail", "signature-0": "fail", "address-1": "fail", "signature-1": "fail" });
  });
  it("catches a genuine signature made for another address", () => {
    const [fee, agent] = [1, 2].map((n) => agentFromKeypair(deriveMlDsa44Keypair(new Uint8Array(32).fill(n)))) as [ReturnType<typeof agentFromKeypair>, ReturnType<typeof agentFromKeypair>];
    const message = wire.subarray(0, 164);
    const wrong = signMlDsa44(message, agent.secretKey!, { context: fee.address });
    const bytes = serializeTransactionV2(message, [wire.subarray(164, 3898), encodeMlDsaTypedSignature(agent.bump, agent.publicKey, wrong)]);
    expect(states(bytes)).toEqual({ ...PASS, "signature-1": "fail" });
  });
  it("reports unsigned placeholders and Ed25519 signers as neither valid nor passed", () => {
    const [fee, agent] = [1, 2].map((n) => agentFromKeypair(deriveMlDsa44Keypair(new Uint8Array(32).fill(n)))) as [ReturnType<typeof agentFromKeypair>, ReturnType<typeof agentFromKeypair>];
    const { message } = buildDualSignedPaymentMessage({ feePayer: fee.address, payer: agent.address, payTo: fee.address, lamports: 1n, recentBlockhash: new Uint8Array(32).fill(4) });
    const unsigned = serializeTransactionV2(message, unsignedTypedSignatures([fee, agent]));
    expect(states(unsigned)).toEqual({ ...PASS, "signature-0": "unsigned", "signature-1": "unsigned" });
    expect(dissect(unsigned).regions[2]!.meaning).toContain("not signed yet");
    expect(states(invalid("ed25519-payer"))["signature-1"]).toBe("skipped");
    for (const bytes of [unsigned, invalid("ed25519-payer")]) expect(allPassed(check(bytes))).toBe(false);
  });
  it("compares the ID only when one was asked for", () => {
    expect(states(wire, same.transactionId.toUpperCase()).id).toBe("pass");
    const other = check(wire, separate.transactionId);
    expect(other.at(-1)).toMatchObject({ key: "id", state: "fail" });
    expect(other.at(-1)!.detail).toContain(same.transactionId);
    expect(allPassed(other)).toBe(false);
  });
});

describe("no network", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("dissects and verifies without a request", () => {
    const used = vi.fn(() => { throw new Error("The network was used"); });
    for (const name of ["fetch", "XMLHttpRequest", "WebSocket", "EventSource"]) vi.stubGlobal(name, used);
    vi.stubGlobal("navigator", { sendBeacon: used });
    // Runs to the end in one synchronous step, so nothing can be sent and waited for either.
    expect(allPassed(check(wire, same.transactionId))).toBe(true);
    expect(used).not.toHaveBeenCalled();
  });
});
