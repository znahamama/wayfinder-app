// The screen while a trip is planned, with a server that holds each step back for a moment. The page
// itself is watched, frame by frame: what it shows when, and whether anything ever overlaps. There
// is no real map here, so what is drawn on it is tested in apps/web/test.
import { REQUESTS } from '../apps/server/e2e/model.js';
import { expect, test } from './fixtures.js';
import { ask, chooseStart, planHeading } from './steps.js';
import type { Page } from '@playwright/test';

const LOOKOUT = 'Lupin Lookout';
/** From the last line to the plan. Far less than any animation, and enough for a busy computer. */
const SHORTLY_MS = 400;

interface Watched {
  /** Every state of the rows, each once. */
  rows: string[];
  problems: string[];
  frames: number;
  /** When the last line came, and when the first frame after the planning screen was drawn. */
  answeredAt: number;
  openedAt: number;
  requests: number;
}
declare global {
  interface Window {
    watched: Watched;
  }
}

/** Runs in the page, before the app. */
function watch(): void {
  const watched: Watched = {
    rows: [],
    problems: [],
    frames: 0,
    answeredAt: 0,
    openedAt: 0,
    requests: 0,
  };
  window.watched = watched;

  const send = window.fetch.bind(window);
  window.fetch = async (...call) => {
    const response = await send(...call);
    if (typeof call[0] === 'string' && call[0].endsWith('/ai/plan-turn')) {
      watched.requests += 1;
      void readCopy(response.clone());
    }
    return response;
  };
  async function readCopy({ body }: Response): Promise<void> {
    const reader = body?.pipeThrough(new TextDecoderStream()).getReader();
    let told = '';
    while (reader) {
      const { done, value = '' } = await reader.read();
      told += value;
      if (told.includes('"type":"answer"')) watched.answeredAt ||= performance.now();
      if (done) return;
    }
  }

  const PARTS = [
    '.wf-top-bar',
    '.wf-understood li',
    '.wf-planning-now',
    '.wf-planning-title',
    '.wf-planning-row',
    '.wf-planning-blocks',
    '.wf-planning-body > button',
  ];
  const seen = (selector: string) =>
    [...document.querySelectorAll<HTMLElement>(selector)].flatMap((element) => {
      const { left, right, top, bottom } = element.getBoundingClientRect();
      if (right <= left || bottom <= top) return [];
      return [{ name: `${selector} "${element.textContent}"`, left, right, top, bottom }];
    });
  type Box = ReturnType<typeof seen>[number];
  /** Half a pixel is rounding. */
  const overlap = (a: Box, b: Box) =>
    a.left < b.right - 0.5 &&
    b.left < a.right - 0.5 &&
    a.top < b.bottom - 0.5 &&
    b.top < a.bottom - 0.5;
  const found = (problem: string) => {
    if (!watched.problems.includes(problem)) watched.problems.push(problem);
  };

  function look(): void {
    requestAnimationFrame(look);
    // The card stays for the plans. Its rows are there only while planning.
    const [card] = seen('.wf-planning-card:has(.wf-planning-row)');
    if (!card) {
      if (watched.frames > 0) watched.openedAt ||= performance.now();
      return;
    }
    watched.frames += 1;
    const rows = [...document.querySelectorAll('.wf-planning-row')].map((row) => {
      const state = /wf-planning-row--(\w+)/.exec(row.className)?.[1] ?? '';
      const copy = row.cloneNode(true) as Element;
      copy.querySelector('.wf-sr-only')?.remove();
      return `${state}: ${copy.textContent.replace(/\s+/g, ' ').trim()}`;
    });
    const state = rows.join(' | ');
    if (watched.rows.at(-1) !== state) watched.rows.push(state);

    const wide = window.innerWidth >= 768;
    const inCard = PARTS.slice(2).flatMap(seen);
    const parts = [
      ...PARTS.flatMap(seen),
      ...seen('.wf-shell-header, .wf-panel-links button, .wf-wordmark'),
      ...(wide ? [] : seen('.wf-shell-map')),
    ];
    parts.forEach((a, i) =>
      parts.slice(i + 1).forEach((b) => {
        if (overlap(a, b)) found(`${a.name} and ${b.name} overlap`);
      }),
    );
    const page = document.documentElement;
    if (page.scrollWidth > window.innerWidth) found('the page is wider than the window');
    if (!wide) return;
    if (page.scrollHeight > window.innerHeight) found('the page is taller than the window');
    for (const part of [...seen('.wf-top-bar'), ...seen('.wf-understood li')]) {
      if (overlap(part, card)) found(`${part.name} is over the card`);
      if (part.right > window.innerWidth) found(`${part.name} leaves the window`);
    }
    for (const part of inCard) {
      if (part.bottom > card.bottom || part.right > card.right)
        found(`${part.name} leaves the card`);
    }
    // Google's logo and terms.
    if (card.bottom > window.innerHeight - 40) found('the card is over the bottom of the map');
  }
  requestAnimationFrame(look);
}

