// Made by scripts/build-scan-action.mjs from packages/sdk/src/cli/scan. Don't edit it here.

// src/cli/scan/action.ts
import { appendFileSync, realpathSync as realpathSync2, writeFileSync } from "node:fs";
import { isAbsolute, join as join2, relative, resolve } from "node:path";

// src/cli/text.ts
function clean(text) {
  return text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "?");
}
function jsonText(value) {
  return JSON.stringify(value, null, 2).replace(
    /[\u007f-\u009f\p{Cf}\p{Zl}\p{Zp}]/gu,
    (match) => match.replace(/[^]/g, (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`)
  );
}

// src/cli/scan/lex.ts
var OPERATORS = ["===", "!==", "...", "==", "!=", "<=", ">=", "=>", "->", "::", "&&", "||", "?.", "<<", ">>"];
var ID_START = /[\p{ID_Start}$_]/u;
var ID = /[\p{ID_Continue}$]+/uy;
var NUMBER = /0[xX][\da-fA-F_]+\w*|0[bBoO][\d_]+\w*|\d[\d_]*(?:\.\d[\d_]*)?\w*/y;
var RUST_RAW = /(?:b|c)?r(#*)"/y;
var RUST_CHAR = /b?'(?:\\(?:u\{[^}\n]*\}|x..|.)|[^\\'\n])'/uy;
var BEFORE_REGEX = /* @__PURE__ */ new Set(["return", "typeof", "case", "in", "of", "do", "else", "void", "delete", "throw", "await", "yield"]);
function lex(source, language) {
  const tokens = [];
  const comments = [];
  const templates = [];
  let line = 1;
  let i = 0;
  const match = (pattern) => {
    pattern.lastIndex = i;
    return pattern.exec(source)?.[0] ?? null;
  };
  const newlines = (from, to) => {
    for (let at = source.indexOf("\n", from); at !== -1 && at < to; at = source.indexOf("\n", at + 1)) line++;
  };
  let wasted = 0;
  const push = (kind, text, end) => {
    tokens.push({ kind, text, line });
    newlines(i, end);
    i = end;
  };
  const comment = (end) => {
    const before = source.slice(source.lastIndexOf("\n", i - 1) + 1, i);
    const text = source.slice(i, end);
    newlines(i, end);
    comments.push({ text, line, alone: !before.trim() });
    i = end;
  };
  const closing = (from, quote, multiline) => {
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
  const template = (from) => {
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
    const char = source[i];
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
        const opens = !closes && language === "rs" && source.startsWith("/*", end);
        if (closes) depth--;
        if (opens) depth++;
        end += closes || opens ? 2 : 1;
      }
      comment(end);
    } else if (/\d/.test(char)) {
      const text = match(NUMBER);
      push("num", text, i + text.length);
    } else if (language === "rs" && /[brc']/.test(char) && (match(RUST_RAW) ?? match(RUST_CHAR))) {
      const raw = match(RUST_RAW);
      if (raw) {
        const from = i + raw.length;
        const close = source.indexOf(`"${"#".repeat(raw.length - raw.indexOf("r") - 2)}`, from);
        const to = close === -1 ? source.length : close;
        push("str", source.slice(from, to), Math.min(source.length, to + raw.length - raw.indexOf("r") - 1));
      } else {
        const text = match(RUST_CHAR);
        push("str", text, i + text.length);
      }
    } else if (ID_START.test(String.fromCodePoint(source.codePointAt(i)))) {
      const text = match(ID) ?? char;
      if (language === "rs" && /^[bc]$/.test(text) && next === '"') i++;
      else push("id", text, i + text.length);
    } else if (char === '"' || char === "'" && language === "js") {
      const end = wasted > 1e6 ? -1 : closing(i + 1, char, language === "rs");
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
      if (templates.length && (char === "{" || char === "}")) templates[templates.length - 1] += char === "{" ? 1 : -1;
      const text = OPERATORS.find((operator) => source.startsWith(operator, i)) ?? char;
      push("op", text, i + text.length);
    }
  }
  return { tokens, comments };
}
function regexEnd(source, start, previous) {
  if (previous && (previous.kind === "num" || previous.kind === "str")) return 0;
  if (previous?.kind === "id" && !BEFORE_REGEX.has(previous.text)) return 0;
  if (previous?.kind === "op" && [")", "]", "}", "<"].includes(previous.text)) return 0;
  let inClass = false;
  const limit = Math.min(source.length, start + 1e3);
  for (let at = start + 1; at < limit && source[at] !== "\n"; at++) {
    const char = source[at];
    if (char === "\\") at++;
    else if (char === "[") inClass = true;
    else if (char === "]") inClass = false;
    else if (char === "/" && !inClass) return at + 1;
  }
  return 0;
}
function numberValue(text) {
  const digits = text.replace(/_/g, "");
  const body = /^0[xX]/.test(digits) ? /^0[xX][\da-fA-F]+?(?=(?:n|[iu](?:8|16|32|64|128|size))?$)/.exec(digits)?.[0] : digits.replace(/(?:n|[iuf](?:8|16|32|64|128|size))$/, "");
  return body === void 0 ? NaN : Number(body);
}

