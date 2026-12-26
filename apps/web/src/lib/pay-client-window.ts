/**
 * A checkout in a frame never asks a browser wallet for real money. The site around it can hide what the frame shows, and a
 * wallet can be set to approve this site by itself, so one click could pay. The payment goes on in a window of its own.
 *
 * That window tells the frame the ID of the receipt through `opener`. A BroadcastChannel doesn't reach it: browsers keep one for
 * each top-level site. The frame takes nothing on trust. It fetches the receipt and checks it like any other.
 */
type Views = Pick<Window, 'top' | 'self'>;
/** Also true for a frame whose address doesn't say so. */
export const isFramed = (view: Views = window): boolean => view.top !== view.self;

const SOURCE = 'pq402-window';
const RECEIPT_ID = /^[0-9a-f]{64}$/;

/** The receipt's ID from the window that this frame opened, or null for any other message. */
export function readResult(event: Pick<MessageEvent, 'source' | 'origin' | 'data'>, opened: unknown, checkoutId: string, origin: string): string | null {
  const data = event.data as Record<string, unknown> | null;
  if (!opened || event.source !== opened || event.origin !== origin || typeof data !== 'object' || data === null) return null;
  return data.source === SOURCE && data.id === checkoutId && typeof data.receiptId === 'string' && RECEIPT_ID.test(data.receiptId) ? data.receiptId : null;
}

/** The frame that opened this window, or null. Only a page of this very site can be looked into, so another site's never counts. */
export function openingFrame(view: Pick<Window, 'opener' | 'location'> = window): Window | null {
  try {
    const opener = view.opener as Window | null;
    return opener && opener.location.origin === view.location.origin && isFramed(opener) ? opener : null;
  } catch { return null; }
}
export function reportResult(frame: Pick<Window, 'postMessage'>, checkoutId: string, receiptId: string, origin: string): void {
  frame.postMessage({ source: SOURCE, id: checkoutId, receiptId }, origin);
}
