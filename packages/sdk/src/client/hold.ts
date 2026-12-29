const held = new WeakMap<object, unknown>();

/**
 * Keeps `other` until the body of `whole` is gone, and returns it. When Node.js collects a fetched Response, or in Node.js 20
 * a clone, it cancels the stream that `whole` still has to read.
 */
export function hold<T>(whole: Request | Response, other: T): T {
  if (whole.body) held.set(whole.body, [other, held.get(whole.body)]);
  return other;
}
