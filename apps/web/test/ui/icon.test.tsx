// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { Category } from '@wayfinder/shared';
import { ICON_NAMES, Icon, categoryIcon } from '../../src/ui/Icon';
import { cleanup, render } from './helpers';

afterEach(cleanup);

describe('Icon', () => {
  it('has the whole set', () => {
    for (const name of [
      ...['search', 'sparkle', 'clock', 'car', 'fuel', 'coffee', 'pharmacy', 'grocery'],
      ...['restaurant', 'ev', 'parking', 'atm', 'check', 'dashed-circle', 'question'],
      ...['warning', 'more', 'close', 'chevron', 'locate', 'map-pin'],
    ]) {
      expect(ICON_NAMES).toContain(name);
    }
  });

  it('is hidden from assistive technology without a label', () => {
    const svg = render(<Icon name="search" />).querySelector('svg');
    expect(svg?.getAttribute('aria-hidden')).toBe('true');
    expect(svg?.getAttribute('role')).toBeNull();
    expect(svg?.getAttribute('aria-label')).toBeNull();
  });

  it('is an image with its label when labelled', () => {
    const svg = render(<Icon name="warning" label="At risk" />).querySelector('svg');
    expect(svg?.getAttribute('role')).toBe('img');
    expect(svg?.getAttribute('aria-label')).toBe('At risk');
    expect(svg?.getAttribute('aria-hidden')).toBeNull();
  });

  it.each([16, 20, 24] as const)('draws at %i px on a 24 px grid in the text colour', (size) => {
    const svg = render(<Icon name="clock" size={size} />).querySelector('svg');
    expect(svg?.getAttribute('width')).toBe(String(size));
    expect(svg?.getAttribute('height')).toBe(String(size));
    expect(svg?.getAttribute('viewBox')).toBe('0 0 24 24');
    expect(svg?.getAttribute('stroke')).toBe('currentColor');
    expect(svg?.getAttribute('stroke-width')).toBe('1.75');
    expect(svg?.getAttribute('stroke-linecap')).toBe('round');
    expect(svg?.getAttribute('stroke-linejoin')).toBe('round');
  });

  it('has an icon for every stop category and a map pin for anything else', () => {
    for (const category of Category.options) expect(categoryIcon(category)).not.toBe('map-pin');
    expect(categoryIcon('ev_charging')).toBe('ev');
    expect(categoryIcon('bakery')).toBe('map-pin');
    expect(categoryIcon(null)).toBe('map-pin');
  });
});
