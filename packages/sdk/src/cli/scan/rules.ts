// pq402-scan-ignore-file legacy-size-limit, ed25519-program -- this file names what it looks for
import { lex, numberValue, type Token } from "./lex.js";

export type Severity = "high" | "medium" | "low" | "info";
/** "now": Mainnet already behaves this way. "activation": it matters once Mainnet runs TransactionV2, or larger transactions. */
export type When = "now" | "activation";

export interface Rule {
  title: string;
  severity: Severity;
  when: When;
  why: string;
  fix: string;
  link: string;
}

const SIMDS = "https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/";
const V1 = `${SIMDS}0385-transaction-v1.md`;
const V2 = `${SIMDS}0759-typed-transaction-signers.md`;
const SIZE = `${SIMDS}0742-increase-txv1-size-limit.md`;
const RPC = "https://solana.com/docs/rpc/http";

/** IDs are stable: people write them in ignore comments. The facts were read in the linked sources on 26 December 2026. */
export const RULES = {
  "rpc-block-version-0": {
    title: "Block reads stop at transaction version 0",
    severity: "high",
    when: "now",
    why: "Version 1 transactions are live on Mainnet. For a block that holds one, the RPC answers with error -32015 instead of the block.",
    fix: "Handle version 1 and set maxSupportedTransactionVersion to 1. Plan for 2: version 2 blocks will need it.",
    link: `${RPC}/getblock`,
  },
  "rpc-version-0": {
    title: "Transaction reads stop at version 0",
    severity: "medium",
    when: "now",
    why: "Version 1 transactions are live on Mainnet. Reading one with this setting gives error -32015. Reading your own version 0 transactions still works.",
    fix: "If the transaction may come from someone else, handle version 1 and set maxSupportedTransactionVersion to 1. Plan for 2.",
    link: `${RPC}/gettransaction`,
  },
  "rpc-version-1": {
    title: "Reads stop at transaction version 1",
    severity: "medium",
    when: "activation",
    why: "Reading a version 2 transaction, or a block that holds one, with this setting gives error -32015. Edgenet, where version 2 is active, answers this way today.",
    fix: "Once your library can read version 2, set maxSupportedTransactionVersion to 2. Until then, handle the error, so that one transaction can't stop an indexer.",
    link: `${RPC}/getblock`,
  },
  "legacy-size-limit": {
    title: "Transaction size capped at 1,232 bytes",
    severity: "medium",
    when: "now",
    why: "1,232 bytes is the limit of legacy and version 0 transactions only. Version 1 allows 4,096 on Mainnet today. One ML-DSA-44 signature with its key takes 3,734 bytes, so no transaction that has one fits. Legacy and version 0 transactions keep working.",
    fix: "Choose the limit by version: 1,232 for legacy and version 0, 4,096 for versions 1 and 2, and make that second number easy to change, because SIMD-0742, a draft, would raise it to 8,192. Versions 1 and 2 have no address lookup tables, and ignore compute budget instructions.",
    link: V1,
  },
  "v1-size-limit": {
    title: "Transaction size capped at 4,096 bytes",
    severity: "low",
    when: "activation",
    why: "SIMD-0742, a draft, would raise the limit from 4,096 to 8,192 bytes, and SIMD-0759 gives version 2 the same limit as version 1. Two ML-DSA-44 signatures take 7,468 bytes.",
    fix: "Keep 4,096 for Mainnet today, but read the limit from one setting for each cluster, and size buffers for 8,192.",
    link: SIZE,
  },
  "version-byte": {
    title: "Parser compares with version byte 0x81 only",
    severity: "medium",
    when: "activation",
    why: "Version 2 starts with 0x82. Its message is laid out like version 1, but its signatures are typed: a scheme byte, then for ML-DSA-44 a bump, a 1,312-byte key and a 2,420-byte signature.",
    fix: "Add a branch for 0x82 that reads typed signatures, and refuse unknown versions by name instead of parsing them as another one.",
    link: V2,
  },
  "signature-length": {
    title: "Signature assumed to be 64 bytes",
    severity: "medium",
    when: "activation",
    why: "In version 2 only an Ed25519 signature is 64 bytes. An ML-DSA-44 signature is 2,420, and follows its scheme, bump and public key.",
    fix: "Take the length from the scheme: 64 for 0x00, 2,420 for 0x01. Check storage columns, buffers and base58 length checks too.",
    link: V2,
  },
  "first-signature-id": {
    title: "First signature used as the transaction ID",
    severity: "medium",
    when: "activation",
    why: "SIMD-0759 says that code should no longer assume the first signature is a 64-byte Ed25519 signature, or that it identifies the transaction.",
    fix: "Put the lookup behind one function, and use the ID that the RPC or your library returns. The new ID is still being discussed in SIMD discussion 763.",
    link: V2,
  },
  "curve-check": {
    title: "On-curve check may decide who can sign",
    severity: "medium",
    when: "activation",
    why: "The address of an ML-DSA-44 wallet is off the Ed25519 curve by rule, like a program-derived address, and yet it can sign and pay fees in version 2.",
    fix: "Don't refuse an address, or call it a program's, because it is off the curve. Look at the account's owner and at who signed.",
    link: V2,
  },
  "ata-owner-curve": {
    title: "Token account lookup refuses off-curve owners",
    severity: "medium",
    when: "activation",
    why: "Without allowOwnerOffCurve, @solana/spl-token throws TokenOwnerOffCurveError for an owner that is off the curve. Every ML-DSA-44 wallet address is.",
    fix: "Pass true for allowOwnerOffCurve where the owner may be an ML-DSA-44 wallet, and check the owner another way, so that tokens don't go to an address nobody controls.",
    link: V2,
  },
  "ed25519-verify": {
    title: "Signature checked with Ed25519 only",
    severity: "medium",
    when: "activation",
    why: "An ML-DSA-44 wallet can't make an Ed25519 signature, and its address is a hash of its key, not the key. This check turns such a wallet away.",
    fix: "Choose the check by scheme. For ML-DSA-44, take the public key with the signature, derive the address from it, compare, and then verify.",
    link: V2,
  },
  "ed25519-program": {
    title: "Relies on the Ed25519 signature program",
    severity: "medium",
    when: "activation",
    why: "Solana's Ed25519 program checks Ed25519 signatures only, and SIMD-0759 adds no program like it for ML-DSA-44. An ML-DSA-44 key can't meet this check.",
    fix: "Where a wallet must approve something, let it sign the transaction itself: a program sees an ML-DSA-44 signer as an ordinary signer.",
    link: V2,
  },
  "wallet-versions": {
    title: "Wallet doesn't list transaction version 2",
    severity: "low",
    when: "activation",
    why: "Apps read supportedTransactionVersions to choose what to send. Without 2, they won't offer a version 2 transaction, the only kind an ML-DSA-44 wallet can sign.",
    fix: "Add 2 once the wallet can really show and sign version 2. Don't add it before.",
    link: V2,
  },
  "x402-svm": {
    title: "@x402/svm has no version 2 or ML-DSA-44",
    severity: "medium",
    when: "activation",
    why: "Read in the source of @x402/svm 2.35.0: it builds and accepts versions 0 and 1 only, and has no ML-DSA code. An ML-DSA-44 wallet can't pay, or be charged, through it.",
    fix: "Keep it for Ed25519 wallets. Check its release notes for version 2, and keep payment building behind an interface so that you can add another scheme.",
    link: "https://www.npmjs.com/package/@x402/svm",
  },
  "ed25519-signing": {
    title: "Makes or loads Ed25519 keys",
    severity: "info",
    when: "activation",
    why: "Nothing breaks: Ed25519 signers stay valid in every version. But these keys aren't post-quantum, and Solana doesn't move an existing account to a new key.",
    fix: "List what these keys own: funds, fee payers, and mint, freeze and upgrade authorities. Plan to move each one to an ML-DSA-44 address after activation.",
    link: V2,
  },
} as const satisfies Record<string, Rule>;