// src/cli/scan/rules.ts
var SIMDS = "https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/";
var V1 = `${SIMDS}0385-transaction-v1.md`;
var V2 = `${SIMDS}0759-typed-transaction-signers.md`;
var SIZE = `${SIMDS}0742-increase-txv1-size-limit.md`;
var RPC = "https://solana.com/docs/rpc/http";
var RULES = {
  "rpc-block-version-0": {
    title: "Block reads stop at transaction version 0",
    severity: "high",
    when: "now",
    why: "Version 1 transactions are live on Mainnet. For a block that holds one, the RPC answers with error -32015 instead of the block.",
    fix: "Handle version 1 and set maxSupportedTransactionVersion to 1. Plan for 2: version 2 blocks will need it.",
    link: `${RPC}/getblock`
  },
  "rpc-version-0": {
    title: "Transaction reads stop at version 0",
    severity: "medium",
    when: "now",
    why: "Version 1 transactions are live on Mainnet. Reading one with this setting gives error -32015. Reading your own version 0 transactions still works.",
    fix: "If the transaction may come from someone else, handle version 1 and set maxSupportedTransactionVersion to 1. Plan for 2.",
    link: `${RPC}/gettransaction`
  },
  "rpc-version-1": {
    title: "Reads stop at transaction version 1",
    severity: "medium",
    when: "activation",
    why: "Reading a version 2 transaction, or a block that holds one, with this setting gives error -32015. Edgenet, where version 2 is active, answers this way today.",
    fix: "Once your library can read version 2, set maxSupportedTransactionVersion to 2. Until then, handle the error, so that one transaction can't stop an indexer.",
    link: `${RPC}/getblock`
  },
  "legacy-size-limit": {
    title: "Transaction size capped at 1,232 bytes",
    severity: "medium",
    when: "now",
    why: "1,232 bytes is the limit of legacy and version 0 transactions only. Version 1 allows 4,096 on Mainnet today. One ML-DSA-44 signature with its key takes 3,734 bytes, so no transaction that has one fits. Legacy and version 0 transactions keep working.",
    fix: "Choose the limit by version: 1,232 for legacy and version 0, 4,096 for versions 1 and 2, and make that second number easy to change, because SIMD-0742, a draft, would raise it to 8,192. Versions 1 and 2 have no address lookup tables, and ignore compute budget instructions.",
    link: V1
  },
  "v1-size-limit": {
    title: "Transaction size capped at 4,096 bytes",
    severity: "low",
    when: "activation",
    why: "SIMD-0742, a draft, would raise the limit from 4,096 to 8,192 bytes, and SIMD-0759 gives version 2 the same limit as version 1. Two ML-DSA-44 signatures take 7,468 bytes.",
    fix: "Keep 4,096 for Mainnet today, but read the limit from one setting for each cluster, and size buffers for 8,192.",
    link: SIZE
  },
  "version-byte": {
    title: "Parser compares with version byte 0x81 only",
    severity: "medium",
    when: "activation",
    why: "Version 2 starts with 0x82. Its message is laid out like version 1, but its signatures are typed: a scheme byte, then for ML-DSA-44 a bump, a 1,312-byte key and a 2,420-byte signature.",
    fix: "Add a branch for 0x82 that reads typed signatures, and refuse unknown versions by name instead of parsing them as another one.",
    link: V2
  },
  "signature-length": {
    title: "Signature assumed to be 64 bytes",
    severity: "medium",
    when: "activation",
    why: "In version 2 only an Ed25519 signature is 64 bytes. An ML-DSA-44 signature is 2,420, and follows its scheme, bump and public key.",
    fix: "Take the length from the scheme: 64 for 0x00, 2,420 for 0x01. Check storage columns, buffers and base58 length checks too.",
    link: V2
  },
  "first-signature-id": {
    title: "First signature used as the transaction ID",
    severity: "medium",
    when: "activation",
    why: "SIMD-0759 says that code should no longer assume the first signature is a 64-byte Ed25519 signature, or that it identifies the transaction.",
    fix: "Put the lookup behind one function, and use the ID that the RPC or your library returns. The new ID is still being discussed in SIMD discussion 763.",
    link: V2
  },
  "curve-check": {
    title: "On-curve check may decide who can sign",
    severity: "medium",
    when: "activation",
    why: "The address of an ML-DSA-44 wallet is off the Ed25519 curve by rule, like a program-derived address, and yet it can sign and pay fees in version 2.",
    fix: "Don't refuse an address, or call it a program's, because it is off the curve. Look at the account's owner and at who signed.",
    link: V2
  },
  "ata-owner-curve": {
    title: "Token account lookup refuses off-curve owners",
    severity: "medium",
    when: "activation",
    why: "Without allowOwnerOffCurve, @solana/spl-token throws TokenOwnerOffCurveError for an owner that is off the curve. Every ML-DSA-44 wallet address is.",
    fix: "Pass true for allowOwnerOffCurve where the owner may be an ML-DSA-44 wallet, and check the owner another way, so that tokens don't go to an address nobody controls.",
    link: V2
  },
  "ed25519-verify": {
    title: "Signature checked with Ed25519 only",
    severity: "medium",
    when: "activation",
    why: "An ML-DSA-44 wallet can't make an Ed25519 signature, and its address is a hash of its key, not the key. This check turns such a wallet away.",
    fix: "Choose the check by scheme. For ML-DSA-44, take the public key with the signature, derive the address from it, compare, and then verify.",
    link: V2
  },
  "ed25519-program": {
    title: "Relies on the Ed25519 signature program",
    severity: "medium",
    when: "activation",
    why: "Solana's Ed25519 program checks Ed25519 signatures only, and SIMD-0759 adds no program like it for ML-DSA-44. An ML-DSA-44 key can't meet this check.",
    fix: "Where a wallet must approve something, let it sign the transaction itself: a program sees an ML-DSA-44 signer as an ordinary signer.",
    link: V2
  },
  "wallet-versions": {
    title: "Wallet doesn't list transaction version 2",
    severity: "low",
    when: "activation",
    why: "Apps read supportedTransactionVersions to choose what to send. Without 2, they won't offer a version 2 transaction, the only kind an ML-DSA-44 wallet can sign.",
    fix: "Add 2 once the wallet can really show and sign version 2. Don't add it before.",
    link: V2
  },
  "x402-svm": {
    title: "@x402/svm has no version 2 or ML-DSA-44",
    severity: "medium",
    when: "activation",
    why: "Read in the source of @x402/svm 2.35.0: it builds and accepts versions 0 and 1 only, and has no ML-DSA code. An ML-DSA-44 wallet can't pay, or be charged, through it.",
    fix: "Keep it for Ed25519 wallets. Check its release notes for version 2, and keep payment building behind an interface so that you can add another scheme.",
    link: "https://www.npmjs.com/package/@x402/svm"
  },
  "ed25519-signing": {
    title: "Makes or loads Ed25519 keys",
    severity: "info",
    when: "activation",
    why: "Nothing breaks: Ed25519 signers stay valid in every version. But these keys aren't post-quantum, and Solana doesn't move an existing account to a new key.",
    fix: "List what these keys own: funds, fee payers, and mint, freeze and upgrade authorities. Plan to move each one to an ML-DSA-44 address after activation.",
    link: V2
  }
};
var isRuleId = (id) => Object.hasOwn(RULES, id);
var words = (name) => name.replace(/([a-z\d])([A-Z])/g, "$1_$2").replace(/([A-Z])([A-Z][a-z])/g, "$1_$2").toLowerCase().split(/[_$]+/).filter(Boolean);
var MAX_TOKENS = 500;
var COMPARE = /* @__PURE__ */ new Set(["===", "!==", "==", "!=", "<", ">", "<=", ">="]);
var SIZE_WORDS = ["size", "limit", "max", "maximum", "bytes", "byte", "length", "len", "packet", "mtu", "capacity", "chunk", "budget"];
var TX_WORDS = ["tx", "txn", "txs", "transaction", "transactions", "packet", "wire", "v1", "txv1"];
var OTHER_LIMIT_WORDS = ["legacy", "offchain", "hardware", "ledger", "signable"];
var NOT_TX_WORDS = ["account", "heap", "stack", "page", "log", "logs", "cache", "file", "tokens"];
var BLOCK_CALLS = /* @__PURE__ */ new Set(["getBlock", "getBlocks", "getParsedBlock", "blockSubscribe", "blockNotifications", "get_block_with_config", "block_subscribe"]);
var READ_CALLS = /* @__PURE__ */ new Set([
  "getTransaction",
  "getTransactions",
  "getParsedTransaction",
  "getParsedTransactions",
  "get_transaction_with_config",
  "RpcTransactionConfig"
]);
var RPC_OPTIONS = /* @__PURE__ */ new Set(["commitment", "encoding", "transactionDetails", "transaction_details", "rewards"]);
var CURVE_CHECKS = /* @__PURE__ */ new Set(["isOnCurve", "is_on_curve", "isOffCurveAddress", "assertIsOffCurveAddress"]);
var KEYPAIR_CALLS = /* @__PURE__ */ new Map([
  ["Keypair", ["generate", "fromSecretKey", "fromSeed", "new", "from_bytes", "try_from", "from_base58_string", "new_from_array"]],
  ["SigningKey", ["generate", "from_bytes", "from_keypair_bytes"]]
]);
var KEYPAIR_FUNCTIONS = /* @__PURE__ */ new Set([
  "read_keypair_file",
  "generateKeyPairSigner",
  "createKeyPairSignerFromBytes",
  "createKeyPairSignerFromPrivateKeyBytes"
]);
var SOLANA_MODULE = /^(?:@solana\/|@solana-program\/|@coral-xyz\/anchor|@project-serum\/anchor|@anchor-lang\/|@metaplex-foundation\/|@x402\/svm)/;
var SOLANA_CRATE = /^(?:solana_|spl_|anchor_(?:lang|spl|client)$|pinocchio)/;
var OTHER_CURVE = /secp256|ecdsa|^p256$|^k256$|webauthn|passkey|^viem$|^ethers$/i;
function importsSolana(tokens, imported) {
  return tokens.some(({ kind, text }, i) => kind === "str" ? imported[i] && SOLANA_MODULE.test(text) : kind === "id" && SOLANA_CRATE.test(text));
}
function namesSolana(manifest) {
  return /solana|@coral-xyz\/anchor|@project-serum\/anchor|\banchor-(?:lang|spl|client)\b|\bspl-token|pinocchio|@x402\/svm/i.test(manifest);
}
function readImports(tokens, language) {
  const marks = tokens.map(() => false);
  const names = /* @__PURE__ */ new Map();
  const text = (i) => tokens[i]?.text;
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].kind !== "id") continue;
    const word = text(i);
    if (language === "rs") {
      if (word !== "use" || !(i === 0 || [";", "}", "{", "]", ")", "pub"].includes(text(i - 1)))) continue;
      while (i < tokens.length && text(i) !== ";") marks[i++] = true;
      continue;
    }
    let from;
    let to;
    if ((word === "import" || word === "export") && text(i - 1) !== ".") {
      let end = i + 1;
      while (end < tokens.length && end - i < MAX_TOKENS && tokens[end].kind !== "str" && /^(?:[{},*]|[\w$]+)$/u.test(text(end))) end++;
      if (tokens[end]?.kind !== "str" || text(end - 1) !== "from" && end !== i + 1) continue;
      [from, to] = [i, end];
    } else if (word === "require" && text(i + 1) === "(" && tokens[i + 2]?.kind === "str" && text(i - 1) === "=") {
      let start = i - 1;
      while (start > 0 && !["const", "let", "var"].includes(text(start)) && i - start < 200) start--;
      [from, to] = [start, i + 2];
    } else continue;
    const module = text(to);
    for (let at = from; at <= to; at++) marks[at] = true;
    let inBraces = false;
    for (let at = from + 1; at < to; at++) {
      const token = tokens[at];
      if (token.text === "{") inBraces = true;
      if (token.kind !== "id" || ["type", "from", "as", "require"].includes(token.text)) continue;
      const renamed = text(at + 1) === "as" || inBraces && text(at + 1) === ":";
      const local = renamed ? text(at + 2) : token.text;
      names.set(local, { module, name: inBraces ? token.text : "*" });
      if (renamed) at += 2;
    }
    i = to;
  }
  return { marks, names };
}
function readRustTests(tokens) {
  const marks = tokens.map(() => false);
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].text !== "#" || tokens[i + 1]?.text !== "[") continue;
    const attribute = tokens.slice(i + 2, i + 7).map(({ text }) => text).join("");
    if (!/^(?:test\]|tokio::test|cfg\(test\)|cfg\(all\(test)/.test(attribute)) continue;
    let end = i;
    while (end < tokens.length && tokens[end].text !== "{" && tokens[end].text !== ";") end++;
    if (tokens[end]?.text === "{") {
      let depth = 0;
      for (; end < tokens.length; end++) {
        if (tokens[end].kind !== "op") continue;
        if (tokens[end].text === "{") depth++;
        if (tokens[end].text === "}" && --depth === 0) break;
      }
    }
    for (let at = i; at <= end && at < tokens.length; at++) marks[at] = true;
    i = end;
  }
  return marks;
}
function checkSource(source, language, options) {
  const { tokens, comments } = lex(source, language);
  const { marks: imported, names } = readImports(tokens, language);
  const result = { hits: [], suppressed: 0, unknownRules: 0, solana: options.solana || importsSolana(tokens, imported) };
  if (!result.solana) return result;
  const tested = language === "rs" ? readRustTests(tokens) : [];
  const at = (i) => tokens[i]?.text;
  const isId = (i) => tokens[i]?.kind === "id";
  const isNumber = (i, ...values) => tokens[i]?.kind === "num" && values.includes(numberValue(tokens[i].text));
  const follows = (i, ...texts) => texts.every((text, n) => at(i + n) === text);
  const near = (i) => {
    const found = /* @__PURE__ */ new Set();
    for (const step of [-1, 1]) {
      for (let k = i + step; Math.abs(k - i) <= 24 && tokens[k]; k += step) {
        const token = tokens[k];
        if (token.kind === "op" && [";", "{", "}"].includes(token.text)) break;
        if (Math.abs(token.line - tokens[i].line) > 2) break;
        if (token.kind === "id") for (const word of words(token.text)) found.add(word);
      }
    }
    return found;
  };
  const has = (set, list) => list.some((word) => set.has(word));
  const isCompared = (i) => [at(i - 1), at(i + 1)].some((text) => COMPARE.has(text));
  const opening = (i, bracket) => {
    let depth = 0;
    for (let k = i - 1; k >= 0 && i - k < 400; k--) {
      if (tokens[k].kind !== "op") continue;
      if ([")", "}", "]"].includes(at(k))) depth++;
      else if (["(", "{", "["].includes(at(k)) && depth-- === 0) {
        if (at(k) === bracket) return k;
        depth = 0;
      }
    }
    return -1;
  };
  const args = (open) => {
    const list = [];
    let from = open + 1;
    let depth = 0;
    for (let k = open + 1; tokens[k] && k - open < MAX_TOKENS; k++) {
      const text = tokens[k].kind === "op" ? at(k) : "";
      if (["(", "{", "["].includes(text)) depth++;
      else if ([")", "}", "]"].includes(text) && depth-- === 0) {
        if (k > from) list.push([from, k]);
        break;
      } else if (text === "," && depth === 0) {
        list.push([from, k]);
        from = k + 1;
      }
    }
    return list;
  };
  const firstArgumentHas = (open, list) => {
    const [first] = args(open);
    return first !== void 0 && tokens.slice(...first).some((token) => token.kind === "id" && has(new Set(words(token.text)), list));
  };
  const isCalled = (i) => {
    if (at(i + 1) !== "(" || ["function", "fn", "async", "static", "public", "private", "protected"].includes(at(i - 1))) return false;
    const list = args(i + 1);
    const end = (list.at(-1)?.[1] ?? i + 2) + (at(list.at(-1)?.[1] ?? -1) === "," ? 1 : 0);
    return at(end) !== ")" || at(end + 1) !== "{" && !(at(end + 1) === ":" && list[0] !== void 0 && at(list[0][0] + 1) === ":");
  };
  const isPrinted = (i) => tokens[i - 1]?.kind === "str" && tokens[i + 1]?.kind === "str";
  const idTexts = new Set(tokens.filter(({ kind }) => kind === "id").map(({ text }) => text));
  const someId = (pattern) => [...idTexts].some((text) => pattern.test(text));
  const isTxSize = (i) => {
    const context = near(i);
    return has(context, TX_WORDS) && has(context, SIZE_WORDS) && !has(context, NOT_TX_WORDS);
  };
  const knowsMlDsa = someId(/ml_?dsa/i);
  const knows8192 = tokens.some((_, i) => isNumber(i, 8192) && isTxSize(i));
  const knowsV1Size = knows8192 || idTexts.has("V1_TRANSACTION_SIZE_LIMIT") || someId(/^getTransaction(?:Message)?SizeLimit$|(?:^|_)V1_(?:[A-Z]+_)*SIZE|^MAX_TRANSACTION_SIZE$/) || tokens.some((_, i) => isNumber(i, 4096) && isTxSize(i));
  const knowsV2Byte = someId(/^(?:TX_)?(?:VERSION_)?V2(?:_[A-Z_]+)?$/) || tokens.some((_, i) => isNumber(i, 130) && has(near(i), ["version", "prefix"]));
  const otherCurve = tokens.some(({ kind, text }, i) => (kind === "id" || imported[i]) && OTHER_CURVE.test(text));
  const usesEd25519Program = someId(/^(?:Ed25519Program|ed25519_program|Ed25519SignatureOffsets)$/);
  const usesPackets = someId(/^(?:Crds|Shred|Repair|Gossip|UdpSocket)|_shreds?_|^gossip$/);
  const usesDalek = idTexts.has("ed25519_dalek");
  const seen = /* @__PURE__ */ new Set();
  const add = (rule, i, found, once) => {
    const { line } = tokens[i];
    const key = `${rule}:${once ?? line}`;
    if (!seen.has(key)) {
      seen.add(key);
      result.hits.push({ rule, line, found, inTest: options.test || Boolean(tested[i]) });
    }
  };
  for (let i = 0; i < tokens.length; i++) {
    const { kind, text } = tokens[i];
    if (imported[i] || kind === "op") continue;
    if (kind === "str") {
      if (text === "Ed25519SigVerify111111111111111111111111111" && ![",", "["].includes(at(i - 1))) add("ed25519-program", i, "the Ed25519 program's address", "program");
      continue;
    }
    if (kind === "num") {
      if (isNumber(i, 1232) && !knowsV1Size) {
        const inList = [",", "["].includes(at(i - 1)) && [",", "]"].includes(at(i + 1));
        const context = near(i);
        if (!inList && !has(context, OTHER_LIMIT_WORDS) && (has(context, SIZE_WORDS) || has(context, TX_WORDS))) add("legacy-size-limit", i, "1232");
      }
      if (isNumber(i, 1644) && !knowsV1Size) {
        const context = near(i);
        if (!has(context, OTHER_LIMIT_WORDS) && has(context, SIZE_WORDS) && has(context, [...TX_WORDS, "base64", "encoded"])) add("legacy-size-limit", i, "1644, the base64 length of 1232 bytes");
      }
      if (isNumber(i, 1280) && !knowsV1Size && at(i + 1) === "-" && (isNumber(i + 2, 48) || isNumber(i + 2, 40) && at(i + 3) === "-" && isNumber(i + 4, 8))) {
        add("legacy-size-limit", i, "1280 - 48");
      }
      if (isNumber(i, 4096) && !knows8192 && ![at(i - 1), at(i + 1)].includes("*") && isTxSize(i)) add("v1-size-limit", i, "4096");
      if (isNumber(i, 129) && !knowsV2Byte && (isCompared(i) || language === "rs" && at(i + 1) === "=>")) {
        const arms = isCompared(i) ? i : opening(i, "{");
        if (arms !== -1 && has(near(arms), ["version", "prefix", "discriminator", "discriminant", "first", "message", "tx", "transaction", "wire"])) add("version-byte", i, "0x81");
      }
      if (isNumber(i, 64) && !otherCurve && !knowsMlDsa && !usesEd25519Program && (at(i - 1) === "*" || at(i + 1) === "*") && has(near(i), ["signature", "signatures", "sigs"])) {
        add("signature-length", i, "64 bytes for each signature");
      }
      continue;
    }
    const before = at(i - 1);
    const isMember = before === "." || before === "?.";
    const isCall = at(i + 1) === "(" && isCalled(i);
    const source2 = names.get(text);
    const isBuffer = before === "(" && at(i + 1) === ")" && ["alloc", "with_capacity"].includes(at(i - 2));
    if (text === "PACKET_DATA_SIZE" && !knowsV1Size && !usesPackets && !isPrinted(i) && !isBuffer) add("legacy-size-limit", i, text);
    if (text === "V1_TRANSACTION_SIZE_LIMIT" && !knows8192 && !isPrinted(i)) add("v1-size-limit", i, text);
    if (text === "MAX_TRANSACTION_SIZE" && follows(i - 2, "v1", "::")) add("v1-size-limit", i, "v1::MAX_TRANSACTION_SIZE");
    if ((text === "V1_PREFIX" || text === "V1_MESSAGE_PREFIX") && !knowsV2Byte && (isCompared(i) || at(i + 1) === "=>")) add("version-byte", i, text);
    if (!otherCurve && !knowsMlDsa && !usesEd25519Program) {
      const isSignature = ["signature", "sig"].includes(words(text).at(-1) ?? "");
      if (/^SIGNATURE_(?:LENGTH(?:_IN_BYTES)?|BYTES|SIZE|LEN)$/.test(text)) {
        add("signature-length", i, text, "constant");
      } else if (isSignature && [".", "?."].includes(at(i + 1)) && ["length", "byteLength", "len"].includes(at(i + 2))) {
        const end = follows(i + 3, "(", ")") ? i + 5 : i + 3;
        const [right, left] = [COMPARE.has(at(end)) && isNumber(end + 1, 64, 86, 87, 88), COMPARE.has(at(i - 1)) && isNumber(i - 2, 64, 86, 87, 88)];
        if (right || left) add("signature-length", i, "a comparison with the length of an Ed25519 signature");
      }
    }
    if (text === "signatures" && isMember) {
      let first = follows(i + 1, "[") && isNumber(i + 2, 0) && at(i + 3) === "]" && i + 4 || follows(i + 1, ".") && ["at", "get"].includes(at(i + 2)) && at(i + 3) === "(" && isNumber(i + 4, 0) && at(i + 5) === ")" && i + 6 || follows(i + 1, ".", "first", "(", ")") && i + 5 || 0;
      let owner = i - 2;
      if (at(owner) === "!" || at(owner) === "?") owner--;
      const isTransaction = isId(owner) && has(new Set(words(at(owner))), ["tx", "txn", "transaction", "signed", "versioned"]);
      if (first && at(first) === "!") first++;
      const isOther = at(first) === "=" || [".", "?."].includes(at(first)) && ["publicKey", "pubkey"].includes(at(first + 1));
      if (first && isTransaction && !isOther) add("first-signature-id", i, "signatures[0] of a transaction");
    }
    if (CURVE_CHECKS.has(text) && isCall) {
      const derives = tokens.slice(Math.max(0, i - 150), i).some((token) => token.kind === "str" ? token.text === "ProgramDerivedAddress" : /^(?:create_?program_?address(?:_?sync)?|(?:program_derived|pda)_\w+|derive\w*)$/i.test(token.text));
      if (!derives) add("curve-check", i, `${text}()`);
    }
    if (isCall && source2 && /spl-token$/.test(source2.module)) {
      const position = (/* @__PURE__ */ new Map([["getAssociatedTokenAddress", 2], ["getAssociatedTokenAddressSync", 2], ["getOrCreateAssociatedTokenAccount", 4]])).get(source2.name);
      const list = position === void 0 ? [] : args(i + 1);
      if (position !== void 0 && list.length >= position && !list.some(([from]) => at(from) === "...")) {
        const flag = list[position];
        const isFalse = flag && flag[1] - flag[0] === 1 && ["false", "undefined"].includes(at(flag[0]));
        if (!flag || isFalse) add("ata-owner-curve", i, `${source2.name}() without allowOwnerOffCurve`);
      }
    }
    if (isCall && !knowsMlDsa) {
      const owner = isMember ? names.get(at(i - 2) ?? "") : void 0;
      const isNoble = /^(?:@noble\/(?:ed25519|curves\/ed25519)(?:\.js)?)$/;
      const verifies = text === "verify" || text === "verifyAsync";
      if (verifies && follows(i - 4, "sign", ".", "detached", ".") || text === "open" && follows(i - 2, "sign", ".") && (names.get(at(i - 4) ?? "")?.module ?? "").startsWith("tweetnacl") || verifies && isMember && owner && isNoble.test(owner.module) || source2 && ["verify", "verifyAsync"].includes(source2.name) && isNoble.test(source2.module) || verifies && follows(i - 2, "subtle", ".") && tokens.slice(i + 2, i + 6).some((token) => token.kind === "str" && token.text === "Ed25519") || source2?.name === "verifySignature" && /^@solana\/(?:kit|keys)$/.test(source2.module) || ["verifySignIn", "verifyMessageSignature"].includes(source2?.name ?? "") && source2?.module === "@solana/wallet-standard-util" || language === "rs" && usesDalek && !otherCurve && isMember && ["verify", "verify_strict"].includes(text) || language === "rs" && !usesDalek && !otherCurve && isMember && text === "verify" && isId(i - 2) && ["signature", "sig"].includes(words(at(i - 2)).at(-1)) && firstArgumentHas(i + 1, ["pubkey", "key", "address"])) {
        add("ed25519-verify", i, `${source2?.name ?? text}()`);
      }
    }
    if (["Ed25519Program", "ed25519_program"].includes(text) || language === "rs" && text === "Ed25519SignatureOffsets" || isCall && /^new_ed25519_instruction/.test(text)) {
      if (!follows(i - 2, "equals", "(")) add("ed25519-program", i, text, "program");
    }
    if (text === "maxSupportedTransactionVersion" || text === "max_supported_transaction_version") {
      const value = at(i + 1) !== ":" ? -1 : follows(i + 2, "Some", "(") ? i + 4 : i + 2;
      if (value !== -1 && isNumber(value, 0, 1)) {
        const object = opening(i, "{");
        const call = object > 0 && at(object - 1) !== "(" && isId(object - 1) ? object : opening(object === -1 ? i : object, "(");
        let callee = at(call - 1) ?? "";
        if (callee === ">") callee = "";
        if (callee === "RpcBlockConfig" || callee === "RpcBlockSubscribeConfig") callee = "getBlock";
        let siblings = false;
        for (let k = object + 1, depth = 0; object !== -1 && tokens[k] && depth >= 0 && k - object < 200; k++) {
          if (["(", "{", "["].includes(at(k))) depth++;
          else if ([")", "}", "]"].includes(at(k))) depth--;
          else if (depth === 0 && isId(k) && RPC_OPTIONS.has(at(k)) && [":", ","].includes(at(k + 1))) siblings = true;
          else if (depth === 0 && (at(k) === "transactionDetails" || at(k) === "rewards")) siblings = true;
        }
        const isBlock = BLOCK_CALLS.has(callee);
        if (isBlock || READ_CALLS.has(callee) || siblings) {
          if (isNumber(value, 1)) add("rpc-version-1", i, `${text}: 1`);
          else add(isBlock ? "rpc-block-version-0" : "rpc-version-0", i, `${text}: 0`);
        }
      }
    }
    if (text === "supportedTransactionVersions") {
      const open = Array.from({ length: 12 }, (_, n) => i + 2 + n).find((k) => follows(k, "Set", "(", "["));
      if (open !== void 0 && at(open - 1) === "new") {
        let two = false;
        for (let k = open + 3; tokens[k] && at(k) !== "]" && k - open < 100; k++) two ||= isNumber(k, 2);
        if (!two) add("wallet-versions", i, "a list without version 2");
      }
    }
    const maker = KEYPAIR_CALLS.get(text);
    if (maker && [".", "::"].includes(at(i + 1)) && maker.includes(at(i + 2)) && at(i + 3) === "(" || isCall && KEYPAIR_FUNCTIONS.has(source2?.name ?? text) || text === "sign" && isMember && (names.get(at(i - 2) ?? "")?.module ?? "").startsWith("tweetnacl") && (follows(i + 1, ".", "detached", "(") || follows(i + 1, ".", "keyPair"))) {
      add("ed25519-signing", i, "a local Ed25519 key");
    }
    if (source2?.module.startsWith("@x402/svm")) add("x402-svm", i, "used from @x402/svm");
  }
  applyIgnores(result, comments);
  return result;
}
function applyIgnores(result, comments) {
  const ignored = /* @__PURE__ */ new Set();
  for (const { text, line, alone } of comments) {
    const [, whole, list] = /pq402-scan-ignore(-file)?[ \t]+([\w-]+(?:[ \t]*,[ \t]*[\w-]+)*)/.exec(text) ?? [];
    for (const id of list?.split(/[ \t]*,[ \t]*/) ?? []) {
      if (!isRuleId(id)) result.unknownRules++;
      else if (whole) ignored.add(id);
      else for (const covered of alone ? [line, line + 1] : [line]) ignored.add(`${id}:${covered}`);
    }
  }
  const kept = result.hits.filter(({ rule, line }) => !ignored.has(rule) && !ignored.has(`${rule}:${line}`));
  result.suppressed = result.hits.length - kept.length;
  result.hits = kept;
}
function checkPackageJson(text, test) {
  let manifest;
  try {
    manifest = JSON.parse(text);
  } catch {
    return [];
  }
  const sections = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];
  const listed = sections.some((name) => {
    const section = manifest?.[name];
    return typeof section === "object" && section !== null && Object.hasOwn(section, "@x402/svm");
  });
  if (!listed) return [];
  const line = text.split("\n").findIndex((content) => /^[^:]*"@x402\/svm"\s*:/.test(content)) + 1;
  return [{ rule: "x402-svm", line: Math.max(line, 1), found: "a dependency on @x402/svm", inTest: test }];
}

