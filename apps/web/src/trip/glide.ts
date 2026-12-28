// How a glide from one position to the next goes: it takes over the speed that the car has, holds one
// speed until a moment after the next position is due, and then comes to a stop at the last known place.
// It is never beyond that place, because nobody knows where a real car went from there.

/** Two positions are 3 s apart, and their answers come 0.1 to 0.8 s later: up to 3.7 s. */
export const DUE_MS = 3_900;
/** An arrival is caught up with faster. All of it takes about a second. */
export const NEWS_DUE_MS = 500;
/** Each change of the speed. */
const CHANGE_MS = 1_000;
const NEWS_CHANGE_MS = 500;

export interface Glide {
  /** So long after the start it is at its end. */
  ms: number;
  /** Metres from the start, and the speed in metres a second. */
  at: (ms: number) => { metres: number; speed: number };
}

/** `dueMs`: how long the car should still be moving at a steady speed. */
export function glideOf(metres: number, speed: number, dueMs: number, news = false): Glide {
  if (metres <= 0) return { ms: 0, at: () => ({ metres: 0, speed: 0 }) };
  const stop = (news ? NEWS_CHANGE_MS : CHANGE_MS) / 1000;
  const due = Math.max(0, dueMs) / 1000;
  const change = Math.min(stop, due);
  /** What is left is just what the car needs to stop, or less. */
  const short = speed > 0 && (due === 0 || metres <= (speed * change) / 2);
  if (short) {
    const all = (2 * metres) / speed;
    return {
      ms: all * 1000,
      at: (ms) => {
        const left = Math.max(0, 1 - ms / 1000 / all);
        return { metres: metres * (1 - left ** 2), speed: speed * left };
      },
    };
  }
  const steady = (metres - (speed * change) / 2) / (due - change / 2 + stop / 2);
  const all = due + stop;
  return {
    ms: all * 1000,
    at: (ms) => {
      const t = Math.min(ms / 1000, all);
      if (t < change) {
        const now = speed + ((steady - speed) * t) / change;
        return { metres: ((speed + now) / 2) * t, speed: now };
      }
      if (t < due) {
        return { metres: ((speed + steady) / 2) * change + steady * (t - change), speed: steady };
      }
      const left = (all - t) / stop;
      return { metres: metres - (steady * left * (all - t)) / 2, speed: steady * left };
    },
  };
}
