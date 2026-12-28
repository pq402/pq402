import { describe, expect, it } from "vitest";
import { COIN, MARK, markBands, markCoin, markFace, markSide } from "../src/components/dot-matrix/art/mark";

const cells = (rows: readonly string[], ink = /[^.]/) => rows.flatMap((row, y) => [...row].flatMap((c, x) => (ink.test(c) ? [`${x},${y}`] : [])));

describe("the dot P in the hub", () => {
  it("is the logo: a stem as wide as the bowl's wall, and a hole that is closed all round", () => {
    expect(markFace[0]!.indexOf("W")).toBeGreaterThan(0);
    expect(markFace[12]).toBe(`${"W".repeat(7)}${".".repeat(13)}${"W".repeat(7)}${".".repeat(MARK.cols - 27)}`);
    expect(markFace[28]).toBe(`${"W".repeat(7)}${".".repeat(MARK.cols - 7)}`);
    for (const rows of [markFace, markSide, ...markBands]) { expect(rows).toHaveLength(MARK.rows); for (const row of rows) expect(row).toHaveLength(MARK.cols); }
  });
  it("has its coin in the exact middle of the hole, clear of the face", () => {
    const row = markFace[COIN.y]!, left = row.indexOf("."), right = row.indexOf("W", left);
    const column = markFace.map((r) => r[13]!), top = column.indexOf(".", column.indexOf("W")), bottom = column.indexOf("W", top);
    expect(COIN).toMatchObject({ x: (left + right) / 2, y: (top + bottom) / 2 });
    expect(right - left).toBeGreaterThan(COIN.size + 2);
    expect(bottom - top).toBeGreaterThan(COIN.size + 2);
    expect(markCoin.map((r) => [...r].reverse().join(""))).toEqual([...markCoin]);
    expect([...markCoin].reverse()).toEqual([...markCoin]);
  });
  it("lights every dot of the face once, and no other", () => {
    expect(markBands.flatMap((band) => cells(band)).sort()).toEqual(cells(markFace).sort());
  });
  it("never puts a side dot under the face", () => {
    const face = new Set(cells(markFace));
    expect(cells(markSide).filter((c) => face.has(c))).toEqual([]);
  });
});
