// The tokens are the single source of colour: every required one exists, the text pairs meet
// WCAG AA, and nothing else in the styles or the primitives uses a raw colour.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { COLOR } from '../../src/ui/tokens';
import { css } from './helpers';

const tokens = css('styles/tokens.css');
const colour = (name: string): string => {
  const found = new RegExp(`--wf-${name}:\\s*(#[0-9a-f]{6})\\s*;`, 'i').exec(tokens);
  if (!found?.[1]) throw new Error(`No colour token --wf-${name}`);
  return found[1];
};

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

describe('design tokens', () => {
  it('has the approved colours', () => {
    expect({
      canvas: colour('canvas'),
      surface: colour('surface'),
      track: colour('track'),
      line: colour('line'),
      ink: colour('ink'),
      'ink-2': colour('ink-2'),
      placeholder: colour('placeholder'),
      accent: colour('accent'),
      'accent-soft': colour('accent-soft'),
      'accent-strong': colour('accent-strong'),
      warning: colour('warning'),
      'warning-bg': colour('warning-bg'),
      danger: colour('danger'),
      origin: colour('origin'),
      'segment-ink': colour('segment-ink'),
    }).toEqual({
      canvas: '#faf8f5',
      surface: '#ffffff',
      track: '#ece6dd',
      line: '#e7e1d8',
      ink: '#1d2125',
      'ink-2': '#5b626b',
      placeholder: '#6b727a',
      accent: '#0f766e',
      'accent-soft': '#e3f0ee',
      'accent-strong': '#0b544e',
      warning: '#9a5b07',
      'warning-bg': '#fbefdb',
      danger: '#a32d2d',
      origin: '#378add',
      'segment-ink': '#3f464e',
    });
  });

  it('has the same colours in tokens.ts as in tokens.css', () => {
    const inCss: Record<string, string> = {};
    for (const [, name = '', hex = ''] of tokens.matchAll(
      /--wf-([a-z0-9-]+):\s*(#[0-9a-f]{6})\s*;/gi,
    )) {
      inCss[name] = hex.toLowerCase();
    }
    expect(COLOR).toEqual(inCss);
  });

  it('has the radius, space, shadow and type tokens', () => {
    for (const name of [
      'radius-media: 12px',
      'radius-input: 12px',
      'radius-card: 16px',
      'radius-panel: 20px',
      'space-1: 4px',
      'space-2: 8px',
      'panel-padding: 20px',
      'panel-padding-mobile: 16px',
      'shadow-float: 0 4px 16px rgba(29, 33, 37, 0.1)',
      'button-height: 48px',
      'target: 44px',
      'type-title: 25px / 30px',
      'type-arrival: 28px / 34px',
      'type-card-title: 14px / 20px',
      'type-body: 13px / 20px',
      'type-meta: 12px / 18px',
      'type-small: 11px / 16px',
      'weight-regular: 400',
      'weight-medium: 500',
    ]) {
      expect(tokens).toContain(`--wf-${name};`);
    }
    // Mobile sizes
    for (const name of [
      'type-title: 22px / 28px',
      'type-arrival: 24px / 30px',
      'type-body: 14px / 21px',
    ]) {
      expect(tokens).toContain(`--wf-${name};`);
    }
  });

  it.each([
    ['ink', 'canvas'],
    ['ink', 'surface'],
    ['ink', 'track'],
    ['ink-2', 'canvas'],
    ['ink-2', 'surface'],
    ['ink-2', 'track'],
    ['placeholder', 'surface'],
    ['surface', 'accent'], // white text on the accent
    ['accent', 'canvas'],
    ['accent', 'surface'],
    ['warning', 'warning-bg'],
    ['danger', 'surface'],
    ['open', 'open-bg'], // the label of the hours
    ['soon', 'soon-bg'],
    ['closed', 'closed-bg'],
    ['ink-2', 'unknown-bg'],
    ['surface', 'ink'], // the simulated badges
    ['ink', 'accent-faint'], // the chosen plan
    ['ink-2', 'accent-faint'], // its "1.4 km away"
    ['segment-ink', 'soft-track'], // the tag of a plan
    ['accent-strong', 'accent-soft'], // "Best"
    ['accent-strong', 'surface'], // "See this plan"
    ['ink-2', 'soft-track'], // the mode that is not selected, and the trip on a phone
    ['segment-ink', 'canvas'], // the sentence on Start, on a phone
    ['surface', 'accent'], // "Plan trip"
  ])('%s on %s is at least 4.5:1', (text, background) => {
    expect(contrast(colour(text), colour(background))).toBeGreaterThanOrEqual(4.5);
  });

  // Without the halo, which only helps where a road or a label is behind the words.
  it.each([
    ['the land of our map', '#efede7'],
    ['the water of our map', '#cadbe0'],
    ["Google's water", '#8fdaee'],
    ["Google's green", '#d3f8e2'],
  ])('the title and the sentence on %s are at least 4.5:1', (_, background) => {
    for (const text of ['ink', 'segment-ink']) {
      expect(contrast(colour(text), background)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each([
    ['warning', 'warning-bg'], // the sign of "Late" and "At risk"
    ['placeholder', 'surface'], // the circle of a plan
    ['accent', 'accent-faint'], // the circle and the border of the chosen one
  ])('the %s mark on %s is at least 3:1', (mark, background) => {
    expect(contrast(colour(mark), colour(background))).toBeGreaterThanOrEqual(3);
  });

  it('gives every text input a border of at least 3:1 on what is around it', () => {
    expect(tokens).toContain('--wf-field-border: 1px solid var(--wf-placeholder);');
    const base = css('styles/base.css');
    expect(base.match(/border: var\(--wf-field-border\)/g)).toHaveLength(1);
    for (const line of ['placeholder', 'accent']) {
      for (const background of ['surface', 'canvas', 'accent-soft']) {
        expect(contrast(colour(line), colour(background))).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it('is the only place with a raw colour', () => {
    const hex = /#[0-9a-f]{3,8}\b/i;
    expect(css('styles.css')).not.toMatch(hex);
    for (const file of readdirSync('src/styles').filter((f) => f !== 'tokens.css')) {
      expect(css(`styles/${file}`), file).not.toMatch(hex);
    }
    // tokens.ts is the TypeScript copy of the tokens, kept in step by the test above.
    for (const file of readdirSync('src/ui').filter((f) => f !== 'tokens.ts')) {
      expect(readFileSync(`src/ui/${file}`, 'utf8'), file).not.toMatch(hex);
    }
  });

  it('uses only the weights 400 and 500', () => {
    const sheets = readdirSync('src/styles').filter((f) => f !== 'tokens.css');
    for (const sheet of [css('styles.css'), ...sheets.map((f) => css(`styles/${f}`))]) {
      expect(sheet).not.toMatch(/font-weight:(?!\s*var\()/);
      expect(sheet).not.toMatch(/font:\s*[6-9]00/);
    }
  });
});

describe('the favicon', () => {
  it('uses only the accent and the surface, as the tokens have them', () => {
    const svg = readFileSync(new URL('../../public/favicon.svg', import.meta.url), 'utf8');
    const used = new Set(svg.match(/#[0-9a-fA-F]{3,8}\b/g));
    expect(used).toEqual(new Set([COLOR.accent, COLOR.surface]));
  });
});
