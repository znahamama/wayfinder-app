// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { Breadcrumb } from '../../src/ui/Breadcrumb';
import { cleanup, render } from './helpers';

afterEach(cleanup);

describe('Breadcrumb', () => {
  it('lists the stages in order and marks the current one', () => {
    const view = render(<Breadcrumb stages={['Plan', 'Compare', 'Confirm']} current={1} />);
    const items = [...view.querySelectorAll('ol > li')];
    expect(items.map((li) => li.textContent)).toEqual(['Plan', 'Compare', 'Confirm']);
    expect(items.map((li) => li.getAttribute('aria-current'))).toEqual([null, 'step', null]);
    expect(view.querySelector('nav')?.getAttribute('aria-label')).toBe('Progress');
  });
});