export type RuleId = keyof typeof RULES;
export const isRuleId = (id: string): id is RuleId => Object.hasOwn(RULES, id);

export interface Hit {
  rule: RuleId;
  line: number;
  /** What was matched, in the words of the rule. Never text from the file, which may hold a secret key. */
  found: string;
  inTest: boolean;
}

export interface FileResult {
  hits: Hit[];
  suppressed: number;
  /** Rule names in ignore comments that don't exist. */
  unknownRules: number;
  /** Whether this is Solana code. Other code isn't checked. */
  solana: boolean;
}

const words = (name: string): string[] =>
  name.replace(/([a-z\d])([A-Z])/g, "$1_$2").replace(/([A-Z])([A-Z][a-z])/g, "$1_$2").toLowerCase().split(/[_$]+/).filter(Boolean);

/** How far an import or a call may reach. Without a bound, a hostile file could make the scan very slow. */
const MAX_TOKENS = 500;
const COMPARE = new Set(["===", "!==", "==", "!=", "<", ">", "<=", ">="]);
const SIZE_WORDS = ["size", "limit", "max", "maximum", "bytes", "byte", "length", "len", "packet", "mtu", "capacity", "chunk", "budget"];
const TX_WORDS = ["tx", "txn", "txs", "transaction", "transactions", "packet", "wire", "v1", "txv1"];
/** A limit that says it is for legacy transactions is right. Hardware wallets also sign up to 1,232 bytes of an off-chain message. */
const OTHER_LIMIT_WORDS = ["legacy", "offchain", "hardware", "ledger", "signable"];
const NOT_TX_WORDS = ["account", "heap", "stack", "page", "log", "logs", "cache", "file", "tokens"];
const BLOCK_CALLS = new Set(["getBlock", "getBlocks", "getParsedBlock", "blockSubscribe", "blockNotifications", "get_block_with_config", "block_subscribe"]);
const READ_CALLS = new Set([
  "getTransaction", "getTransactions", "getParsedTransaction", "getParsedTransactions", "get_transaction_with_config",
  "RpcTransactionConfig",
]);
/** Neighbors in the same object that show it is a request to the RPC, and not a library's own option. */
const RPC_OPTIONS = new Set(["commitment", "encoding", "transactionDetails", "transaction_details", "rewards"]);
const CURVE_CHECKS = new Set(["isOnCurve", "is_on_curve", "isOffCurveAddress", "assertIsOffCurveAddress"]);
const KEYPAIR_CALLS = new Map([
  ["Keypair", ["generate", "fromSecretKey", "fromSeed", "new", "from_bytes", "try_from", "from_base58_string", "new_from_array"]],
  ["SigningKey", ["generate", "from_bytes", "from_keypair_bytes"]],
]);
const KEYPAIR_FUNCTIONS = new Set([
  "read_keypair_file", "generateKeyPairSigner", "createKeyPairSignerFromBytes", "createKeyPairSignerFromPrivateKeyBytes",
]);

