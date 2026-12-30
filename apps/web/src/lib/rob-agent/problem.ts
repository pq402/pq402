import type { Payment } from './types';

/** Something went wrong before there was a result. `problem()` in the copy has words for each code. */
export class RobProblem extends Error {
  /** `payments`: what the talking agent had already sent before its answer failed. `conversation`: the chat that can go on after that. */
  constructor(readonly code: string, readonly payments: Payment[] = [], readonly conversation?: string) { super(code); this.name = 'RobProblem'; }
}
/** No answer came. Without a connection that isn't the fault of whoever was asked. */
export const noAnswer = (code: string) => (typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : code);
export const codeOf = (error: unknown) => (error instanceof RobProblem ? error.code : 'failed');
