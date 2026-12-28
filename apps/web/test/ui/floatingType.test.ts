// The large texts from 768 px, and what makes room for them in a low window.
import { expect, it } from 'vitest';
import { css, rule } from './helpers';

const planning = css('styles/planning.css');
/** The rules inside the first block of this media query. */
const inside = (query: string) => planning.slice(planning.indexOf(query) + query.length);
const wide = inside('@media (min-width: 768px) {');

it.each(['.wf-screen-title', '.wf-screen-title--long', '.wf-screen-title--longest'])(
  'keeps the words apart where the letters are tight: %s',
  (text) => {
    const large = rule(wide, `.wf-planning-body ${text}`);
    expect(large).toContain('letter-spacing: var(--wf-tracking-');
    expect(large).toContain('word-spacing: var(--wf-word-space-big)');
  },
);

it('has the minutes as the one big text of a plan, in the accent, on every page', () => {
  const tokens = css('styles/tokens.css');
  const sizes = (name: string) =>
    [...tokens.matchAll(new RegExp(`--wf-type-${name}: (\\d+)px`, 'g'))].map(([, px]) =>
      Number(px),
    );
  const minutes = sizes('trip-time');
  expect(minutes).toHaveLength(3);
  expect(Math.min(...minutes)).toBeGreaterThan(50);
  for (const small of ['trip-title', 'trip-arrival', 'plan-time']) {
    expect(sizes(small), small).toHaveLength(1);
    expect(sizes(small)[0]! * 2.5, small).toBeLessThan(Math.min(...minutes));
  }
  // Plans and Review, and the route made by hand.
  const big = rule(planning, '.wf-numbers .wf-trip-time, .wf-route-time');
  expect(big).toContain('var(--wf-type-trip-time)');
  expect(big).toContain('color: var(--wf-accent)');
  // "17 min" stands closer together than the words of a title.
  expect(big).toContain('word-spacing: var(--wf-word-space-time)');
});
