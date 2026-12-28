// The movement of a real device between two positions, as numbers.
import { describe, expect, it } from 'vitest';
import { DUE_MS, glideOf, NEWS_DUE_MS } from '../../src/trip/glide';

const all = [0, 5, 14, 40].flatMap((speed) =>
  [0.5, 10, 42, 400].flatMap((metres) =>
    [
      { dueMs: DUE_MS, news: false },
      { dueMs: 900, news: false },
      { dueMs: 0, news: false },
      { dueMs: NEWS_DUE_MS, news: true },
    ].map((how) => ({ speed, metres, ...how })),
  ),
);

describe('a glide', () => {
  it.each(all)('from $speed m/s over $metres m, due in $dueMs ms', (how) => {
    const { speed, metres, dueMs, news } = how;
    const glide = glideOf(metres, speed, dueMs, news);
    expect(glide.at(0).metres).toBeCloseTo(0, 6);
    expect(glide.at(glide.ms).metres).toBeCloseTo(metres, 6);
    expect(glide.at(glide.ms).speed).toBeCloseTo(0, 6);
    const partMs = glide.ms / 200;
    const parts = Array.from({ length: 201 }, (_, i) => glide.at(i * partMs));
    const fastest = Math.max(...parts.map((part) => part.speed));
    let before = glide.at(0);
    for (const now of parts.slice(1)) {
      // On and on, never beyond the last known place, and as fast as it says.
      expect(now.metres).toBeGreaterThanOrEqual(before.metres);
      expect(now.metres).toBeLessThanOrEqual(metres + 1e-6);
      const mps = ((now.metres - before.metres) / partMs) * 1000;
      expect(Math.abs(mps - (before.speed + now.speed) / 2)).toBeLessThan(fastest / 50);
      before = now;
    }
  });

  it('takes over the speed of the one before, and still moves when the next position is late', () => {
    const glide = glideOf(42, 14, DUE_MS);
    expect(glide.at(0).speed).toBe(14);
    // 3 s after the last one, and 0.8 s for the answer.
    expect(glide.at(3_800).speed).toBeGreaterThan(8);
    expect(glide.ms).toBe(DUE_MS + 1_000);
  });

  it('is over in about a second for an arrival', () => {
    expect(glideOf(190, 14, NEWS_DUE_MS, true).ms).toBe(1_000);
  });

  it('is nothing at all when nothing is left', () => {
    expect(glideOf(0, 14, DUE_MS)).toMatchObject({ ms: 0 });
  });
});
