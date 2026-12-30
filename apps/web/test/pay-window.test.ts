import { describe, expect, it, vi } from 'vitest';
import { isFramed, openingFrame, readResult, readSent, reportResult, reportSent } from '../src/lib/pay-client-window';

const id = 'pl_1111111111111111', origin = 'https://pq402.com', receiptId = 'ab'.repeat(32);
const frame = (own = origin) => ({ location: { origin: own }, self: 1, top: 2 });

describe('a checkout in a frame', () => {
  it('is noticed whatever its address says', () => {
    const top = {} as Window & typeof globalThis;
    expect(isFramed({ self: top, top })).toBe(false);
    expect(isFramed({ self: top, top: {} as Window })).toBe(true);
  });
  it('takes a result only from the window it opened, on this site, for this checkout', () => {
    const opened = {}, data = { source: 'pq402-window', id, receiptId };
    const read = (event: object, from: unknown = opened) => readResult({ source: opened, origin, data, ...event } as MessageEvent, from, id, origin);
    expect(read({})).toBe(receiptId);
    expect(read({ source: {} })).toBeNull();
    expect(read({ source: null }, null)).toBeNull();
    expect(read({ origin: 'https://example.com' })).toBeNull();
    for (const change of [{ id: 'pl_2222222222222222' }, { source: 'pq402-checkout' }, { receiptId: '../x' }, { receiptId: undefined }]) expect(read({ data: { ...data, ...change } })).toBeNull();
    expect(read({ data: null })).toBeNull();
    expect(read({ data: 'text' })).toBeNull();
  });
  it('is found from the window it opened, and no other opener is', () => {
    const from = (opener: unknown) => openingFrame({ opener, location: { origin } as Location });
    expect(from(frame())).not.toBeNull();
    expect(from(null)).toBeNull();
    expect(from({ ...frame(), top: 1 })).toBeNull();
    expect(from(frame('https://example.com'))).toBeNull();
    expect(from({ get location() { throw new Error('Cross-origin'); } })).toBeNull();
  });
  it('is told the ID only, and only on this site', () => {
    const postMessage = vi.fn();
    reportResult({ postMessage }, id, receiptId, origin);
    expect(postMessage.mock.calls).toEqual([[{ source: 'pq402-window', id, receiptId }, origin]]);
  });
  it('keeps the payment that the window sends, until the window says that nothing was charged', () => {
    const opened = {}, postMessage = vi.fn();
    const payment = { v: 1, state: 'sent', at: 1, order: { checkoutId: id }, credit: null, details: null, payment: { url: 'u', payload: {}, terms: {}, payer: 'p', transaction: 't', receiptKey: 'k' } } as never;
    const read = (change: object = {}, from: unknown = opened) => readSent({ source: opened, origin, data: postMessage.mock.lastCall![0], ...change } as MessageEvent, from, id, origin);
    reportSent({ postMessage }, id, payment, origin);
    expect(postMessage.mock.lastCall![1]).toBe(origin);
    expect(read()).toEqual(payment);
    for (const change of [{ source: {} }, { origin: 'https://example.com' }, { data: { source: 'pq402-window', id, receiptId } }, { data: { source: 'pq402-window', id, sent: '{}' } }, { data: { source: 'pq402-window', id, sent: payment } }]) expect(read(change)).toBeUndefined();
    reportSent({ postMessage }, 'pl_2222222222222222', payment, origin);
    expect(read()).toBeUndefined();
    reportSent({ postMessage }, id, null, origin);
    expect(read()).toBeNull();
    expect(readResult({ source: opened, origin, data: postMessage.mock.lastCall![0] } as MessageEvent, opened, id, origin)).toBeNull();
  });
});
