import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const read = (file: string) => readFileSync(resolve(import.meta.dirname, "../src/components", file), "utf8");
/** The declarations of the first rule with exactly this selector, from where `after` starts. */
const rule = (css: string, selector: string, after = "") => css.slice(css.indexOf(after)).split("\n").map((line) => line.trim()).find((line) => line.startsWith(`${selector} {`)) ?? "";

/** Phones and browsers can enlarge the text alone. The bar is as wide as before, so its parts need somewhere to go. */
it("the header wraps large text, and the menu button keeps its place", () => {
  const css = read("site/SiteNav.module.css"), phone = "@media (max-width: 799px)";
  for (const selector of [".bar", ".nav > ul", ".actions"]) expect(rule(css, selector), selector).toContain("flex-wrap: wrap");
  expect(rule(css, ".bar")).toContain("max-width: calc(100% - 32px)");
  expect(rule(css, ".cta")).not.toContain("nowrap");
  // Out of the row, with the bar's padding as wide as the button, its corner and a gap.
  expect(rule(css, ".actions .toggle", phone)).toMatch(/position: absolute; top: 6px; right: 6px;/);
  expect(rule(css, ".bar", phone)).toMatch(/position: relative;.* padding: 6px 54px 6px 12px;/);
  expect(rule(read("BarSlot.module.css"), ".slot")).toContain("flex-wrap: wrap");
});

it("/limits shows all of a large date, and phones offer digits for the number of blocks", () => {
  expect(rule(read("tools/Limits.module.css"), ".field input::-webkit-datetime-edit-fields-wrapper, .field input::-webkit-date-and-time-value")).toContain("white-space: normal");
  expect(read("tools/LimitsTool.tsx")).toMatch(/\{\.\.\.field\('freezeAfter'\)\} type="number" inputMode="numeric"/);
});