// src/cli/scan/files.ts
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
var LIMITS = { fileBytes: 5e6, files: 2e4, entries: 2e5, depth: 64, lineLength: 2e4 };
var SKIPPED_DIRECTORIES = /* @__PURE__ */ new Set(["node_modules", "target", "dist", "build", "out", "coverage", "vendor"]);
var SOURCE = /\.(?:[cm]?[jt]s|[jt]sx|rs)$/;
var NOT_SOURCE = /\.d\.[cm]?ts$|\.min\.[cm]?js$/;
var MANIFEST = /^(?:package\.json|Cargo\.toml)$/;
var compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
function parseIgnore(text, base) {
  return text.split(/\r?\n/).flatMap((raw) => {
    let line = raw.trimEnd();
    if (line.endsWith("\\")) line = raw.slice(0, line.length + 1);
    if (!line || line.startsWith("#") || line.includes("[") || line.length > 1e3) return [];
    const negated = line.startsWith("!");
    if (negated) line = line.slice(1);
    const directoryOnly = line.endsWith("/");
    if (directoryOnly) line = line.slice(0, -1);
    const anywhere = !line.includes("/");
    const segments = line.replace(/^\//, "").split("/");
    return segments.every(Boolean) ? [{ segments, base, anywhere, directoryOnly, negated }] : [];
  });
}
function wild(pattern, value, isWild, same) {
  let p = 0;
  let v = 0;
  let star = -1;
  let from = 0;
  while (v < value.length) {
    if (p < pattern.length && isWild(pattern[p])) {
      star = p++;
      from = v;
    } else if (p < pattern.length && same(pattern[p], value[v])) {
      p++;
      v++;
    } else if (star !== -1) {
      p = star + 1;
      v = ++from;
    } else return false;
  }
  while (p < pattern.length && isWild(pattern[p])) p++;
  return p === pattern.length;
}
function sameSegment(pattern, name) {
  const units = pattern.match(/\\?[^]/gu) ?? [];
  return wild(units, [...name], (unit) => unit === "*", (unit, char) => unit === "?" || unit.replace(/^\\(?=.)/su, "") === char);
}
function isIgnored(rules, path, directory) {
  let ignored = false;
  for (const rule of rules) {
    if (rule.directoryOnly && !directory) continue;
    const inside = path.slice(rule.base.length);
    const { segments } = rule;
    const matches = rule.anywhere ? sameSegment(segments[0], inside.at(-1)) : segments.at(-1) === "**" ? (
      // `a/**` is everything inside `a`, and not `a` itself.
      inside.length > 1 && wild(segments, inside.slice(0, -1).concat("x"), (item) => item === "**", sameSegment) && inside.length >= segments.length
    ) : wild(segments, inside, (item) => item === "**", sameSegment);
    if (matches) ignored = !rule.negated;
  }
  return ignored;
}
function read(path) {
  let file;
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
    if (file !== void 0) closeSync(file);
  }
}
var isBundled = (text) => text.split("\n").some((line) => line.length > LIMITS.lineLength);
function readFiles(root) {
  const start = realpathSync(root);
  const one = !lstatSync(start).isDirectory();
  const base = one ? dirname(start) : start;
  return collect({
    list(path) {
      if (one) return [{ name: basename(start), kind: "file" }];
      try {
        return readdirSync(join(base, ...path), { withFileTypes: true }).map((entry) => ({ name: entry.name, kind: entry.isDirectory() ? "directory" : entry.isFile() ? "file" : "other" }));
      } catch {
        return null;
      }
    },
    read: (path) => read(join(base, ...path))
  });
}
function collect(source) {
  const result = { files: [], skipped: { large: 0, bundled: 0, unreadable: 0 }, truncated: false };
  let entries = 0;
  const add = (path) => {
    if (result.files.length >= LIMITS.files) {
      result.truncated = true;
      return;
    }
    const text = source.read(path);
    if (text === null) result.skipped.unreadable++;
    else if (text === "large") result.skipped.large++;
    else if (isBundled(text)) result.skipped.bundled++;
    else result.files.push({ path: path.join("/"), text });
  };
  const walk = (path, inherited) => {
    if (path.length > LIMITS.depth) {
      result.truncated = true;
      return;
    }
    const list = source.list(path)?.sort((a, b) => compare(a.name, b.name));
    if (!list) {
      result.skipped.unreadable++;
      return;
    }
    let rules = inherited;
    if (list.some((entry) => entry.name === ".gitignore" && entry.kind === "file")) {
      const text = source.read([...path, ".gitignore"]);
      if (text !== null && text !== "large") rules = [...inherited, ...parseIgnore(text, path)];
    }
    for (const entry of list) {
      if (++entries > LIMITS.entries) {
        result.truncated = true;
        return;
      }
      const { name, kind } = entry;
      const inner = [...path, name];
      const isDirectory = kind === "directory";
      if (isDirectory ? isSkipped(name) : kind !== "file" || !isScanned(name)) continue;
      if (isIgnored(rules, inner, isDirectory)) continue;
      if (isDirectory) walk(inner, rules);
      else add(inner);
    }
  };
  walk([], []);
  result.files.sort((a, b) => compare(a.path, b.path));
  return result;
}
var isSkipped = (directory) => directory.startsWith(".") || SKIPPED_DIRECTORIES.has(directory);
var isScanned = (name) => MANIFEST.test(name) || SOURCE.test(name) && !NOT_SOURCE.test(name);

