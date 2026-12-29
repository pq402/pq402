/** A name, an IPv4 or a bracketed IPv6 address, and a port. */
const HOST = /^(?:[a-z0-9._-]+|\[[0-9a-f:.]+\])(?::[0-9]{1,5})?$/i;

/** Next.js takes its `basePath` out of the URL that a route sees. This puts it back. `target` is a path, with or without a query. */
export function withBasePath(basePath: string, target: string): string {
  // The page at the base path itself has no slash at its end.
  return basePath + target.replace(/^\/(?=$|\?)/, "");
}

/** Throws unless it is what Next.js takes: empty, or a path without a slash at its end. */
export function checkBasePath(value = ""): string {
  if (value && (value.endsWith("/") || new URL(value, "http://localhost").pathname !== value)) {
    throw new Error('basePath must be a path such as "/shop", without a slash at the end');
  }
  return value;
}

/**
 * The address of a Node.js request. The caller writes the `Host` header, and one such as `shop.example/other#` would move
 * the payment, and its receipt, to another path. Throws if the host is anything but a host, or the target isn't a path.
 */
export function requestUrl(protocol: string | undefined, host: unknown, target: string): string {
  const name = host === undefined ? "localhost" : String(host);
  if (!HOST.test(name) || !target.startsWith("/")) throw new Error("The request has an invalid address");
  return `${protocol ?? "http"}://${name}${target}`;
}
