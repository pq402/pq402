/** Whether an RPC server's value is a whole number that JSON kept exactly. */
export const whole = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
