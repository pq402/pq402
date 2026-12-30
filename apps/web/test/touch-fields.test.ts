import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const read = (file: string) => readFileSync(resolve(import.meta.dirname, "../src/components", file), "utf8").replace(/\/\*[^]*?\*\//g, "");
/** Everything inside the media blocks with exactly this condition. */
function inside(css: string, condition: string): string {
  let found = "";
  for (let at = css.indexOf(`@media ${condition} {`); at >= 0; at = css.indexOf(`@media ${condition} {`, at + 1)) {
    let end = css.indexOf("{", at) + 1;
    const from = end;
    for (let depth = 1; depth > 0; end += 1) depth += css[end] === "{" ? 1 : css[end] === "}" ? -1 : 0;
    found += css.slice(from, end - 1);
  }
  return found;
}

/** iOS zooms into a field below 16px on focus. A phone held sideways is wider than 799px, so the width alone doesn't find it. */
it.each([["tools/Limits.module.css", ".field input"], ["page.module.css", ".input"], ["pay/fields.module.css", ".box input"]])("fields in %s have 16px text on every touch screen", (file, selector) => {
  const css = inside(read(file), "(max-width: 799px), (pointer: coarse)");
  const rules = css.split("}").filter((rule) => rule.split("{")[0]!.split(",").some((one) => one.trim() === selector));
  expect(rules.join("}")).toMatch(/font-size: (16px|max\(16px,)/);
});
