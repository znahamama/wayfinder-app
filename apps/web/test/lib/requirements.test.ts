// [UX-04] Which requirements are summed up at the end of a plan, and which stand with its warnings.
import { describe, expect, it } from 'vitest';
import type { ConstraintSummary } from '@wayfinder/shared';
import { sortRequirements } from '../../src/lib/requirements';

const item = (
  strength: ConstraintSummary['strength'],
  status: ConstraintSummary['status'] = 'satisfied',
  extra: Partial<ConstraintSummary> = {},
): ConstraintSummary => ({ kind: 'stop', strength, status, label: 'Coffee stop', ...extra });
const met = [item('must'), item('prefer'), item('always')];

describe('goes up to the warnings', () => {
  it.each<[string, ConstraintSummary]>([
    ['a requirement that is not met', item('must', 'not_satisfied')],
    ['a wish that is not met', item('prefer', 'not_satisfied')],
    ['one that is unknown', item('prefer', 'unknown')],
    ['an automatic check that failed', item('always', 'not_satisfied')],
    ['an automatic check without a result', item('always', 'unknown')],
    ['one that was not applied', item('always', 'not_applied')],
    ['one that is not supported', item('unsupported', 'not_applied')],
    ['one that is not supported and claims to be met', item('unsupported', 'satisfied')],
    ['one that is met, with a note', item('must', 'satisfied', { note: '4 minutes.' })],
  ])('%s, and only this one', (_, odd) => {
    const { open, met: summed, checks } = sortRequirements([...met, odd]);
    expect(open).toEqual([odd]);
    expect([...summed, ...checks]).toEqual(met);
  });
});

describe('is summed up', () => {
  it('counts by strength, never by label', () => {
    const [must, prefer, always] = [
      item('must', 'satisfied', { label: 'Automatic check: Not met' }),
      item('prefer', 'satisfied', { label: 'always checked' }),
      item('always', 'satisfied', { label: 'Your requirement (required)' }),
    ];
    expect(sortRequirements([always, must, prefer])).toEqual({
      open: [],
      met: [must, prefer],
      asked: 2,
      checks: [always],
      saved: [],
    });
  });

  it('counts those that were asked for, also when they are not met', () => {
    const { met: summed, asked } = sortRequirements([...met, item('must', 'not_satisfied')]);
    expect([summed.length, asked]).toEqual([2, 3]);
  });

  it('has empty groups when there is nothing in them', () => {
    const none = { open: [], met: [], asked: 0, checks: [], saved: [] };
    expect(sortRequirements([])).toEqual(none);
  });
});

it('keeps the saved preferences together: all at the end, or all with the warnings', () => {
  const diesel = item('must', 'satisfied', { preference: 'fuel_type' });
  const ramp = item('must', 'satisfied', { preference: 'fuel_type', label: 'Ramp' });
  expect(sortRequirements([diesel, ramp])).toMatchObject({ open: [], saved: [diesel, ramp] });
  const unknown = { ...ramp, status: 'unknown' as const };
  expect(sortRequirements([diesel, unknown])).toMatchObject({ open: [diesel, unknown], saved: [] });
});