const SOLANA_MODULE = /^(?:@solana\/|@solana-program\/|@coral-xyz\/anchor|@project-serum\/anchor|@anchor-lang\/|@metaplex-foundation\/|@x402\/svm)/;
const SOLANA_CRATE = /^(?:solana_|spl_|anchor_(?:lang|spl|client)$|pinocchio)/;
/** Curves other than Ed25519, whose signatures may also have 64 bytes. */
const OTHER_CURVE = /secp256|ecdsa|^p256$|^k256$|webauthn|passkey|^viem$|^ethers$/i;

function importsSolana(tokens: Token[], imported: boolean[]): boolean {
  return tokens.some(({ kind, text }, i) => (kind === "str" ? imported[i]! && SOLANA_MODULE.test(text) : kind === "id" && SOLANA_CRATE.test(text)));
}

/** Whether a manifest mentions Solana: in its name, description, keywords or dependencies. */
export function namesSolana(manifest: string): boolean {
  return /solana|@coral-xyz\/anchor|@project-serum\/anchor|\banchor-(?:lang|spl|client)\b|\bspl-token|pinocchio|@x402\/svm/i.test(manifest);
}

interface Imports {
  /** For each token, whether it is part of an import. */
  marks: boolean[];
  /** The module and the original name behind each imported name. "*" is a whole module. */
  names: Map<string, { module: string; name: string }>;
}

