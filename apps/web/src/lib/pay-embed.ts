import type { CheckoutReceipt } from '@pq402xyz/sdk';

/**
 * The checkout's side of the messages it exchanges with public/embed.js, which documents them.
 * Anything but `ready` is sent to the one origin that answered it, so a receipt never goes to a window that didn't ask.
 */
export type EmbedMessage =
  | { type: 'ready' }
  | { type: 'busy'; busy: boolean }
  | { type: 'success'; receipt: CheckoutReceipt }
  | { type: 'close' };

export type EmbedLink = {
  /** Call it with true as soon as a payment is sent for signing, and with false when its outcome is known. */
  busy(busy: boolean): void;
  success(receipt: CheckoutReceipt): void;
  close(): void;
  /** Removes the listeners. */
  stop(): void;
};

/** True for the answer of the page around this one, and nobody else. */
export function isHello(event: Pick<MessageEvent, 'source' | 'data' | 'origin'>, parent: unknown, id: string): boolean {
  const data = event.data as Record<string, unknown> | null;
  return event.source === parent && /^https?:\/\//.test(event.origin) && typeof data === 'object' && data !== null
    && data.source === 'pq402-embed' && data.version === 1 && data.type === 'hello' && data.id === id;
}

/** Call it in an effect once the checkout can be used. Null outside a frame. Escape closes the dialog around the checkout. */
export function connectEmbed(id: string): EmbedLink | null {
  const parent = window.parent;
  if (parent === window) return null;
  let site: string | null = null;
  let queue: EmbedMessage[] = [];
  const post = (message: EmbedMessage, origin: string) => parent.postMessage({ source: 'pq402-checkout', version: 1, id, ...message }, origin);
  const send = (message: EmbedMessage) => { if (site) post(message, site); else queue.push(message); };
  const onMessage = (event: MessageEvent) => {
    if (site || !isHello(event, parent, id)) return;
    site = event.origin;
    for (const message of queue) post(message, site);
    queue = [];
  };
  const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented) send({ type: 'close' }); };
  window.addEventListener('message', onMessage);
  window.addEventListener('keydown', onKey);
  post({ type: 'ready' }, '*');
  return {
    busy: (busy) => send({ type: 'busy', busy }),
    // Only the public part, whatever else the caller's object holds.
    success: ({ id: receiptId, order, receipt }) => send({ type: 'success', receipt: { id: receiptId, order, receipt } }),
    close: () => send({ type: 'close' }),
    stop: () => { window.removeEventListener('message', onMessage); window.removeEventListener('keydown', onKey); },
  };
}
