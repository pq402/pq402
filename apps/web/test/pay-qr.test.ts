import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { qrMatrix, qrPath } from "@/lib/qr";

const url = "solana:https%3A%2F%2Fpq402.com%2Fapi%2Fv1%2Fpay%2Fqr%2Fqa_aB3dE6gHaB3dE6gH";
/** A code was drawn for lengths that need each version from 1 to 10 and read by macOS Vision and CoreImage. These are the same codes. */
const fingerprint = (rows: boolean[][]) => createHash("sha256").update(rows.map((row) => row.map(Number).join("")).join("\n")).digest("hex").slice(0, 16);

/** Reads a version up to 6 back: format bits, mask, zigzag and blocks. It shares no code with the encoder. */
function read(rows: boolean[][]): string {
  const size = rows.length, version = (size - 17) / 4;
  let format = 0;
  for (const x of [0, 1, 2, 3, 4, 5, 7, 8]) format = (format << 1) | Number(rows[8]![x]);
  for (const y of [7, 5, 4, 3, 2, 1, 0]) format = (format << 1) | Number(rows[y]![8]);
  format ^= 0x5412;
  expect(format >>> 13).toBe(0); // Level M.
  const mask = (format >>> 10) & 7;
  const flip = [(r: number, c: number) => (r + c) % 2, (r: number) => r % 2, (_: number, c: number) => c % 3, (r: number, c: number) => (r + c) % 3,
    (r: number, c: number) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2, (r: number, c: number) => ((r * c) % 2) + ((r * c) % 3), (r: number, c: number) => (((r * c) % 2) + ((r * c) % 3)) % 2, (r: number, c: number) => (((r + c) % 2) + ((r * c) % 3)) % 2][mask]!;
  const align = version > 1 ? size - 7 : -10;
  const isData = (r: number, c: number) => !(r === 6 || c === 6 || (r < 9 && (c < 9 || c >= size - 8)) || (r >= size - 8 && c < 9) || (Math.abs(r - align) <= 2 && Math.abs(c - align) <= 2));
  const bits: number[] = [];
  let up = true;
  for (let c = size - 1; c > 0; c -= 2) {
    if (c === 6) c--;
    for (let i = 0; i < size; i++) { const r = up ? size - 1 - i : i; for (const at of [c, c - 1]) if (isData(r, at)) bits.push(Number(rows[r]![at]) ^ Number(flip(r, at) === 0)); }
    up = !up;
  }
  const bytes = Array.from({ length: bits.length >> 3 }, (_, i) => parseInt(bits.slice(i * 8, i * 8 + 8).join(""), 2));
  const [blocks, perBlock] = [[1, 16], [1, 28], [1, 44], [2, 32], [2, 43], [4, 27]][version - 1]!;
  const data = Array.from({ length: blocks! }, (_, b) => Array.from({ length: perBlock! }, (_, i) => bytes[i * blocks! + b]!)).flat();
  expect(data[0]! >>> 4).toBe(4);
  const length = ((data[0]! & 15) << 4) | (data[1]! >>> 4);
  return Buffer.from(Array.from({ length }, (_, i) => ((data[i + 2 - 1]! & 15) << 4) | (data[i + 2]! >>> 4))).toString("utf8");
}

describe("QR codes", () => {
  it.each(["a", "Hello, world!", "pq402 ü €", url.slice(0, 40), url.slice(0, 62), url, url + "X".repeat(20)])("can be read back: %s", (text) => expect(read(qrMatrix(text))).toBe(text));
  it("are the codes that real decoders read", () => {
    const text = "solana:https%3A%2F%2Fpq402.com%2Fapi%2Fv1%2Fpay%2Fqr%2Fqa_" + "aB3dE6gH".repeat(30);
    expect([1, 14, 20, 26, 40, 60, 80, 100, 115, 150, 175, 213].map((n) => fingerprint(qrMatrix(text.slice(0, n))))).toMatchInlineSnapshot(`
      [
        "5ecbbc46665c1a6d",
        "475ba24e1d0744ad",
        "259bdd4c8bba5417",
        "439b81532423cd8e",
        "347f01af3299f959",
        "667bdb1ec3267ec5",
        "8e9cf9cbef61d78d",
        "c229f6ea98dd06cb",
        "6e635f62770438ce",
        "4d7b5a17e153c7cf",
        "4d72de74aa93cab1",
        "a4d57dd45e740b4b",
      ]
    `);
  });
  it("fit a payment address with room to spare, and refuse what is too long", () => {
    expect(qrMatrix(url).length).toBeLessThanOrEqual(41);
    expect(qrMatrix("x".repeat(213)).length).toBe(57);
    expect(() => qrMatrix("x".repeat(214))).toThrow("too long");
  });
  it("draw a quiet zone", () => {
    const { path, size } = qrPath("a");
    expect(size).toBe(29);
    expect(path.startsWith("M4 4h7v1H4z")).toBe(true);
  });
});
