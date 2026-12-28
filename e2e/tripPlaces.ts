// What is wrong with the places of a trip on the screen: what covers what, what is cut off, what is too
// small to be pressed, and where the car stands.
import { standStill } from './steps.js';
import type { Page } from '@playwright/test';

/** Everything that is wrong with the places in one look at the page. */
export async function problems(page: Page, { follows }: { follows: boolean }): Promise<string[]> {
  await standStill(page);
  return page.evaluate((follows) => {
    const found: string[] = [];
    const phone = innerWidth < 768;
    const seen = (selector: string) =>
      [...document.querySelectorAll<HTMLElement>(selector)]
        .filter((part) => part.checkVisibility({ visibilityProperty: true }))
        .map((part) => ({ part, box: part.getBoundingClientRect() }))
        .filter(({ box }) => box.width > 0 && box.height > 0);
    const over = (a: DOMRect, b: DOMRect) =>
      Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 &&
      Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;

    const parts = Object.entries({
      wordmark: '.wf-panel-header > :first-child',
      links: '.wf-panel-links',
      card: '.wf-trip-now',
      messages: '.wf-trip-messages',
      window: '.wf-trip-window',
      bar: '.wf-trip-bar',
      calm: '.wf-trip-calm',
      simulator: '.wf-sim',
      camera: '.wf-camera-button',
      logo: '[data-google=logo]',
      terms: '[data-google=terms]',
      zoom: '[data-google=button]',
    }).flatMap(([name, selector]) => seen(selector).map(({ box }) => ({ name, box })));
    parts.forEach((a, i) =>
      parts.slice(i + 1).forEach((b) => {
        if (over(a.box, b.box)) found.push(`${a.name} over ${b.name}`);
      }),
    );
    // The menu belongs to the bar, and it may be over the map. On a phone that ends above it.
    const [menu] = seen('.wf-menu');
    for (const { name, box } of menu ? parts : []) {
      if ((phone ? /bar/ : /bar|camera|zoom/).test(name)) continue;
      if (menu && over(menu.box, box)) found.push(`menu over ${name}`);
    }
    // Google's logo and terms are always seen.
    const google = parts.filter(({ name }) => /logo|terms/.test(name));
    if (google.length !== 2) found.push('no logo or no terms');
    for (const { name, box } of google) {
      const [middle, inset] = [box.y + box.height / 2, 3];
      for (const x of [box.left + inset, box.x + box.width / 2, box.right - inset]) {
        if (!document.elementFromPoint(x, middle)?.closest('.map-area')) {
          found.push(`${name} is covered`);
          break;
        }
      }
    }
    for (const { part } of seen(
      '.wf-trip-progress-label, .wf-trip-progress-ends, .wf-trip-left, .wf-trip-due > *',
    )) {
      const line = part.closest('.wf-trip-bar')!.getBoundingClientRect();
      const { left, right } = part.getBoundingClientRect();
      if (left < line.left + 8 || right > line.right - 8)
        found.push(`"${part.textContent}" sticks out`);
    }
    // Nothing in the bar is over something else in it, and no figure is cut off.
    const inBar = seen(
      '.wf-trip-minutes, .wf-trip-beside, .wf-trip-due > *, .wf-trip-arrive, .wf-trip-progress, .wf-trip-actions .wf-button, .wf-trip-actions .wf-icon-button',
    );
    inBar.forEach((a, i) =>
      inBar.slice(i + 1).forEach((b) => {
        if (over(a.box, b.box)) found.push(`"${a.part.textContent}" over "${b.part.textContent}"`);
      }),
    );
    for (const { part } of seen('.wf-trip-minutes, .wf-trip-beside, .wf-trip-due .wf-chip')) {
      if (part.scrollWidth > part.clientWidth + 1) found.push(`"${part.textContent}" is cut off`);
    }
    for (const { name, box } of parts) {
      const inside =
        box.left >= -0.5 &&
        box.top >= -0.5 &&
        box.right <= innerWidth + 0.5 &&
        box.bottom <= innerHeight + 0.5;
      if (!inside) found.push(`${name} is not in the window`);
    }
    const page = document.documentElement;
    if (page.scrollHeight > innerHeight) found.push('the page is taller than the window');
    if (page.scrollWidth > innerWidth) found.push('the page is wider than the window');
    const [map] = seen('.map-area');
    if (map && map.box.width !== innerWidth) found.push('the map is not as wide as the window');
    if (map && !phone && map.box.height !== innerHeight) found.push('the map is not as high');

    // What decides is always in view, and large enough to be pressed in a car.
    const cards = seen('.wf-trip-now').length + seen('.wf-trip-calm').length;
    if (cards !== 1) found.push(`${cards} cards`);
    const press =
      '.wf-trip-bar button, .wf-trip-now > button, .wf-trip-decide > button, .wf-camera-button';
    for (const { part, box } of seen(press)) {
      const middle = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      const words = part.textContent || part.getAttribute('aria-label');
      if (!menu && (!middle || !part.contains(middle))) found.push(`"${words}" is covered`);
      if (box.height < 48 || box.width < 48) found.push(`"${words}" is smaller than 48 px`);
    }
    for (const { part } of seen('.wf-trip-scroll, .wf-trip-bar, .wf-trip-now, .wf-trip-messages')) {
      if (part.scrollWidth > part.clientWidth + 1) found.push(`${part.className} is too wide`);
    }

    // The car: clear of everything, and in the lower third of the free part while it is followed.
    const [car] = seen('.wf-pin-arrow, .wf-pin--position');
    const [bar] = parts.filter(({ name }) => name === 'bar');
    if (bar && !car) found.push('no car');
    if (bar && car) {
      for (const { name, box } of parts) if (over(car.box, box)) found.push(`${name} over the car`);
      const above = parts.filter(({ name }) => name === 'card' || name === 'messages');
      const top = Math.max(...above.map(({ box }) => box.bottom));
      // On a phone the map ends above the sheet, the menu and the open simulator: they have the whole
      // width. Folded, the simulator is only its name on the map.
      const wide = [...parts, ...(menu ? [{ name: 'menu', box: menu.box }] : [])].filter(
        ({ name, box }) => /window|menu|simulator/.test(name) && box.width >= innerWidth - 1,
      );
      const bottom = Math.min(bar.box.top, ...(phone ? wide.map(({ box }) => box.top) : []));
      const y = car.box.y + car.box.height / 2;
      if (y < top || y > bottom) found.push('the car is not in the free part');
      if (follows && y < top + (bottom - top) * 0.66)
        found.push('the car is not in the lower third');
      if (follows && Math.abs(car.box.x + car.box.width / 2 - innerWidth / 2) > 2)
        found.push('the car is not in the middle');
    }
    return found;
  }, follows);
}
