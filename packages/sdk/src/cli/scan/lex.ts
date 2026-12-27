/**
 * A small tokenizer for TypeScript, JavaScript and Rust. The rules read tokens, so text in a comment
 * or a string never looks like code. It isn't a parser: on code it misreads, a rule misses or
 * misplaces a finding, and never throws.
 */
export interface Token {
  kind: "id" | "num" | "str" | "op";
  /** A string's text is what is between its quotes, with escapes left as they are. */
  text: string;
  line: number;
}

export interface Comment {
  text: string;
  /** The line the comment ends on. */
  line: number;
  /** Nothing but the comment is on that line. */
  alone: boolean;
}

export interface Lexed {
  tokens: Token[];
  comments: Comment[];
}

const OPERATORS = ["===", "!==", "...", "==", "!=", "<=", ">=", "=>", "->", "::", "&&", "||", "?.", "<<", ">>"];
const ID_START = /[\p{ID_Start}$_]/u;
const ID = /[\p{ID_Continue}$]+/uy;
const NUMBER = /0[xX][\da-fA-F_]+\w*|0[bBoO][\d_]+\w*|\d[\d_]*(?:\.\d[\d_]*)?\w*/y;
const RUST_RAW = /(?:b|c)?r(#*)"/y;
const RUST_CHAR = /b?'(?:\\(?:u\{[^}\n]*\}|x..|.)|[^\\'\n])'/uy;
/** After one of these words, a slash starts a regular expression. */
const BEFORE_REGEX = new Set(["return", "typeof", "case", "in", "of", "do", "else", "void", "delete", "throw", "await", "yield"]);

