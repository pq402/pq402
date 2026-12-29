import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const src = resolve(import.meta.dirname, "../src");
const read = (file: string) => readFileSync(resolve(src, file), "utf8");
const color = (name: string) => new RegExp(`--pq-${name}: (#[0-9a-f]{6})`).exec(read("styles/tokens.css"))![1]!;
const light = (hex: string) => { const [r, g, b] = [1, 3, 5].map((i) => { const v = parseInt(hex.slice(i, i + 2), 16) / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!; };
const contrast = (a: string, b: string) => { const [low, high] = [light(a), light(b)].sort((x, y) => x - y); return (high! + 0.05) / (low! + 0.05); };

/** WCAG 2.2 asks for 3 to 1 between a focus outline and what is behind it. */
it("focus outlines are dark wherever the orange one would be too faint", () => {
  for (const ground of [color("orange"), color("pink"), color("pale"), "#ffe5dd"]) {
    expect(contrast(color("orange"), ground), ground).toBeLessThan(3);
    expect(contrast(color("dark"), ground), ground).toBeGreaterThan(3);
  }
  for (const [file, selector] of [
    ["components/site/site.module.css", ".pink :focus-visible"],
    ["components/site/site.module.css", ".orange .arrow:focus-visible"],
    ["components/page.module.css", ".intro :focus-visible"],
    ["components/docs/home.module.css", ".paths > li[data-ground=pink] :focus-visible"],
    ["components/docs/docs.module.css", ".note a:focus-visible"],
  ] as const) {
    const rule = read(file).split("\n").find((line) => line.split("{")[0]!.split(",").some((s) => s.trim() === selector));
    expect(rule, selector).toContain("outline-color: var(--pq-dark)");
  }
  // The command sits on its own dark ground inside the orange band.
  expect(read("components/site/CapabilitiesBand.module.css")).toContain(".command :focus-visible { outline-color: var(--pq-white); }");
});
