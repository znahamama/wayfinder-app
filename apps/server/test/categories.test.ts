import { describe, expect, it } from 'vitest';
import { CATEGORIES, Category, matchesCategory } from '@wayfinder/shared';

describe('category registry', () => {
  it('maps every category to a text query and at least one allowed type', () => {
    expect(Object.keys(CATEGORIES).sort()).toEqual([...Category.options].sort());
    for (const category of Category.options) {
      expect(CATEGORIES[category].textQuery).not.toBe('');
      expect(CATEGORIES[category].allowedTypes.length).toBeGreaterThan(0);
    }
    expect(CATEGORIES.fuel.allowedTypes).toEqual(['gas_station']);
    expect(CATEGORIES.coffee.allowedTypes).toEqual(['coffee_shop', 'cafe']);
    expect(CATEGORIES.pharmacy.allowedTypes).toEqual(['pharmacy', 'drugstore']);
  });

  it('keeps only the gas station from a mixed result set', () => {
    const mixed = [
      { types: ['gas_station', 'point_of_interest'] },
      { types: ['car_wash'] },
      { types: ['convenience_store', 'store'] },
    ];
    expect(mixed.filter((p) => matchesCategory('fuel', p))).toEqual([mixed[0]]);
  });

  it('excludes a place with missing types and accepts a matching primaryType', () => {
    expect(matchesCategory('fuel', { types: null })).toBe(false);
    expect(matchesCategory('fuel', { types: [] })).toBe(false);
    expect(matchesCategory('fuel', { types: null, primaryType: 'gas_station' })).toBe(true);
  });
});
