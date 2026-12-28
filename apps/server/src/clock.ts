/** Current time in epoch milliseconds. Injected so expiry and ETA are testable. */
export type Clock = () => number;

export const systemClock: Clock = () => Date.now();
