import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";

export const LIMITS = { fileBytes: 5_000_000, files: 20_000, entries: 200_000, depth: 64, lineLength: 20_000 };

/** Dependencies and build output. Every directory whose name starts with a dot is skipped too. */
const SKIPPED_DIRECTORIES = new Set(["node_modules", "target", "dist", "build", "out", "coverage", "vendor"]);
const SOURCE = /\.(?:[cm]?[jt]s|[jt]sx|rs)$/;
/** Declarations and minified files hold no logic of their own. */
const NOT_SOURCE = /\.d\.[cm]?ts$|\.min\.[cm]?js$/;
const MANIFEST = /^(?:package\.json|Cargo\.toml)$/;

export interface ScanFile {
  /** Relative to the scanned directory, with forward slashes. */
  path: string;
  text: string;
}

export interface Files {
  files: ScanFile[];
  /** Files with a matching name that weren't scanned. */
  skipped: { large: number; bundled: number; unreadable: number };
  /** Whether a limit ended the walk early, so files may be missing. */
  truncated: boolean;
}

/** Plain code-unit order, so that the result doesn't depend on the computer's language. */
export const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

interface IgnoreRule {
  segments: string[];
  /** The directory of the .gitignore, as path segments. */
  base: string[];
  anywhere: boolean;
  directoryOnly: boolean;
  negated: boolean;
}

/**
 * Reads the common part of .gitignore's syntax: comments, `!`, `*`, `?`, `**`, a leading or inner slash,
 * and a trailing slash. A pattern with a `[` class is left out, so its files are scanned.
 */
function parseIgnore(text: string, base: string[]): IgnoreRule[] {
  return text.split(/\r?\n/).flatMap((raw) => {
    let line = raw.replace(/(?<!\\)\s+$/, "");
    if (!line || line.startsWith("#") || line.includes("[") || line.length > 1_000) return [];
    const negated = line.startsWith("!");
    if (negated) line = line.slice(1);
    const directoryOnly = line.endsWith("/");
    if (directoryOnly) line = line.slice(0, -1);
    const anywhere = !line.includes("/");
    const segments = line.replace(/^\//, "").split("/");
    return segments.every(Boolean) ? [{ segments, base, anywhere, directoryOnly, negated }] : [];
  });
}

/** Matches with wildcards that stand for any run of items. Only the last wildcard needs a second try, so it is never slow. */
function wild<T>(pattern: T[], value: T[], isWild: (item: T) => boolean, same: (pattern: T, value: T) => boolean): boolean {
  let p = 0;
  let v = 0;
  let star = -1;
  let from = 0;
  while (v < value.length) {
    if (p < pattern.length && isWild(pattern[p]!)) {
      star = p++;
      from = v;
    } else if (p < pattern.length && same(pattern[p]!, value[v]!)) {
      p++;
      v++;
    } else if (star !== -1) {
      p = star + 1;
      v = ++from;
    } else return false;
  }
  while (p < pattern.length && isWild(pattern[p]!)) p++;
  return p === pattern.length;
}

function sameSegment(pattern: string, name: string): boolean {
  // Split into units, where an escaped character stands for itself.
  const units = pattern.match(/\\?[^]/gu) ?? [];
  return wild(units, [...name], (unit) => unit === "*", (unit, char) => unit === "?" || unit.replace(/^\\(?=.)/su, "") === char);
}

function isIgnored(rules: IgnoreRule[], path: string[], directory: boolean): boolean {
  let ignored = false;
  for (const rule of rules) {
    if (rule.directoryOnly && !directory) continue;
    const inside = path.slice(rule.base.length);
    const { segments } = rule;
    const matches = rule.anywhere
      ? sameSegment(segments[0]!, inside.at(-1)!)
      : segments.at(-1) === "**"
        ? // `a/**` is everything inside `a`, and not `a` itself.
          inside.length > 1 && wild(segments, inside.slice(0, -1).concat("x"), (item) => item === "**", sameSegment) && inside.length >= segments.length
        : wild(segments, inside, (item) => item === "**", sameSegment);
    if (matches) ignored = !rule.negated;
  }
  return ignored;
}

/** Reads a regular file without following a link. Null if it can't be read, and "large" if it is over the limit. */
function read(path: string): string | "large" | null {
  let file: number | undefined;
  try {
    file = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const { size } = fstatSync(file);
    if (!fstatSync(file).isFile()) return null;
    if (size > LIMITS.fileBytes) return "large";
    const bytes = Buffer.alloc(size);
    let length = 0;
    for (let count; length < size && (count = readSync(file, bytes, length, size - length, null)); ) length += count;
    return bytes.toString("utf8", 0, length);
  } catch {
    return null;
  } finally {
    if (file !== undefined) closeSync(file);
  }
}

const isBundled = (text: string) => text.split("\n").some((line) => line.length > LIMITS.lineLength);

/** Reads the sources and manifests under a directory, or one file. Symbolic links inside it are never followed. */
export function readFiles(root: string): Files {
  const start = realpathSync(root);
  const result: Files = { files: [], skipped: { large: 0, bundled: 0, unreadable: 0 }, truncated: false };
  let entries = 0;

  const add = (path: string, relative: string) => {
    if (result.files.length >= LIMITS.files) {
      result.truncated = true;
      return;
    }
    const text = read(path);
    if (text === null) result.skipped.unreadable++;
    else if (text === "large") result.skipped.large++;
    else if (isBundled(text)) result.skipped.bundled++;
    else result.files.push({ path: relative, text });
  };

  const walk = (directory: string, path: string[], inherited: IgnoreRule[]) => {
    if (path.length > LIMITS.depth) {
      result.truncated = true;
      return;
    }
    let list;
    try {
      list = readdirSync(directory, { withFileTypes: true }).sort((a, b) => compare(a.name, b.name));
    } catch {
      result.skipped.unreadable++;
      return;
    }
    let rules = inherited;
    if (list.some((entry) => entry.name === ".gitignore" && entry.isFile())) {
      const text = read(join(directory, ".gitignore"));
      if (text !== null && text !== "large") rules = [...inherited, ...parseIgnore(text, path)];
    }
    for (const entry of list) {
      if (++entries > LIMITS.entries) {
        result.truncated = true;
        return;
      }
      const { name } = entry;
      const inner = [...path, name];
      const isDirectory = entry.isDirectory();
      if (isDirectory ? name.startsWith(".") || SKIPPED_DIRECTORIES.has(name) : !entry.isFile() || !isScanned(name)) continue;
      if (isIgnored(rules, inner, isDirectory)) continue;
      if (isDirectory) walk(join(directory, name), inner, rules);
      else add(join(directory, name), inner.join("/"));
    }
  };

  if (lstatSync(start).isDirectory()) walk(start, [], []);
  else if (isScanned(basename(start))) add(join(dirname(start), basename(start)), basename(start));
  // Directories sort by name alone above, and the report sorts by whole path.
  result.files.sort((a, b) => compare(a.path, b.path));
  return result;
}

const isScanned = (name: string) => MANIFEST.test(name) || (SOURCE.test(name) && !NOT_SOURCE.test(name));
