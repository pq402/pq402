import { LATE } from './outcome';
import { RobProblem } from './problem';
import type { AttackId, AttackResult } from './types';

/** A payment to the shop that another one overtook. It's no answer to an attack, so it's never shown as a refusal. */
export const overtaken = ({ attack, outcome, refusal }: AttackResult) => attack === 'shop' && outcome === 'refused' && refusal?.code === LATE;

/**
 * Every payment moves the agent's counter, so a visitor's payment to the shop is void when another one lands first. It says nothing about the
 * vault's rules, so a fresh one is prepared. Only the chain's own refusal leads to a second try: it proves that the first can't be accepted.
 */
export async function inTurn(id: AttackId, send: () => Promise<AttackResult>): Promise<AttackResult> {
  for (let tries = 0; tries < 3; tries++) {
    const result = await send();
    if (!overtaken(result)) return result;
  }
  throw new RobProblem('shop_busy');
}
