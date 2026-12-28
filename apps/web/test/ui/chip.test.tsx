// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { Chip } from '../../src/ui/Chip';
import { cleanup, css, render, rule } from './helpers';

afterEach(cleanup);

describe('Chip', () => {
  it('is neutral by default', () => {
    const chip = render(<Chip>Fuel</Chip>).firstElementChild;
    expect(chip?.className).toBe('wf-chip');
    expect(chip?.querySelector('svg')).toBeNull();
  });

  it.each([
    ['onTime', 'On time', 'wf-chip--on-time'],
    ['atRisk', 'At risk', 'wf-chip--at-risk'],
    ['notVerified', 'Not verified', 'wf-chip--not-verified'],
    ['unknown', 'Hours unknown', 'wf-chip--unknown'],
  ] as const)('%s pairs its icon with words', (status, words, className) => {
    const chip = render(<Chip status={status}>{words}</Chip>).firstElementChild;
    expect(chip?.className).toContain(className);
    expect(chip?.querySelector('svg')).not.toBeNull();
    expect(chip?.textContent).toBe(words);
  });

  it('draws each status with a different icon', () => {
    const shapes = (['onTime', 'atRisk', 'notVerified', 'unknown'] as const).map(
      (status) => render(<Chip status={status}>x</Chip>).querySelector('svg')?.innerHTML,
    );
    expect(new Set(shapes).size).toBe(4);
  });

  it('is a pill, amber when at risk and dashed when not verified', () => {
    const base = css('styles/base.css');
    expect(rule(base, '.wf-chip')).toContain('border-radius: var(--wf-radius-pill)');
    expect(rule(base, '.wf-chip--at-risk')).toContain('color: var(--wf-warning)');
    expect(rule(base, '.wf-chip--not-verified')).toContain('dashed');
  });
});