function readImports(tokens: Token[], language: "js" | "rs"): Imports {
  const marks = tokens.map(() => false);
  const names: Imports["names"] = new Map();
  const text = (i: number) => tokens[i]?.text;
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i]!.kind !== "id") continue;
    const word = text(i);
    if (language === "rs") {
      if (word !== "use" || !(i === 0 || [";", "}", "{", "]", ")", "pub"].includes(text(i - 1)!))) continue;
      while (i < tokens.length && text(i) !== ";") marks[i++] = true;
      continue;
    }
    let from: number;
    let to: number;
    if ((word === "import" || word === "export") && text(i - 1) !== ".") {
      // An import ends at its module's name. Give up at anything that can't be in one.
      let end = i + 1;
      while (end < tokens.length && end - i < MAX_TOKENS && tokens[end]!.kind !== "str" && /^(?:[{},*]|[\w$]+)$/u.test(text(end)!)) end++;
      if (tokens[end]?.kind !== "str" || (text(end - 1) !== "from" && end !== i + 1)) continue;
      [from, to] = [i, end];
    } else if (word === "require" && text(i + 1) === "(" && tokens[i + 2]?.kind === "str" && text(i - 1) === "=") {
      let start = i - 1;
      while (start > 0 && !["const", "let", "var"].includes(text(start)!) && i - start < 200) start--;
      [from, to] = [start, i + 2];
    } else continue;
    const module = text(to)!;
    for (let at = from; at <= to; at++) marks[at] = true;
    let inBraces = false;
    for (let at = from + 1; at < to; at++) {
      const token = tokens[at]!;
      if (token.text === "{") inBraces = true;
      if (token.kind !== "id" || ["type", "from", "as", "require"].includes(token.text)) continue;
      const renamed = text(at + 1) === "as" || (inBraces && text(at + 1) === ":");
      const local = renamed ? text(at + 2)! : token.text;
      names.set(local, { module, name: inBraces ? token.text : "*" });
      if (renamed) at += 2;
    }
    i = to;
  }
  return { marks, names };
}

/** Marks what is inside `#[cfg(test)]` and `#[test]` items. */
function readRustTests(tokens: Token[]): boolean[] {
  const marks = tokens.map(() => false);
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i]!.text !== "#" || tokens[i + 1]?.text !== "[") continue;
    const attribute = tokens.slice(i + 2, i + 7).map(({ text }) => text).join("");
    if (!/^(?:test\]|tokio::test|cfg\(test\)|cfg\(all\(test)/.test(attribute)) continue;
    let end = i;
    while (end < tokens.length && tokens[end]!.text !== "{" && tokens[end]!.text !== ";") end++;
    if (tokens[end]?.text === "{") {
      let depth = 0;
      for (; end < tokens.length; end++) {
        if (tokens[end]!.kind !== "op") continue;
        if (tokens[end]!.text === "{") depth++;
        if (tokens[end]!.text === "}" && --depth === 0) break;
      }
    }
    for (let at = i; at <= end && at < tokens.length; at++) marks[at] = true;
    i = end;
  }
  return marks;
}

