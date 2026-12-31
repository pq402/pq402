// Prints the changelog section for the version that the packages and the Rust crate share. In a release it also
// checks the tag. It fails if the version has no section, or if the packages don't fit together.
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const { version } = JSON.parse(read("packages/sdk/package.json"));
const others = ["mcp", "adapters"].map((name) => JSON.parse(read(`packages/${name}/package.json`)));

for (const { name, version: own, dependencies } of others) {
  if (own !== version) {
    console.error(`${name} says ${own} in its package.json, but packages/sdk/package.json says ${version}.`);
    process.exit(1);
  }
  const range = dependencies["@pq402xyz/sdk"];
  if (!accepts(range, version)) {
    console.error(`${name} asks for @pq402xyz/sdk ${range}, which doesn't accept ${version}.`);
    process.exit(1);
  }
}
const crate = /^version = "(.+)"$/m.exec(read("crates/pq402-wire/Cargo.toml"))?.[1];
if (crate !== version) {
  console.error(`crates/pq402-wire/Cargo.toml says ${crate}, but packages/sdk/package.json says ${version}.`);
  process.exit(1);
}

/** Only for ranges like ^0.4.0, because this runs before anything is installed. */
function accepts(range, version) {
  const parse = (text) => /^(\d+)\.(\d+)\.(\d+)$/.exec(text)?.slice(1).map(Number);
  const least = range.startsWith("^") && parse(range.slice(1));
  const actual = parse(version);
  if (!least || !actual) return false;
  // A caret keeps the first number that isn't zero, and everything before it.
  const first = least.findIndex((part) => part > 0);
  const differs = actual.findIndex((part, i) => part !== least[i]);
  return differs === -1 || (differs > first && actual[differs] > least[differs]);
}

const { GITHUB_REF_TYPE, GITHUB_REF_NAME } = process.env;
if (GITHUB_REF_TYPE === "tag" && GITHUB_REF_NAME !== `v${version}`) {
  console.error(`The tag is ${GITHUB_REF_NAME}, but packages/sdk/package.json says ${version}.`);
  process.exit(1);
}

const section = read("CHANGELOG.md")
  .split(/^## /m)
  .find((part) => part.startsWith(`[${version}] `));
const notes = section?.slice(section.indexOf("\n")).trim();
if (!notes) {
  console.error(`CHANGELOG.md has nothing for ${version}.`);
  process.exit(1);
}

if (GITHUB_REF_TYPE === "tag" && /unreleased/i.test(section.split("\n")[0])) {
  console.error(`CHANGELOG.md still says that ${version} is unreleased. Give it a date before tagging.`);
  process.exit(1);
}

// The changelog links to files in the repository, which don't exist beside a GitHub release.
console.log(notes.replace(/\]\((?!https?:)/g, `](https://github.com/pq402/pq402/blob/v${version}/`));
