// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { Banner } from '../../src/ui/Banner';
import { Button } from '../../src/ui/Button';
import { cleanup, render } from './helpers';

afterEach(cleanup);

describe('Banner', () => {
  it.each([
    ['info', 'status'],
    ['warning', 'status'],
    ['error', 'alert'],
  ] as const)('a %s banner has the role %s, an icon and its sentence', (tone, role) => {
    const banner = render(<Banner tone={tone}>Something happened.</Banner>).firstElementChild;
    expect(banner?.getAttribute('role')).toBe(role);
    expect(banner?.className).toBe(`wf-banner wf-banner--${tone}`);
    expect(banner?.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(banner?.textContent).toBe('Something happened.');
    expect(banner?.querySelector('button')).toBeNull();
  });

  it('holds one action', () => {
    const banner = render(
      <Banner tone="error" action={<Button>Try again</Button>}>
        The route could not be loaded.
      </Banner>,
    ).firstElementChild;
    expect(banner?.querySelectorAll('button')).toHaveLength(1);
    expect(banner?.querySelector('button')?.textContent).toBe('Try again');
  });
});