const watched = (page: Page) => page.evaluate(() => window.watched);

const DONE = ['done: Read your request', `done: Found ${LOOKOUT}`];
const CHECKING = /Checking every plan against \d+:\d\d [AP]M NT/;

test('each step shows before the plan, and the plan opens shortly after the last line', async ({
  page,
}) => {
  await page.addInitScript(watch);
  await page.goto('/');
  await chooseStart(page);
  await ask(page, REQUESTS.stepByStep);
  await expect(page.getByRole('heading', { name: 'Reading your request' })).toBeVisible();
  await expect(page.getByRole('list', { name: 'What was understood' })).toContainText(
    `To ${LOOKOUT}`,
  );
  await expect(planHeading(page, LOOKOUT)).toBeVisible();

  const { rows, problems, answeredAt, openedAt, requests } = await watched(page);
  expect(rows.map((state) => state.replace(CHECKING, 'Checking'))).toEqual(
    [
      [
        'doing: Reading your request',
        'waiting: Finding your destination',
        'waiting: Checking times',
      ],
      [
        DONE[0],
        'doing: Finding your destination',
        'waiting: Finding stops on the way',
        'waiting: Checking',
      ],
      [...DONE, 'doing: Finding stops on the way', 'waiting: Checking'],
      [...DONE, 'done: Found places for gas', 'waiting: Checking'],
      [...DONE, 'done: Found places for gas', 'doing: Checking'],
    ].map((state) => state.join(' | ')),
  );
  expect(answeredAt).toBeGreaterThan(0);
  expect(openedAt - answeredAt).toBeLessThan(SHORTLY_MS);
  expect(problems).toEqual([]);
  expect(requests).toBe(1);
});

for (const [width, height] of [
  [768, 600],
  [1024, 768],
  [1440, 810],
  [1920, 993],
  [390, 844],
] as const) {
  test(`nothing overlaps while a trip is planned at ${width} x ${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.addInitScript(watch);
    await page.goto('/');
    await chooseStart(page);
    await ask(page, REQUESTS.stepByStep);
    await expect(planHeading(page, LOOKOUT)).toBeVisible();
    const { rows, problems, frames } = await watched(page);
    expect(problems).toEqual([]);
    expect(rows).toHaveLength(5);
    expect(frames).toBeGreaterThan(5);
  });
}

test('several places show how many match, until the question comes', async ({ page }) => {
  await page.addInitScript(watch);
  await page.goto('/');
  await chooseStart(page);
  await ask(page, REQUESTS.whichMallSlowly);
  await expect(page.getByText('2 places match')).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Finding the best way', exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('list', { name: 'Places from Google' })).toBeVisible();
  expect((await watched(page)).problems).toEqual([]);
});

test('"Enter addresses instead" leaves at once, and no answer comes after it', async ({ page }) => {
  await page.goto('/');
  await chooseStart(page);
  await ask(page, REQUESTS.stepByStep);
  await expect(page.getByText(`Found ${LOOKOUT}`).first()).toBeAttached();
  await page.getByRole('button', { name: 'Enter addresses instead' }).click();
  await expect(page.getByRole('combobox', { name: 'Search for a destination' })).toBeVisible();
  // Longer than all that was still held back.
  await page.waitForTimeout(3000);
  await expect(planHeading(page, LOOKOUT)).toBeHidden();
});
