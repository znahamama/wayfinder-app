// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Card } from '../../src/ui/Card';
import { cleanup, css, render, rule } from './helpers';

afterEach(cleanup);

describe('Card', () => {
  it('is a plain surface by default', () => {
    const card = render(<Card>Plan</Card>).firstElementChild;
    expect(card?.tagName.toLowerCase()).toBe('div');
    expect(card?.className).toBe('wf-card');
    expect(card?.getAttribute('tabindex')).toBeNull();
  });

  it('is a button when interactive, and takes focus', () => {
    const onClick = vi.fn();
    const card = render(<Card onClick={onClick}>Plan</Card>).querySelector('button');
    expect(card?.className).toBe('wf-card wf-card--interactive');
    expect(card?.type).toBe('button');
    card?.focus();
    expect(document.activeElement).toBe(card);
    act(() => card?.click());
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('has a hairline border, radius 16 and 12 px padding', () => {
    const card = rule(css('styles/base.css'), '.wf-card');
    expect(card).toContain('border: var(--wf-border)');
    expect(card).toContain('border-radius: var(--wf-radius-card)');
    expect(card).toContain('padding: var(--wf-space-3)');
  });
});
