// Whether the parts of a page stand clear of each other, at the sizes of window that every page is
// tested with.
import type { Page } from '@playwright/test';
import { standStill } from './steps.js';

export const WINDOWS = [
  [768, 600],
  [1024, 768],
  [1440, 810],
  [1920, 993],
] as const;
/** Google's logo and terms are in the lowest 40 px of the map. */
const FREE_PX = 40;

/**
 * What is wrong in one look at the page. The parts of one group must not touch each other, unless one
 * is inside of the other.
 */
export async function problems(page: Page, groups: readonly string[]): Promise<string[]> {
  await standStill(page);
  return page.evaluate(
    ({ free, groups }) => {
      const found: string[] = [];
      const boxes = (selector: string) =>
        [...document.querySelectorAll<HTMLElement>(selector)]
          .map((part) => ({ part, box: part.getBoundingClientRect() }))
          .filter(({ box }) => box.width > 0 && box.height > 0);
      const name = (part: HTMLElement) => `${part.className} "${part.textContent.slice(0, 30)}"`;
      const apart = (selector: string) => {
        const parts = boxes(selector);
        parts.forEach((a, i) =>
          parts.slice(i + 1).forEach((b) => {
            if (a.part.contains(b.part) || b.part.contains(a.part)) return;
            const across = Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left);
            const down = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
            if (across > 0.5 && down > 0.5) found.push(`${name(a.part)} and ${name(b.part)}`);
          }),
        );
      };
      groups.forEach(apart);
      const [card] = boxes('.wf-planning-card');
      const { scrollHeight, scrollWidth } = document.documentElement;
      if (scrollWidth > window.innerWidth) found.push('the page is wider than the window');
      if (window.innerWidth < 768) return found;
      if (scrollHeight > window.innerHeight) found.push('the page is taller than the window');
      if (!card || card.box.bottom > window.innerHeight - free)
        found.push('the card is over the bottom of the map');
      const body = document.querySelector('.wf-planning-body');
      if (body && body.scrollWidth > body.clientWidth) found.push('the card scrolls sideways');
      return found;
    },
    { free: FREE_PX, groups },
  );
}