// src/cli/scan/scan.ts
var TEST_DIRECTORY = /^(?:tests?|specs?|e2e|fixtures|mocks|bench(?:es|marks)?|__\w+__)$/;
var TEST_FILE = /^tests?\.[cm]?[jt]sx?$|[.-](?:test|spec|e2e|bench|stories|typetest)\.[cm]?[jt]sx?$|(?:^|_)tests?\.rs$|^test_.*\.rs$/;
function isTestPath(path) {
  const parts = path.split("/");
  const name = parts.pop();
  return TEST_FILE.test(name) || parts.some((part) => TEST_DIRECTORY.test(part));
}
var PENALTY = {
  high: [20, 5, 40],
  medium: [10, 2, 20],
  low: [4, 1, 8],
  info: [0, 0, 0]
};
function scoreOf(findings) {
  const files = /* @__PURE__ */ new Map();
  for (const { rule, file, inTest } of findings) {
    if (!inTest) files.set(rule, (files.get(rule) ?? /* @__PURE__ */ new Set()).add(file));
  }
  let score = 100;
  for (const [rule, { size }] of files) {
    const [first, more, most] = PENALTY[RULES[rule].severity];
    score -= Math.min(most, first + more * (size - 1));
  }
  return Math.max(0, score);
}
var RULE_ORDER = Object.keys(RULES);
var scan = (root) => check(readFiles(root));
function check({ files, skipped, truncated }) {
  const directoryOf = (path) => path.slice(0, path.lastIndexOf("/") + 1);
  const isManifest = (path) => /(?:^|\/)(?:package\.json|Cargo\.toml)$/.test(path);
  const solanaDirectories = files.filter(({ path, text }) => isManifest(path) && namesSolana(text)).map(({ path }) => directoryOf(path));
  const findings = [];
  let suppressed = 0;
  let unknownRules = 0;
  let solana = solanaDirectories.length > 0;
  for (const { path, text } of files) {
    const test = isTestPath(path);
    const result = isManifest(path) ? { hits: path.endsWith("package.json") ? checkPackageJson(text, test) : [], suppressed: 0, unknownRules: 0, solana: false } : checkSource(text, path.endsWith(".rs") ? "rs" : "js", { solana: solanaDirectories.some((directory) => path.startsWith(directory)), test });
    solana ||= result.solana;
    suppressed += result.suppressed;
    unknownRules += result.unknownRules;
    const seen = /* @__PURE__ */ new Set();
    for (const hit of result.hits) {
      const { severity, when: when2 } = RULES[hit.rule];
      const key = `${hit.rule}:${hit.inTest}`;
      if (severity === "info" && seen.has(key)) continue;
      seen.add(key);
      findings.push({ rule: hit.rule, severity, when: when2, file: path, line: hit.line, found: hit.found, inTest: hit.inTest });
    }
  }
  const declared = findings.filter(({ rule, file }) => rule === "x402-svm" && isManifest(file)).map(({ file }) => directoryOf(file));
  const kept = findings.filter(({ rule, file }) => rule !== "x402-svm" || isManifest(file) || !declared.some((directory) => file.startsWith(directory)));
  kept.sort((a, b) => RULE_ORDER.indexOf(a.rule) - RULE_ORDER.indexOf(b.rule) || compare(a.file, b.file) || a.line - b.line);
  const counts = { high: 0, medium: 0, low: 0, info: 0 };
  const when = { now: 0, activation: 0 };
  const counted = kept.filter(({ inTest }) => !inTest);
  for (const finding of counted) {
    counts[finding.severity]++;
    if (finding.severity !== "info") when[finding.when]++;
  }
  return {
    score: solana ? scoreOf(kept) : null,
    complete: !truncated && !skipped.large && !skipped.unreadable,
    scanned: files.length,
    skipped,
    counts,
    when,
    inTests: kept.length - counted.length,
    suppressed,
    unknownRules,
    findings: kept
  };
}

