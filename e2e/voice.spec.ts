import { REQUESTS } from '../apps/server/e2e/model.js';
import { confirmations, expect, test, tripsOf } from './fixtures.js';
import {
  GAS,
  MALL,
  chooseStart,
  nextProposal,
  planHeading,
  progress,
  startTrip,
  trip,
} from './steps.js';
import { arrivalWords, deadlineOnCard, onTimeLine } from './times.js';
import type { Page } from '@playwright/test';

/** The browser of these tests has nobody to listen to: it hears these words at once. */
async function hearing(page: Page, words: string): Promise<void> {
  await page.addInitScript((said) => {
    class Speech {
      onstart: (() => void) | null = null;
      onresult: ((event: unknown) => void) | null = null;
      onend: (() => void) | null = null;
      start() {
        setTimeout(() => {
          this.onstart?.();
          const result = Object.assign([{ transcript: said }], { isFinal: true });
          this.onresult?.({ results: [result] });
          this.onend?.();
        });
      }
      stop() {}
      abort() {}
    }
    Object.assign(window, { SpeechRecognition: Speech, webkitSpeechRecognition: Speech });
  }, words);
}

declare global {
  interface Window {
    /** What the page said out loud, and what of it nothing has silenced yet. */
    spoken: { all: string[]; queue: string[] };
  }
}

/** A device with a voice of its own that never comes to the end of a sentence. */
async function speaking(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.spoken = { all: [], queue: [] };
    const voice = { name: 'Own', lang: 'en-US', localService: true, default: true };
    const value = {
      getVoices: () => [voice],
      speak: ({ text }: { text: string }) => {
        window.spoken.all.push(text);
        window.spoken.queue.push(text);
      },
      cancel: () => {
        window.spoken.queue = [];
      },
    };
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value });
    class Utterance {
      constructor(readonly text: string) {}
    }
    Object.assign(window, { SpeechSynthesisUtterance: Utterance });
  });
}
const spoken = (page: Page) => page.evaluate(() => window.spoken);

test('a spoken trip: the notice first, then the words in the field, and sent only by "Plan trip"', async ({
  page,
}) => {
  await hearing(page, REQUESTS.gas);
  let turns = 0;
  page.on('request', (request) => {
    if (request.url().endsWith('/ai/plan-turn')) turns += 1;
  });

  await page.goto('/');
  await chooseStart(page);
  const field = page.getByRole('textbox', { name: 'Describe your trip' });
  await page.getByRole('button', { name: 'Speak your trip' }).click();
  await expect(page.getByText('Wayfinder stores no audio.')).toBeVisible();
  await expect(field).toHaveValue('');

  await page.getByRole('button', { name: 'Use voice' }).click();
  await expect(field).toHaveValue(REQUESTS.gas);
  await expect(field).toBeFocused();
  expect(turns).toBe(0);

  await page.getByRole('button', { name: 'Plan trip' }).click();
  await expect(planHeading(page, MALL)).toBeVisible();
  expect(turns).toBe(1);
});

test('a spoken stop: asked by itself, answered out loud, and added only with a tap', async ({
  page,
  db,
  user,
}) => {
  await hearing(page, REQUESTS.addPharmacy);
  await speaking(page);
  await startTrip(page, REQUESTS.gasWithDeadline);
  const before = await tripsOf(db, await user());
  const deadline = before[0]?.deadlineAt;
  if (!deadline) throw new Error('the trip has no deadline');
  const confirmed = confirmations(page);
  const card = trip(page).getByRole('button', { name: 'Add this stop' });

  await trip(page).getByRole('button', { name: 'Add a stop' }).click();
  await trip(page).getByRole('button', { name: 'Speak your stop' }).click();
  await expect(trip(page).getByText('Wayfinder stores no audio.')).toBeVisible();
  const proposal = nextProposal(page);
  await trip(page).getByRole('button', { name: 'Use voice' }).click();

  // Nobody pressed "Find a stop".
  await expect(card).toBeVisible();
  const { asOfIso, arrivalAfterIso } = await proposal;
  const { all } = await spoken(page);
  expect(all[1]).toBe('Its name on Google is Barnacle Pharmacy.');
  expect(all[2]).toBe(`It would come after Gas station, before ${MALL}.`);
  const arrival = arrivalWords(arrivalAfterIso, asOfIso);
  expect(all[3]).toMatch(new RegExp(`^The new arrival is ${arrival}\\. \\d+ minutes? later\\.$`));
  expect(all[4]).toMatch(onTimeLine(deadlineOnCard(deadline, asOfIso)));
  expect(all.at(-1)).toBe('Nothing is added yet. Tap Add this stop.');

  // The microphone on the card: silent at once, the proposal is rejected, and a new one comes.
  const rejected = page.waitForResponse((response) => response.url().endsWith('/reject'));
  await trip(page).getByRole('button', { name: 'Ask for something else' }).click();
  expect((await rejected).status()).toBe(200);
  await expect.poll(async () => (await spoken(page)).all.length).toBe(2 * all.length);
  expect((await spoken(page)).queue).toHaveLength(all.length);
  await expect(card).toBeVisible();
  expect(confirmed).toEqual([]);
  expect(await tripsOf(db, await user())).toEqual(before);

  await card.click();
  await expect(progress(page)).toHaveText([
    new RegExp(`${GAS}, next$`),
    /Barnacle Pharmacy, upcoming$/,
    new RegExp(`${MALL}, upcoming$`),
  ]);
  await expect.poll(async () => (await spoken(page)).queue).toEqual(['Stop added.']);
  expect(confirmed).toHaveLength(1);
});
