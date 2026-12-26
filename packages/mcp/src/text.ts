const HIDDEN = String.raw`\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}`;

/** Servers choose many of these strings. Invisible characters could hide instructions from the user. */
export function clean(value: unknown, maxLength = 300): string {
  return shorten(String(value).replace(new RegExp(`[${HIDDEN}]`, "gu"), "?"), maxLength).text;
}

/** The same for longer text, which keeps its lines. */
export function cleanLines(value: string, maxLength: number): { text: string; truncated: boolean } {
  return shorten(value.replaceAll("\r\n", "\n").replace(new RegExp(`(?![\\n\\t])[${HIDDEN}]`, "gu"), "?"), maxLength);
}

/** Counts code points, so no character is cut in half. */
function shorten(value: string, maxLength: number): { text: string; truncated: boolean } {
  const characters = [...value];
  if (characters.length <= maxLength) return { text: value, truncated: false };
  return { text: `${characters.slice(0, maxLength).join("")}…`, truncated: true };
}

export function errorText(error: unknown): string {
  if (!(error instanceof Error)) return clean(error);
  // fetch reports every network problem as "fetch failed" and keeps the reason in `cause`.
  const cause = error.cause as { message?: string; code?: string } | undefined;
  const reason = cause?.message || cause?.code;
  return clean(reason ? `${error.message}: ${reason}` : error.message);
}

/** One recipient, or each of a split with its amount. */
export function paidTo({ payTo, splits }: { payTo: string; splits?: Array<{ payTo: string; amount: string }> }): string {
  return splits ? splits.map((item) => `${clean(item.payTo)} (${clean(item.amount)})`).join(", ") : clean(payTo);
}

export function rows(entries: Array<[label: string, value: string]>): string {
  return entries.map(([label, value]) => `${label}: ${value}`).join("\n");
}
