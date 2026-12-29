import { isSecureUrl } from '@pq402xyz/sdk';

/**
 * `PQ402_PUBLIC_URL`: the address at which buyers reach this server. Null if it isn't set, as on pq402.com.
 * A mistake in it stops the request, because links with another address would send buyers to the wrong place.
 */
export function publicOrigin(): string | null {
  const value = process.env.PQ402_PUBLIC_URL?.trim();
  if (!value) return null;
  const url = URL.canParse(value) ? new URL(value) : null;
  if (url && isSecureUrl(url) && url.href === `${url.origin}/`) return url.origin;
  const problem = 'PQ402_PUBLIC_URL must be an address such as https://pay.example.com, without a path. Only localhost can use http.';
  console.error(`[pq402] ${problem}`);
  throw new Error(problem);
}

/** The URL of a request, as terms and receipts name it: at `PQ402_PUBLIC_URL` if that is set, and otherwise exactly as it came. */
export function publicUrl(request: Request): string {
  const origin = publicOrigin();
  if (origin === null) return request.url;
  const { pathname, search } = new URL(request.url);
  return `${origin}${pathname}${search}`;
}
