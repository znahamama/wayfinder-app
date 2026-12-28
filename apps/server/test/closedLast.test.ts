// The mutant of HRS-2 with the order really switched off: buildPool gets no window, as before.
// The server has no hook for this, so the module is mocked.
import { expect, it, vi } from 'vitest';
import type * as Candidates from '../src/solver/candidates.js';
import { CASES } from '../eval/cases.js';
import { runCase } from '../eval/harness.js';

const order = vi.hoisted(() => ({ off: false }));
vi.mock('../src/solver/candidates.js', async (original) => {
  const real = await original<typeof Candidates>();
  const buildPool: typeof real.buildPool = (category, places, constraints, window) =>
    real.buildPool(category, places, constraints, order.off ? undefined : window);
  return { ...real, buildPool };
});

it('fails HRS-2 without the order that puts closed places last', async () => {
  const testCase = CASES.find(({ id }) => id === 'HRS-2');
  if (!testCase) throw new Error('no such case');
  expect(await runCase(testCase, null, () => [])).toMatchObject({ pass: true });
  order.off = true;
  const result = await runCase(testCase, null, () => []);
  expect(result.pass).toBe(false);
  expect(result.reason).toMatch(/kind is no_feasible_plan, expected plan/);
});
