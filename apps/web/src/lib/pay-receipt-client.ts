type Checker = typeof import('./pay-receipt-check');
let loading: Promise<Checker> | undefined;
/** The cryptography is loaded once, and only on pages that check a receipt. */
export const loadChecker = (): Promise<Checker> => (loading ??= import('./pay-receipt-check').catch(() => {
  loading = undefined;
  throw new Error('The check didn’t load. Check your connection and reload the page.');
}));

let local: Promise<string | null> | undefined;
/**
 * A server on this computer signs with a key of its own, so its receipts can't pass as PQ402's. This asks it for that key, to
 * say so by name. On any other host it is null, so a real site can't bring its own key.
 */
export function localReceiptKey(): Promise<string | null> {
  if (!/^(localhost|127\.0\.0\.1|\[::1\]|.+\.localhost)$/.test(window.location.hostname)) return Promise.resolve(null);
  return (local ??= fetch('/api/v1/status', { cache: 'no-store' })
    .then((response) => response.json() as Promise<{ receiptPublicKey?: unknown }>)
    .then(({ receiptPublicKey }) => (typeof receiptPublicKey === 'string' ? receiptPublicKey : null))
    .catch(() => { local = undefined; return null; }));
}
