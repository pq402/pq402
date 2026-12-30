/** Checks on untrusted values. */
export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A 32-byte hash or digest in lowercase hex. */
export function isDigest(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

/** Digits alone, and no more of them than fit in 64 bits. Zero counts. */
export function isWholeNumber(value: unknown): boolean {
  return /^[0-9]{1,20}$/.test(String(value));
}

export type Rule = (value: unknown) => boolean;

/** Whether every field is there and follows its rule, and no other one is there. */
export function matches(value: unknown, rules: Record<string, Rule>): boolean {
  if (!isObject(value)) return false;
  const names = Object.keys(rules);
  return Object.keys(value).length === names.length && names.every((name) => Object.hasOwn(value, name) && rules[name]!(value[name]));
}

/** The fields that have a value. For optional ones, which are left out of what is signed. */
export function defined<Fields extends object>(fields: Fields): Partial<Fields> {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as Partial<Fields>;
}
