import { fetchTransaction, findLatestPayment, NoAnswer } from './inspect';
import { askTestNetwork } from './test-network-client';
import { LOOKUP_WORDS } from './test-network-rules';

/** For the browser: when the test network doesn't answer, PQ402's server knows whether it is down or has ended. */
async function explained<T>(work: Promise<T>): Promise<T> {
  try { return await work; } catch (error) {
    if (!(error instanceof NoAnswer)) throw error;
    throw new Error(LOOKUP_WORDS[(await askTestNetwork()) ?? 'offline'], { cause: error });
  }
}

export const lookUp = (id: string) => explained(fetchTransaction(id));
export const lookUpLatest = (address: string) => explained(findLatestPayment(address));
