import { parseSaved, type SavedCode, type SavedPayment } from './pay-client-store';

/**
 * A checkout in a frame never asks a browser wallet for real money. The site around it can hide what the frame shows, and a
 * wallet can be set to approve this site by itself, so one click could pay. The payment goes on in a window of its own.
 *
 * That window tells the frame the ID of the receipt through `opener`. A BroadcastChannel doesn't reach it: browsers keep one for
 * each top-level site. The frame takes nothing on trust. It fetches the receipt and checks it like any other.
 *
 * Before that, the window hands over the signed payment it is about to send. Closing the window deletes its own copy, and then
 * only the frame can still find out whether the buyer has paid. It does the same with a QR code before it shows it.
 *
 * A frame that is loaded again has lost its window, and the window has lost its frame. The frame can reach it by its name, on a
 * click, and then asks for all of this again.
 */
type Sent = Extract<SavedPayment, { state: 'sent' }>;
type Views = Pick<Window, 'top' | 'self'>;
/** Also true for a frame whose address doesn't say so. */
export const isFramed = (view: Views = window): boolean => view.top !== view.self;

const SOURCE = 'pq402-window';
const RECEIPT_ID = /^[0-9a-f]{64}$/;

type Message = Pick<MessageEvent, 'source' | 'origin' | 'data'>;
/** What the window that this frame opened says about this checkout, or null for any other message. */
function readMessage(event: Message, opened: unknown, checkoutId: string, origin: string): Record<string, unknown> | null {
  const data = event.data as Record<string, unknown> | null;
  if (!opened || event.source !== opened || event.origin !== origin || typeof data !== 'object' || data === null) return null;
  return data.source === SOURCE && data.id === checkoutId ? data : null;
}
/** The receipt's ID, or null. */
export function readResult(event: Message, opened: unknown, checkoutId: string, origin: string): string | null {
  const receiptId = readMessage(event, opened, checkoutId, origin)?.receiptId;
  return typeof receiptId === 'string' && RECEIPT_ID.test(receiptId) ? receiptId : null;
}
/** The payment that the window sends. Null if it says that nothing was charged after all, and undefined for any other message. */
export function readSent(event: Message, opened: unknown, checkoutId: string, origin: string): Sent | null | undefined {
  const message = readMessage(event, opened, checkoutId, origin);
  if (!message || !('sent' in message)) return undefined;
  if (message.sent === null) return null;
  if (typeof message.sent !== 'string') return undefined;
  // Read like one that a tab has kept, so it has to be a payment for this checkout.
  const sent = parseSaved(checkoutId, message.sent);
  return sent?.state === 'sent' ? sent : undefined;
}
/** A QR code that the window shows, or null. */
export function readQr(event: Message, opened: unknown, checkoutId: string, origin: string): SavedCode | null {
  const text = readMessage(event, opened, checkoutId, origin)?.qr;
  const qr = typeof text === 'string' ? parseSaved(checkoutId, text) : null;
  return qr?.state === 'qr' ? qr : null;
}
/** Whether the window says that it shows this checkout. Everything it knows about a payment comes right after that. */
export const readOpen = (event: Message, opened: unknown, checkoutId: string, origin: string): boolean => readMessage(event, opened, checkoutId, origin)?.open === true;

/** Whether a window that this frame opened no longer shows this checkout. It can be closed, on another page, or on another site, which can't be looked into. */
export function hasLeft(opened: Pick<Window, 'closed' | 'location'>, checkoutId: string, origin: string): boolean {
  if (opened.closed) return true;
  try {
    const { href, origin: at, pathname } = opened.location;
    // It is about:blank until the checkout has begun to load.
    return href !== 'about:blank' && (at !== origin || pathname !== `/pay/${checkoutId}`);
  } catch { return true; }
}

/** The frame that opened this window, or null. Only a page of this very site can be looked into, so another site's never counts. */
export function openingFrame(view: Pick<Window, 'opener' | 'location'> = window): Window | null {
  try {
    const opener = view.opener as Window | null;
    return opener && !opener.closed && opener.location.origin === view.location.origin && isFramed(opener) ? opener : null;
  } catch { return null; }
}
export function reportResult(frame: Pick<Window, 'postMessage'>, checkoutId: string, receiptId: string, origin: string): void {
  frame.postMessage({ source: SOURCE, id: checkoutId, receiptId }, origin);
}
export function reportSent(frame: Pick<Window, 'postMessage'>, checkoutId: string, sent: Sent | null, origin: string): void {
  frame.postMessage({ source: SOURCE, id: checkoutId, sent: sent && JSON.stringify(sent) }, origin);
}
export function reportQr(frame: Pick<Window, 'postMessage'>, checkoutId: string, qr: SavedCode, origin: string): void {
  frame.postMessage({ source: SOURCE, id: checkoutId, qr: JSON.stringify(qr) }, origin);
}

const FRAME = 'pq402-frame';
/** From a frame that has found its window again. */
export function askWindow(opened: Pick<Window, 'postMessage'>, checkoutId: string, origin: string): void {
  opened.postMessage({ source: FRAME, id: checkoutId, ask: true }, origin);
}
/** The frame that asks, or null. Only a checkout of this very site in a frame gets an answer. */
export function readAsk(event: Message, checkoutId: string, origin: string): Window | null {
  const data = event.data as Record<string, unknown> | null, from = event.source as Window | null;
  if (!from || event.origin !== origin || typeof data !== 'object' || data === null || data.source !== FRAME || data.id !== checkoutId || data.ask !== true) return null;
  try { return from.location.origin === origin && isFramed(from) ? from : null; } catch { return null; }
}

export interface FrameLink { sent(payment: Sent | null): void; qr(code: SavedCode): void; /** Nobody has to look at this code any more. */ ended(attemptId: string): void; paid(receiptId: string): void; /** The buyer starts over. */ reset(): void; stop(): void }
/** The window's side. It tells its frame what happens, and tells it again to a frame that asks. */
export function connectFrame(checkoutId: string, saved: SavedPayment | null, codes: SavedCode[], view: Window = window): FrameLink {
  const { origin } = view.location;
  let asker: Window | null = null;
  let shown = codes;
  let known: { sent?: Sent; receiptId?: string } = {};
  const frame = () => (asker && !asker.closed ? asker : openingFrame(view));
  const tellAll = (to: Window) => {
    to.postMessage({ source: SOURCE, id: checkoutId, open: true }, origin);
    for (const code of shown) reportQr(to, checkoutId, code, origin);
    if (known.sent) reportSent(to, checkoutId, known.sent, origin);
    if (known.receiptId) reportResult(to, checkoutId, known.receiptId, origin);
  };
  const onMessage = (event: MessageEvent) => {
    const from = readAsk(event, checkoutId, origin);
    if (from) { asker = from; tellAll(from); }
  };
  view.addEventListener('message', onMessage);
  if (saved?.state === 'sent') known.sent = saved;
  if (saved?.state === 'paid') known.receiptId = saved.receipt.id;
  const first = frame();
  if (first) tellAll(first);
  return {
    sent(payment) { known = payment ? { sent: payment } : {}; const to = frame(); if (to) reportSent(to, checkoutId, payment, origin); },
    qr(code) { shown = [...shown, code]; const to = frame(); if (to) reportQr(to, checkoutId, code, origin); },
    ended(attemptId) { shown = shown.filter((one) => one.attemptId !== attemptId); },
    paid(receiptId) { known = { receiptId }; const to = frame(); if (to) reportResult(to, checkoutId, receiptId, origin); },
    reset() { known = {}; },
    stop() { view.removeEventListener('message', onMessage); },
  };
}
