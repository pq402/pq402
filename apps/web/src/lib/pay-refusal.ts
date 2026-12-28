/**
 * A refusal with its HTTP status. `charged` is false when the request certainly cost nothing, and `unknown` when sending the
 * identical request again is the way to find out.
 */
export class PayRefusal extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly charged: false | 'unknown' = false, readonly more: object = {}) { super(message); }
}
export const invalid = (code: string, message: string) => new PayRefusal(400, code, message);

/** Before a payment is written down. Nothing was sent. */
export const storeDown = () => new PayRefusal(503, 'pay_store_unavailable', 'PQ402’s store didn’t answer, so nothing was done. Try again.');
/** Once a payment may have been written down, or sent. */
export const outcomeUnknown = (code = 'pay_store_unavailable', message = 'The payment’s outcome isn’t known yet. Send the identical request again. It can’t be paid twice.', more: object = {}) =>
  new PayRefusal(503, code, message, 'unknown', more);

export const orElse = <T>(work: Promise<T>, failure: () => PayRefusal): Promise<T> => work.catch((error: unknown) => { throw error instanceof PayRefusal ? error : failure(); });