// src/cli/scan/report.ts
var FORMATS = ["text", "markdown", "json"];
var NOTICE = "The score only measures findings by these rules. It isn't an audit, and 100 doesn't prove that a project is ready. Solana Mainnet doesn't run TransactionV2 yet, and its rules can still change.";
var MAINNET_NOTICE = "Rules checked against their sources on 26 December 2026.";
var WHEN = { now: "Matters now", activation: "After activation" };
var plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
function groups(findings) {
  const map = /* @__PURE__ */ new Map();
  for (const finding of findings) {
    const group = map.get(finding.rule);
    if (group) group.push(finding);
    else map.set(finding.rule, [finding]);
  }
  return [...map];
}
var scoreText = ({ score }) => score === null ? "No Solana code found, so there is no score" : `${score} of 100`;
function facts(result) {
  const { counts, when, skipped } = result;
  const lines = [
    `${plural(result.scanned, "file")} scanned. Findings: ${counts.high} high, ${counts.medium} medium, ${counts.low} low, ${counts.info} for information.`,
    `${when.now} matter on Mainnet now, and ${when.activation} once Mainnet activates larger transactions or TransactionV2.`
  ];
  if (result.inTests) lines.push(`${plural(result.inTests, "more finding")} in tests, not counted. The JSON report lists them.`);
  if (result.suppressed) lines.push(`${plural(result.suppressed, "finding")} hidden by pq402-scan-ignore comments.`);
  if (result.unknownRules) lines.push(`${plural(result.unknownRules, "ignore comment")} with a rule that doesn't exist.`);
  if (skipped.bundled) lines.push(`${plural(skipped.bundled, "bundled file")} skipped.`);
  if (!result.complete) {
    lines.push(`Incomplete: ${skipped.large} over the size limit, ${skipped.unreadable} unreadable, or too many files. Findings may be missing.`);
  }
  return lines;
}
function textReport(result) {
  const lines = [`Solana 3.0 readiness: ${scoreText(result)}`, ...facts(result)];
  for (const [id, findings] of groups(result.findings.filter(({ inTest }) => !inTest))) {
    const rule = RULES[id];
    lines.push("", `${rule.severity.toUpperCase()}  ${rule.title}  [${id}]  ${WHEN[rule.when]}`, `  Why: ${rule.why}`, `  Do:  ${rule.fix}`, `  See: ${rule.link}`);
    const shown = findings.slice(0, 20);
    for (const { file, line, found } of shown) lines.push(`    ${file}:${line}  ${found}`);
    if (findings.length > shown.length) lines.push(`    and ${findings.length - shown.length} more. The JSON report lists all.`);
  }
  lines.push("", NOTICE, MAINNET_NOTICE);
  return `${lines.map(clean).join("\n")}
`;
}
function codeSpan(text) {
  const content = clean(text);
  const fence = "`".repeat(Math.max(0, ...(content.match(/`+/g) ?? []).map((run) => run.length)) + 1);
  const space = /^[` ]|[` ]$/.test(content) ? " " : "";
  return `${fence}${space}${content}${space}${fence}`;
}
var MARKDOWN_BYTES = 6e5;
function markdownReport(result) {
  const lines = ["## Solana 3.0 readiness", "", `**${scoreText(result)}**`, "", ...facts(result).map((line) => `- ${line}`)];
  let left = MARKDOWN_BYTES;
  for (const [id, findings] of groups(result.findings.filter(({ inTest }) => !inTest))) {
    const rule = RULES[id];
    lines.push("", `### ${rule.title}`, "", `\`${id}\` · ${rule.severity} · ${WHEN[rule.when].toLowerCase()} · [source](${rule.link})`, "", rule.why, "", `**What to do:** ${rule.fix}`, "");
    let shown = 0;
    for (const { file, line, found } of findings) {
      const item = `- ${codeSpan(`${file}:${line}`)}: ${found}`;
      left -= Buffer.byteLength(item) + 1;
      if (shown === 50 || left < 0) break;
      lines.push(item);
      shown++;
    }
    if (findings.length > shown) lines.push(`- and ${findings.length - shown} more. The JSON report lists all.`);
  }
  lines.push("", `${NOTICE} ${MAINNET_NOTICE}`);
  return `${lines.join("\n")}
`;
}
function jsonReport(result) {
  const used = groups(result.findings).map(([id]) => [id, RULES[id]]);
  return `${jsonText({ format: 1, notice: `${NOTICE} ${MAINNET_NOTICE}`, ...result, rules: Object.fromEntries(used) })}
`;
}
function report(result, format) {
  if (format === "json") return jsonReport(result);
  return format === "markdown" ? markdownReport(result) : textReport(result);
}
function failure(result, limit) {
  if (result.score === null) return "No Solana code was found, so nothing was checked";
  if (!result.complete) return "The scan is incomplete, so it can't pass a limit";
  return result.score < limit ? `The score is ${result.score}, under the limit of ${limit}` : null;
}
var parseLimit = (text) => /^(?:\d{1,2}|100)$/.test(text) ? Number(text) : null;
var isFormat = (text) => FORMATS.includes(text);

// src/cli/scan/action.ts
function main(env) {
  const workspace = realpathSync2(env.GITHUB_WORKSPACE || ".");
  let root;
  try {
    root = realpathSync2(resolve(workspace, env.SCAN_PATH || "."));
  } catch {
    return "The path doesn't exist";
  }
  const inside = relative(workspace, root);
  if (inside === ".." || /^\.\.[\\/]/.test(inside) || isAbsolute(inside)) return "The path is outside the workspace";
  const format = env.SCAN_FORMAT || "markdown";
  if (!isFormat(format)) return "format must be text, markdown or json";
  const limit = env.SCAN_FAIL_UNDER ? parseLimit(env.SCAN_FAIL_UNDER) : void 0;
  if (limit === null) return "fail-under must be a whole number from 0 to 100";
  const result = scan(root);
  if (!result.scanned) return "There are no files to scan at that path";
  const findings = result.counts.high + result.counts.medium + result.counts.low;
  const file = join2(env.RUNNER_TEMP || workspace, "solana3-scan-report");
  writeFileSync(file, report(result, format));
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, report(result, "markdown"));
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `score=${result.score ?? ""}
findings=${findings}
report=${file}
`);
  console.log(`Solana 3.0 readiness: ${scoreText(result)}. ${findings} findings. See the job summary.`);
  return limit === void 0 ? null : failure(result, limit);
}
var problem;
try {
  problem = main(process.env);
} catch {
  problem = "The scan couldn't finish";
}
if (problem) {
  console.log(`::error title=Solana 3.0 readiness::${problem}`);
  process.exitCode = 1;
}
