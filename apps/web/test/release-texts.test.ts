import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { version } from "../../../packages/sdk/package.json";

const root = new URL("../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");
const list = (folder: string, end: string) => (readdirSync(new URL(folder, root), { recursive: true }) as string[])
  .filter((path) => path.endsWith(end) && !/(^|[/\\])(node_modules|\.next|dist)[/\\]/.test(path)).map((path) => folder + path);

/** The other places are checked by home.test.ts, proof.test.ts, readiness.test.ts and scripts/release-notes.mjs. */
it.each([
  ["apps/web/src/content/docs/cli.tsx", `This page describes version ${version}.`],
  ["apps/web/src/content/docs/cli.tsx", `Prints the version, such as <code>${version}</code>.`],
  ["apps/web/src/content/docs/sdk.tsx", `<code>@pq402xyz/sdk</code> ${version} exports`],
  ["apps/web/src/content/docs/samples/agents.ts", `pq402-wire = "${version}"`],
  ["apps/web/src/content/home.ts", `v${version} is live.`],
  ["skills/pq402/SKILL.md", `\`@pq402xyz/mcp\` ${version}.`],
])("%s has the current version: %s", (path, text) => expect(read(path)).toContain(text));

it("the examples accept the current version of our packages", () => {
  const [major, minor] = version.split(".");
  const manifests = list("examples/", "/package.json");
  expect(manifests.length).toBeGreaterThan(4);
  for (const path of manifests) expect(read(path), path).toMatch(new RegExp(`"@pq402xyz/(?:sdk|adapters)": "(?:[^"]* )?\\^${major}\\.${minor}\\.0"`));
});

it('no text says "after 0.x.y" about an older version, because a release has it by then', () => {
  const files = ["README.md", "llms.txt", ...list("docs/", ".md"), ...list("examples/", ".md"), ...list("packages/", ".md"), ...list("skills/", ".md"), ...list("apps/web/src/content/", ".ts"), ...list("apps/web/src/content/", ".tsx")];
  expect(files.length).toBeGreaterThan(50);
  const old = files.flatMap((path) => [...read(path).matchAll(/\bafter (?:SDK |version )?(\d+\.\d+\.\d+)/gi)].filter((match) => match[1] !== version).map((match) => `${path}: ${match[0]}`));
  expect(old).toEqual([]);
});