export function lex(source: string, language: "js" | "rs"): Lexed {
  const tokens: Token[] = [];
  const comments: Comment[] = [];
  /** For each open `${`, how many braces are open inside it. */
  const templates: number[] = [];
  let line = 1;
  let i = 0;

  const match = (pattern: RegExp): string | null => {
    pattern.lastIndex = i;
    return pattern.exec(source)?.[0] ?? null;
  };
  const newlines = (from: number, to: number) => {
    for (let at = source.indexOf("\n", from); at !== -1 && at < to; at = source.indexOf("\n", at + 1)) line++;
  };
  /** Characters read in search of quotes that never closed. Bounded, so that a hostile file can't make this slow. */
  let wasted = 0;
  const push = (kind: Token["kind"], text: string, end: number) => {
    tokens.push({ kind, text, line });
    newlines(i, end);
    i = end;
  };
  const comment = (end: number) => {
    const before = source.slice(source.lastIndexOf("\n", i - 1) + 1, i);
    const text = source.slice(i, end);
    newlines(i, end);
    comments.push({ text, line, alone: !before.trim() });
    i = end;
  };
  /** Finds the quote that closes a string, or -1. */
  const closing = (from: number, quote: string, multiline: boolean) => {
    for (let at = from; at < source.length; at++) {
      const char = source[at];
      if (char === "\\") at++;
      else if (char === quote) return at;
      else if (char === "\n" && !multiline) {
        wasted += at - from;
        return -1;
      }
    }
    wasted += source.length - from;
    return -1;
  };
  /** Reads template text from `from` to the closing backtick or the next `${`. */
  const template = (from: number) => {
    for (let at = from; at < source.length; at++) {
      if (source[at] === "\\") at++;
      else if (source[at] === "`") return push("str", source.slice(from, at), at + 1);
      else if (source[at] === "$" && source[at + 1] === "{") {
        templates.push(0);
        return push("str", source.slice(from, at), at + 2);
      }
    }
    push("str", source.slice(from), source.length);
  };

  while (i < source.length) {
    const char = source[i]!;
    const next = source[i + 1];
    if (char === "\n") {
      line++;
      i++;
    } else if (/\s/.test(char)) {
      i++;
    } else if (char === "/" && next === "/") {
      const end = source.indexOf("\n", i);
      comment(end === -1 ? source.length : end);
    } else if (char === "/" && next === "*") {
      let end = i + 2;
      for (let depth = 1; depth && end < source.length; ) {
        const closes = source.startsWith("*/", end);
        // Rust's block comments nest. JavaScript's don't.
        const opens = !closes && language === "rs" && source.startsWith("/*", end);
        if (closes) depth--;
        if (opens) depth++;
        end += closes || opens ? 2 : 1;
      }
      comment(end);
    } else if (/\d/.test(char)) {
      const text = match(NUMBER)!;
      push("num", text, i + text.length);
    } else if (language === "rs" && /[brc']/.test(char) && (match(RUST_RAW) ?? match(RUST_CHAR))) {
      const raw = match(RUST_RAW);
      if (raw) {
        const from = i + raw.length;
        const close = source.indexOf(`"${"#".repeat(raw.length - raw.indexOf("r") - 2)}`, from);
        const to = close === -1 ? source.length : close;
        push("str", source.slice(from, to), Math.min(source.length, to + raw.length - raw.indexOf("r") - 1));
      } else {
        const text = match(RUST_CHAR)!;
        push("str", text, i + text.length);
      }
    } else if (ID_START.test(String.fromCodePoint(source.codePointAt(i)!))) {
      const text = match(ID) ?? char;
      // The `b` or `c` of a Rust b"..." string is dropped.
      if (language === "rs" && /^[bc]$/.test(text) && next === '"') i++;
      else push("id", text, i + text.length);
    } else if (char === '"' || (char === "'" && language === "js")) {
      const end = wasted > 1_000_000 ? -1 : closing(i + 1, char, language === "rs");
      // An apostrophe in JSX text isn't a string.
      if (end === -1) push("op", char, i + 1);
      else push("str", source.slice(i + 1, end), end + 1);
    } else if (char === "`" && language === "js") {
      template(i + 1);
    } else if (char === "}" && templates.at(-1) === 0) {
      templates.pop();
      template(i + 1);
    } else {
      const regex = char === "/" && language === "js" ? regexEnd(source, i, tokens.at(-1)) : 0;
      if (regex) {
        push("str", "", regex);
        continue;
      }
      if (templates.length && (char === "{" || char === "}")) templates[templates.length - 1]! += char === "{" ? 1 : -1;
      const text = OPERATORS.find((operator) => source.startsWith(operator, i)) ?? char;
      push("op", text, i + text.length);
    }
  }
  return { tokens, comments };
}

/** Where a regular expression that starts at `start` ends, or 0 if the slash there is something else. */
function regexEnd(source: string, start: number, previous: Token | undefined): number {
  if (previous && (previous.kind === "num" || previous.kind === "str")) return 0;
  if (previous?.kind === "id" && !BEFORE_REGEX.has(previous.text)) return 0;
  // `</p>` and `{x} />` are JSX.
  if (previous?.kind === "op" && [")", "]", "}", "<"].includes(previous.text)) return 0;
  let inClass = false;
  const limit = Math.min(source.length, start + 1_000);
  for (let at = start + 1; at < limit && source[at] !== "\n"; at++) {
    const char = source[at];
    if (char === "\\") at++;
    else if (char === "[") inClass = true;
    else if (char === "]") inClass = false;
    else if (char === "/" && !inClass) return at + 1;
  }
  return 0;
}

/** The value of a number token, or NaN. Understands `1_232`, `0x81`, `1232n` and `1232usize`. */
export function numberValue(text: string): number {
  const digits = text.replace(/_/g, "");
  const body = /^0[xX]/.test(digits)
    ? /^0[xX][\da-fA-F]+?(?=(?:n|[iu](?:8|16|32|64|128|size))?$)/.exec(digits)?.[0]
    : digits.replace(/(?:n|[iuf](?:8|16|32|64|128|size))$/, "");
  return body === undefined ? NaN : Number(body);
}
