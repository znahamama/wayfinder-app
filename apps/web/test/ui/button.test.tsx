// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { Button } from '../../src/ui/Button';
import { IconButton } from '../../src/ui/IconButton';
import { cleanup, css, render, rule } from './helpers';

afterEach(cleanup);
const base = css('styles/base.css');

describe('Button', () => {
  it.each([
    ['primary', 'wf-button wf-button--primary'],
    ['secondary', 'wf-button'],
    ['destructive', 'wf-button wf-button--destructive'],
  ] as const)('has the %s look', (variant, className) => {
    const button = render(<Button variant={variant}>Go</Button>).querySelector('button');
    expect(button?.className).toBe(className);
    expect(button?.type).toBe('button');
    expect(button?.textContent).toBe('Go');
  });

  it('is secondary by default', () => {
    expect(render(<Button>Go</Button>).querySelector('button')?.className).toBe('wf-button');
  });

  it('has a decorative leading icon, so its name is its words', () => {
    const button = render(<Button icon="search">Search</Button>).querySelector('button');
    expect(button?.firstElementChild?.tagName.toLowerCase()).toBe('svg');
    expect(button?.firstElementChild?.getAttribute('aria-hidden')).toBe('true');
    expect(button?.textContent).toBe('Search');
  });

  it('can be focused and pressed', () => {
    const onClick = vi.fn();
    const button = render(<Button onClick={onClick}>Go</Button>).querySelector('button');
    button?.focus();
    expect(document.activeElement).toBe(button);
    act(() => button?.click());
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('is 48 px tall with the approved colours', () => {
    expect(rule(base, 'button:where(:not(.gm-style *))')).toContain(
      'min-height: var(--wf-button-height)',
    );
    expect(rule(base, '.wf-button--primary')).toContain('background: var(--wf-accent)');
    expect(rule(base, '.wf-button--primary')).toContain('color: var(--wf-surface)');
    expect(rule(base, '.wf-button--destructive')).toContain('color: var(--wf-danger)');
    expect(rule(base, '.wf-button--destructive')).toContain('border-color: var(--wf-danger)');
  });

  it('shows the focus ring on keyboard focus', () => {
    const focus = rule(base, ':focus-visible');
    expect(focus).toContain('outline: var(--wf-focus-width) solid var(--wf-accent)');
    expect(focus).toContain('outline-offset: var(--wf-focus-offset)');
    expect(css('styles/tokens.css')).toContain('--wf-focus-width: 2px;');
  });

  it('has no transition with reduced motion', () => {
    const reduced = base.slice(base.indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(reduced).toContain('transition: none !important');
    expect(reduced).toContain('animation: none !important');
  });
});

describe('IconButton', () => {
  it('is named by its label and its icon is hidden', () => {
    const button = render(<IconButton icon="close" label="Close" />).querySelector('button');
    expect(button?.getAttribute('aria-label')).toBe('Close');
    expect(button?.className).toContain('wf-icon-button');
    expect(button?.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(button?.textContent).toBe('');
  });

  it('is 44 px square', () => {
    const size = rule(base, '.wf-icon-button');
    expect(size).toContain('width: var(--wf-target)');
    expect(size).toContain('height: var(--wf-target)');
  });

  it('cannot be made without a label', () => {
    // @ts-expect-error The label is required.
    const missing = <IconButton icon="close" />;
    expect(missing).toBeTruthy();
  });
});