/** Looks for every rule in one source file. */
export function checkSource(source: string, language: "js" | "rs", options: { solana: boolean; test: boolean }): FileResult {
  const { tokens, comments } = lex(source, language);
  const { marks: imported, names } = readImports(tokens, language);
  const result: FileResult = { hits: [], suppressed: 0, unknownRules: 0, solana: options.solana || importsSolana(tokens, imported) };
  if (!result.solana) return result;
  const tested = language === "rs" ? readRustTests(tokens) : [];

  const at = (i: number) => tokens[i]?.text;
  const isId = (i: number) => tokens[i]?.kind === "id";
  const isNumber = (i: number, ...values: number[]) => tokens[i]?.kind === "num" && values.includes(numberValue(tokens[i]!.text));
  /** Whether the tokens from `i` have these texts. */
  const follows = (i: number, ...texts: string[]) => texts.every((text, n) => at(i + n) === text);
  /** The words of the names near `i`, in the same statement. */
  const near = (i: number): Set<string> => {
    const found = new Set<string>();
    for (const step of [-1, 1]) {
      for (let k = i + step; Math.abs(k - i) <= 24 && tokens[k]; k += step) {
        const token = tokens[k]!;
        if (token.kind === "op" && [";", "{", "}"].includes(token.text)) break;
        if (Math.abs(token.line - tokens[i]!.line) > 2) break;
        if (token.kind === "id") for (const word of words(token.text)) found.add(word);
      }
    }
    return found;
  };
  const has = (set: Set<string>, list: string[]) => list.some((word) => set.has(word));
  const isCompared = (i: number) => [at(i - 1), at(i + 1)].some((text) => COMPARE.has(text!));
  /** The bracket that encloses `i`, or -1. */
  const opening = (i: number, bracket: string): number => {
    let depth = 0;
    for (let k = i - 1; k >= 0 && i - k < 400; k--) {
      if (tokens[k]!.kind !== "op") continue;
      if ([")", "}", "]"].includes(at(k)!)) depth++;
      else if (["(", "{", "["].includes(at(k)!) && depth-- === 0) {
        if (at(k) === bracket) return k;
        depth = 0;
      }
    }
    return -1;
  };
  /** The arguments of the call whose bracket is at `open`: the tokens each one starts and ends at. */
  const args = (open: number): Array<[from: number, to: number]> => {
    const list: Array<[number, number]> = [];
    let from = open + 1;
    let depth = 0;
    for (let k = open + 1; tokens[k] && k - open < MAX_TOKENS; k++) {
      const text = tokens[k]!.kind === "op" ? at(k)! : "";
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

  const firstArgumentHas = (open: number, list: string[]) => {
    const [first] = args(open);
    return first !== undefined && tokens.slice(...first).some((token) => token.kind === "id" && has(new Set(words(token.text)), list));
  };

  /** Whether the name at `i` is called, and not declared as a function or method. */
  const isCalled = (i: number): boolean => {
    if (at(i + 1) !== "(" || ["function", "fn", "async", "static", "public", "private", "protected"].includes(at(i - 1)!)) return false;
    const list = args(i + 1);
    const end = (list.at(-1)?.[1] ?? i + 2) + (at(list.at(-1)?.[1] ?? -1) === "," ? 1 : 0);
    // `name(value: Type) {` is a method.
    return at(end) !== ")" || (at(end + 1) !== "{" && !(at(end + 1) === ":" && list[0] !== undefined && at(list[0][0] + 1) === ":"));
  };
  /** Whether the value at `i` is only printed: it stands alone in a template string. */
  const isPrinted = (i: number) => tokens[i - 1]?.kind === "str" && tokens[i + 1]?.kind === "str";

  const idTexts = new Set(tokens.filter(({ kind }) => kind === "id").map(({ text }) => text));
  const someId = (pattern: RegExp) => [...idTexts].some((text) => pattern.test(text));
  const isTxSize = (i: number) => {
    const context = near(i);
    return has(context, TX_WORDS) && has(context, SIZE_WORDS) && !has(context, NOT_TX_WORDS);
  };
  const knowsMlDsa = someId(/ml_?dsa/i);
  const knows8192 = tokens.some((_, i) => isNumber(i, 8192) && isTxSize(i));
  const knowsV1Size =
    knows8192 ||
    idTexts.has("V1_TRANSACTION_SIZE_LIMIT") ||
    someId(/^getTransaction(?:Message)?SizeLimit$|(?:^|_)V1_(?:[A-Z]+_)*SIZE|^MAX_TRANSACTION_SIZE$/) ||
    tokens.some((_, i) => isNumber(i, 4096) && isTxSize(i));
  const knowsV2Byte = someId(/^(?:TX_)?(?:VERSION_)?V2(?:_[A-Z_]+)?$/) || tokens.some((_, i) => isNumber(i, 130) && has(near(i), ["version", "prefix"]));
  const otherCurve = tokens.some(({ kind, text }, i) => (kind === "id" || imported[i]) && OTHER_CURVE.test(text));
  const usesEd25519Program = someId(/^(?:Ed25519Program|ed25519_program|Ed25519SignatureOffsets)$/);
  /** Validator code also sizes gossip, repair and shred packets with PACKET_DATA_SIZE. Those stay as they are. */
  const usesPackets = someId(/^(?:Crds|Shred|Repair|Gossip|UdpSocket)|_shreds?_|^gossip$/);
  const usesDalek = idTexts.has("ed25519_dalek");

  const seen = new Set<string>();
  /** A line counts once for each rule. With `once`, a name counts only where it first stands in the file. */
  const add = (rule: RuleId, i: number, found: string, once?: string) => {
    const { line } = tokens[i]!;
    const key = `${rule}:${once ?? line}`;
    if (!seen.has(key)) {
      seen.add(key);
      result.hits.push({ rule, line, found, inTest: options.test || Boolean(tested[i]) });
    }
  };

  for (let i = 0; i < tokens.length; i++) {
    const { kind, text } = tokens[i]!;
    if (imported[i] || kind === "op") continue;

    if (kind === "str") {
      // In a list of known programs, the address is only a label.
      if (text === "Ed25519SigVerify111111111111111111111111111" && ![",", "["].includes(at(i - 1)!)) add("ed25519-program", i, "the Ed25519 program's address", "program");
      continue;
    }

    if (kind === "num") {
      if (isNumber(i, 1232) && !knowsV1Size) {
        const inList = [",", "["].includes(at(i - 1)!) && [",", "]"].includes(at(i + 1)!);
        const context = near(i);
        if (!inList && !has(context, OTHER_LIMIT_WORDS) && (has(context, SIZE_WORDS) || has(context, TX_WORDS))) add("legacy-size-limit", i, "1232");
      }
      if (isNumber(i, 1644) && !knowsV1Size) {
        const context = near(i);
        if (!has(context, OTHER_LIMIT_WORDS) && has(context, SIZE_WORDS) && has(context, [...TX_WORDS, "base64", "encoded"])) add("legacy-size-limit", i, "1644, the base64 length of 1232 bytes");
      }
      if (isNumber(i, 1280) && !knowsV1Size && at(i + 1) === "-" && (isNumber(i + 2, 48) || (isNumber(i + 2, 40) && at(i + 3) === "-" && isNumber(i + 4, 8)))) {
        add("legacy-size-limit", i, "1280 - 48");
      }
      if (isNumber(i, 4096) && !knows8192 && ![at(i - 1), at(i + 1)].includes("*") && isTxSize(i)) add("v1-size-limit", i, "4096");
      if (isNumber(i, 129) && !knowsV2Byte && (isCompared(i) || (language === "rs" && at(i + 1) === "=>"))) {
        // The arm of a match says little. What is matched stands before its brace.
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
    const source = names.get(text);

    // A buffer of that size only to encode something isn't a limit.
    const isBuffer = before === "(" && at(i + 1) === ")" && ["alloc", "with_capacity"].includes(at(i - 2)!);
    if (text === "PACKET_DATA_SIZE" && !knowsV1Size && !usesPackets && !isPrinted(i) && !isBuffer) add("legacy-size-limit", i, text);
    if (text === "V1_TRANSACTION_SIZE_LIMIT" && !knows8192 && !isPrinted(i)) add("v1-size-limit", i, text);
    if (text === "MAX_TRANSACTION_SIZE" && follows(i - 2, "v1", "::")) add("v1-size-limit", i, "v1::MAX_TRANSACTION_SIZE");
    if ((text === "V1_PREFIX" || text === "V1_MESSAGE_PREFIX") && !knowsV2Byte && (isCompared(i) || at(i + 1) === "=>")) add("version-byte", i, text);

    // The offsets of the Ed25519 program really are for 64-byte signatures, and have a rule of their own.
    if (!otherCurve && !knowsMlDsa && !usesEd25519Program) {
      const isSignature = ["signature", "sig"].includes(words(text).at(-1) ?? "");
      if (/^SIGNATURE_(?:LENGTH(?:_IN_BYTES)?|BYTES|SIZE|LEN)$/.test(text)) {
        add("signature-length", i, text, "constant");
      } else if (isSignature && [".", "?."].includes(at(i + 1)!) && ["length", "byteLength", "len"].includes(at(i + 2)!)) {
        const end = follows(i + 3, "(", ")") ? i + 5 : i + 3;
        // 64 bytes, or the 86 to 88 characters they take in base58.
        const [right, left] = [COMPARE.has(at(end)!) && isNumber(end + 1, 64, 86, 87, 88), COMPARE.has(at(i - 1)!) && isNumber(i - 2, 64, 86, 87, 88)];
        if (right || left) add("signature-length", i, "a comparison with the length of an Ed25519 signature");
      }
    }

    if (text === "signatures" && isMember) {
      let first =
        (follows(i + 1, "[") && isNumber(i + 2, 0) && at(i + 3) === "]" && i + 4) ||
        (follows(i + 1, ".") && ["at", "get"].includes(at(i + 2)!) && at(i + 3) === "(" && isNumber(i + 4, 0) && at(i + 5) === ")" && i + 6) ||
        (follows(i + 1, ".", "first", "(", ")") && i + 5) ||
        0;
      let owner = i - 2;
      if (at(owner) === "!" || at(owner) === "?") owner--;
      const isTransaction = isId(owner) && has(new Set(words(at(owner)!)), ["tx", "txn", "transaction", "signed", "versioned"]);
      // Writing the slot is signing, and web3.js names the fee payer with `.publicKey`.
      if (first && at(first) === "!") first++;
      const isOther = at(first) === "=" || ([".", "?."].includes(at(first)!) && ["publicKey", "pubkey"].includes(at(first + 1)!));
      if (first && isTransaction && !isOther) add("first-signature-id", i, "signatures[0] of a transaction");
    }

    if (CURVE_CHECKS.has(text) && isCall) {
      // Deriving an address has to look for one that is off the curve.
      const derives = tokens
        .slice(Math.max(0, i - 150), i)
        .some((token) => (token.kind === "str" ? token.text === "ProgramDerivedAddress" : /^(?:create_?program_?address(?:_?sync)?|(?:program_derived|pda)_\w+|derive\w*)$/i.test(token.text)));
      if (!derives) add("curve-check", i, `${text}()`);
    }

    if (isCall && source && /spl-token$/.test(source.module)) {
      const position = new Map([["getAssociatedTokenAddress", 2], ["getAssociatedTokenAddressSync", 2], ["getOrCreateAssociatedTokenAccount", 4]]).get(source.name);
      const list = position === undefined ? [] : args(i + 1);
      if (position !== undefined && list.length >= position && !list.some(([from]) => at(from) === "...")) {
        const flag = list[position];
        const isFalse = flag && flag[1] - flag[0] === 1 && ["false", "undefined"].includes(at(flag[0])!);
        if (!flag || isFalse) add("ata-owner-curve", i, `${source.name}() without allowOwnerOffCurve`);
      }
    }

    if (isCall && !knowsMlDsa) {
      const owner = isMember ? names.get(at(i - 2) ?? "") : undefined;
      const isNoble = /^(?:@noble\/(?:ed25519|curves\/ed25519)(?:\.js)?)$/;
      const verifies = text === "verify" || text === "verifyAsync";
      if (
        (verifies && follows(i - 4, "sign", ".", "detached", ".")) ||
        (text === "open" && follows(i - 2, "sign", ".") && (names.get(at(i - 4) ?? "")?.module ?? "").startsWith("tweetnacl")) ||
        (verifies && isMember && owner && isNoble.test(owner.module)) ||
        (source && ["verify", "verifyAsync"].includes(source.name) && isNoble.test(source.module)) ||
        (verifies && follows(i - 2, "subtle", ".") && tokens.slice(i + 2, i + 6).some((token) => token.kind === "str" && token.text === "Ed25519")) ||
        (source?.name === "verifySignature" && /^@solana\/(?:kit|keys)$/.test(source.module)) ||
        (["verifySignIn", "verifyMessageSignature"].includes(source?.name ?? "") && source?.module === "@solana/wallet-standard-util") ||
        (language === "rs" && usesDalek && !otherCurve && isMember && ["verify", "verify_strict"].includes(text)) ||
        (language === "rs" && !usesDalek && !otherCurve && isMember && text === "verify" && isId(i - 2) && ["signature", "sig"].includes(words(at(i - 2)!).at(-1)!) &&
          firstArgumentHas(i + 1, ["pubkey", "key", "address"]))
      ) {
        add("ed25519-verify", i, `${source?.name ?? text}()`);
      }
    }

    if (["Ed25519Program", "ed25519_program"].includes(text) || (language === "rs" && text === "Ed25519SignatureOffsets") || (isCall && /^new_ed25519_instruction/.test(text))) {
      // `id.equals(Ed25519Program.programId)` only recognizes the program, as an explorer does.
      if (!follows(i - 2, "equals", "(")) add("ed25519-program", i, text, "program");
    }

    if (text === "maxSupportedTransactionVersion" || text === "max_supported_transaction_version") {
      const value = at(i + 1) !== ":" ? -1 : follows(i + 2, "Some", "(") ? i + 4 : i + 2;
      if (value !== -1 && isNumber(value, 0, 1)) {
        const object = opening(i, "{");
        // In Rust, the config's own name stands before the brace.
        const call = object > 0 && at(object - 1) !== "(" && isId(object - 1) ? object : opening(object === -1 ? i : object, "(");
        let callee = at(call - 1) ?? "";
        if (callee === ">") callee = "";
        if (callee === "RpcBlockConfig" || callee === "RpcBlockSubscribeConfig") callee = "getBlock";
        let siblings = false;
        for (let k = object + 1, depth = 0; object !== -1 && tokens[k] && depth >= 0 && k - object < 200; k++) {
          if (["(", "{", "["].includes(at(k)!)) depth++;
          else if ([")", "}", "]"].includes(at(k)!)) depth--;
          else if (depth === 0 && isId(k) && RPC_OPTIONS.has(at(k)!) && [":", ","].includes(at(k + 1)!)) siblings = true;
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
      if (open !== undefined && at(open - 1) === "new") {
        let two = false;
        for (let k = open + 3; tokens[k] && at(k) !== "]" && k - open < 100; k++) two ||= isNumber(k, 2);
        if (!two) add("wallet-versions", i, "a list without version 2");
      }
    }

    const maker = KEYPAIR_CALLS.get(text);
    if (
      (maker && [".", "::"].includes(at(i + 1)!) && maker.includes(at(i + 2)!) && at(i + 3) === "(") ||
      (isCall && KEYPAIR_FUNCTIONS.has(source?.name ?? text)) ||
      (text === "sign" && isMember && (names.get(at(i - 2) ?? "")?.module ?? "").startsWith("tweetnacl") && (follows(i + 1, ".", "detached", "(") || follows(i + 1, ".", "keyPair")))
    ) {
      add("ed25519-signing", i, "a local Ed25519 key");
    }

    if (source?.module.startsWith("@x402/svm")) add("x402-svm", i, "used from @x402/svm");
  }

  applyIgnores(result, comments);
  return result;
}

/** `pq402-scan-ignore rule-a, rule-b` covers its own line, and the next one if it stands alone. */
function applyIgnores(result: FileResult, comments: Array<{ text: string; line: number; alone: boolean }>): void {
  const ignored = new Set<string>();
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

/** Looks for @x402/svm among a package.json's dependencies. */
export function checkPackageJson(text: string, test: boolean): Hit[] {
  let manifest: unknown;
  try {
    manifest = JSON.parse(text);
  } catch {
    return [];
  }
  const sections = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];
  const listed = sections.some((name) => {
    const section = (manifest as Record<string, unknown> | null)?.[name];
    return typeof section === "object" && section !== null && Object.hasOwn(section, "@x402/svm");
  });
  if (!listed) return [];
  const line = text.split("\n").findIndex((content) => /^[^:]*"@x402\/svm"\s*:/.test(content)) + 1;
  return [{ rule: "x402-svm", line: Math.max(line, 1), found: "a dependency on @x402/svm", inTest: test }];
}
