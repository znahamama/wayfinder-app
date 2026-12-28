import { JAM, positionOf } from '../apps/server/e2e/places.js';
import { REQUESTS } from '../apps/server/e2e/model.js';
import type { LatLng } from '../apps/server/src/maps/types.js';
import { expect, test, tripsOf } from './fixtures.js';
import { GAS, MALL, START, drive, nextProposal, progress, startTrip, trip } from './steps.js';
import { arrivalWords, deadlineOnCard, deadlineOnTrip, onTimeLine } from './times.js';
import type { TripChange } from '@wayfinder/shared';
import type { Page } from '@playwright/test';

const PHARMACY = 'Barnacle Pharmacy';

async function proposePharmacy(page: Page): Promise<TripChange> {
  await trip(page).getByRole('button', { name: 'Add a stop' }).click();
  await trip(page)
    .getByRole('textbox', { name: 'Which stop, and where?' })
    .fill(REQUESTS.addPharmacy);
  const proposal = nextProposal(page);
  await trip(page).getByRole('button', { name: 'Find a stop' }).click();
  await expect(trip(page).getByRole('heading', { name: PHARMACY })).toBeVisible();
  return proposal;
}

/** Opens "Details" of the card on which something is decided. Its figures are there. */
const details = (page: Page, card: '.wf-add-stop' | '.wf-closure-card') =>
  page.locator(`${card} summary`).click();

/** The value beside a label on the card, such as "4:12 PM NT", or "Sun 12:12 AM NT" after midnight. */
const figure = (page: Page, label: string) =>
  trip(page).getByRole('term').filter({ hasText: label }).locator('xpath=following-sibling::dd');

test('adds a stop on the way: shows both arrivals and the deadline, and changes the trip only when confirmed', async ({
  page,
  db,
  user,
}) => {
  const began = new Date();
  await startTrip(page, REQUESTS.gasWithDeadline);
  const [before] = await tripsOf(db, await user());
  const deadline = before?.deadlineAt;
  if (!deadline) throw new Error('the trip has no deadline');

  const onTime = trip(page).getByText(/^On time: arrive by /);
  // One wording, except when midnight comes during this test: then the page may still have the first.
  const onTrip = () =>
    onTimeLine(...[began, new Date()].map((now) => deadlineOnTrip(deadline, now)));
  await expect(onTime).toHaveText([onTrip()]);

  const { asOfIso, arrivalBeforeIso, arrivalAfterIso } = await proposePharmacy(page);
  await expect(trip(page).getByText('Not added yet: Pharmacy')).toBeVisible();
  // What it costs is in view at once, in the words of the clock at the place.
  const clock = arrivalWords(arrivalAfterIso, asOfIso).replace(/ NT$/, '');
  await expect(trip(page).getByText(/^This stop adds /)).toHaveText(
    new RegExp(`^This stop adds .+\\. You arrive (at )?${clock}, still on time`),
  );
  await expect(trip(page).getByText('Hours not known')).toBeVisible();
  await expect(figure(page, 'Final arrival now')).toBeHidden();
  await details(page, '.wf-add-stop');
  await expect(figure(page, 'Final arrival now')).toHaveText(
    arrivalWords(arrivalBeforeIso, asOfIso),
  );
  await expect(figure(page, 'With this stop')).toHaveText(arrivalWords(arrivalAfterIso, asOfIso));
  await expect(figure(page, 'Difference')).toHaveText(/^\d+ min later$/);
  const [now, later] = [
    await figure(page, 'Final arrival now').innerText(),
    await figure(page, 'With this stop').innerText(),
  ];
  expect(later).not.toBe(now);
  // The deadline of the trip, and on the card whether it is still met with the stop.
  await expect(onTime).toHaveText([onTrip(), onTimeLine(deadlineOnCard(deadline, asOfIso))]);
  expect(await tripsOf(db, await user())).toMatchObject([{ revision: before?.revision }]);

  await trip(page).getByRole('button', { name: 'Add this stop' }).click();
  await expect(progress(page)).toHaveText([
    new RegExp(`${GAS}, next$`),
    new RegExp(`${PHARMACY}, upcoming$`),
    new RegExp(`${MALL}, upcoming$`),
  ]);
  const [after] = await tripsOf(db, await user());
  expect(after?.stops.map(({ category }) => category)).toEqual(['fuel', 'pharmacy', null]);
  expect(after?.deadlineAt).toEqual(before?.deadlineAt);
});

test('a jam before confirming: adds nothing, shows the new arrival, and asks again', async ({
  page,
  db,
  user,
}) => {
  await startTrip(page, REQUESTS.gasWithDeadline);
  const before = await tripsOf(db, await user());
  await proposePharmacy(page);
  await details(page, '.wf-add-stop');
  const first = await figure(page, 'With this stop').innerText();
  await drive(page, JAM);

  const add = trip(page).getByRole('button', { name: 'Add this stop' });
  await add.click();
  await expect(trip(page).getByText('Not added yet: this has changed.')).toBeVisible();
  await expect(trip(page).getByText(/^\d+ min late for /)).toBeVisible();
  // It is another card, with its "Details" closed.
  await details(page, '.wf-add-stop');
  const told = trip(page).getByText(/^Not added yet: with this stop you would now miss/);
  await expect(told).toBeVisible();
  const second = await figure(page, 'With this stop').innerText();
  expect(second).not.toBe(first);
  await expect(told).toHaveText(
    `Not added yet: with this stop you would now miss your deadline. When you asked, the arrival was ${first}. Now it is ${second}.`,
  );
  await expect(trip(page).getByText(/^This place does not keep your deadline/)).toBeVisible();
  const [same] = await tripsOf(db, await user());
  expect(same).toMatchObject({ revision: before[0]?.revision });
  expect(same?.stops).toHaveLength(2);

  // The user wants it all the same, and has now seen what it costs.
  await add.click();
  await expect(progress(page)).toHaveCount(3);
  const [after] = await tripsOf(db, await user());
  expect(after?.stops.map(({ category }) => category)).toEqual(['fuel', 'pharmacy', null]);
});

test('"Keep my trip" changes nothing', async ({ page, db, user }) => {
  await startTrip(page, REQUESTS.gasWithDeadline);
  const before = await tripsOf(db, await user());
  await proposePharmacy(page);

  // Whichever decision reaches the server, the check comes after it.
  const decided = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && /\/(reject|confirm)$/.test(response.url()),
  );
  await trip(page).getByRole('button', { name: 'Keep my trip' }).click();
  await decided;
  await expect(trip(page).getByRole('button', { name: 'Add a stop' })).toBeVisible();

  expect(await tripsOf(db, await user())).toEqual(before);
  // The next answer of the server still has the same trip.
  const view = await drive(page, between(positionOf(START), positionOf(GAS), 0.2, 0));
  expect(view).toMatchObject({ stopCount: 2, routeRevision: 1, nextStop: { name: GAS } });
  await expect(progress(page)).toHaveText([
    new RegExp(`${GAS}, next$`),
    new RegExp(`${MALL}, upcoming$`),
  ]);
});

test('arriving before confirming: says that nothing was added, and keeps the words', async ({
  page,
  db,
  user,
}) => {
  await startTrip(page, REQUESTS.gasWithDeadline);
  await proposePharmacy(page);
  await drive(page, positionOf(GAS));
  await expect(trip(page).getByRole('heading', { name: `Arrived at ${GAS}` })).toBeVisible();
  const missed = 'Not added: you arrived first. Your trip has not changed.';
  await expect(trip(page).getByText(missed)).toBeVisible();
  await expect(trip(page).getByRole('button', { name: 'Add this stop' })).toBeHidden();

  await trip(page)
    .getByRole('button', { name: `Continue to ${MALL}` })
    .click();
  await expect(trip(page).getByRole('textbox', { name: 'Which stop, and where?' })).toHaveValue(
    REQUESTS.addPharmacy,
  );
  await expect(trip(page).getByText(missed)).toBeVisible();
  const [saved] = await tripsOf(db, await user());
  expect(saved?.stops.map(({ category }) => category)).toEqual(['fuel', null]);
});

test('after a reload: the progress list has the names again, also with an added stop', async ({
  page,
}) => {
  await startTrip(page, REQUESTS.gasWithDeadline);
  await proposePharmacy(page);
  await trip(page).getByRole('button', { name: 'Add this stop' }).click();
  const names = [
    new RegExp(`${GAS}, next$`),
    new RegExp(`${PHARMACY}, upcoming$`),
    new RegExp(`${MALL}, upcoming$`),
  ];
  await expect(progress(page)).toHaveText(names);

  await page.reload();
  await expect(progress(page)).toHaveText(names);
});

/** A part of the way from `a` to `b`, moved to the side by `offsetM` meters. */
function between(a: LatLng, b: LatLng, part: number, offsetM: number): LatLng {
  const shrink = Math.cos((a.lat * Math.PI) / 180);
  const [dx, dy] = [(b.lng - a.lng) * shrink, b.lat - a.lat];
  const length = Math.hypot(dx, dy);
  const degrees = offsetM / 111_195;
  return {
    lat: a.lat + dy * part + (dx / length) * degrees,
    lng: a.lng + (b.lng - a.lng) * part - ((dy / length) * degrees) / shrink,
  };
}

test('off the route: the third position away from it brings a new route to the same stops', async ({
  page,
}) => {
  await startTrip(page, REQUESTS.gas);
  const beside = (part: number) => between(positionOf(START), positionOf(GAS), part, 150);
  const ready = trip(page).getByText('New route ready');

  for (const part of [0.3, 0.35]) {
    expect(await drive(page, beside(part))).toMatchObject({ offRoute: false, routeRevision: 1 });
    await expect(ready).toBeHidden();
  }
  const newRoute = page.waitForResponse((response) => response.url().endsWith('/navigation'));
  expect(await drive(page, beside(0.4))).toMatchObject({ offRoute: true });
  await expect(ready).toBeVisible();
  expect(await (await newRoute).json()).toMatchObject({ routeRevision: 2, stopsLeft: 2 });

  await expect(trip(page).getByRole('heading', { name: GAS })).toBeVisible();
  await expect(progress(page)).toHaveText([
    new RegExp(`${GAS}, next$`),
    new RegExp(`${MALL}, upcoming$`),
  ]);
});

test('a closed road ahead: shows a way round by itself, and drives it only when the user takes it', async ({
  page,
  db,
  user,
}) => {
  await startTrip(page, REQUESTS.gasWithDeadline);
  const [before] = await tripsOf(db, await user());
  const card = trip(page).getByRole('heading', { name: /^Road closed (in|just ahead)/ });
  await expect(card).toHaveCount(0);

  // The control for this is in development builds only, and this is a production build.
  const path = `/api/v1/trips/${before?.id ?? ''}/simulated-closure`;
  const origin = new URL(page.url()).origin;
  const placed = await page.request.post(path, {
    headers: { Origin: origin },
    data: { aheadM: 600, notice: 'Bridge work <b>today</b>' },
  });
  expect(placed.status()).toBe(200);
  const from = positionOf(START);
  const to = positionOf(GAS);
  const along = (part: number): LatLng => ({
    lat: from.lat + (to.lat - from.lat) * part,
    lng: from.lng + (to.lng - from.lng) * part,
  });
  await drive(page, along(0.02));

  await expect(card).toBeVisible();
  await expect(trip(page).getByText('Simulated for testing, not real')).toBeVisible();
  await expect(trip(page).getByText(/^The way round (takes|is) .+ You arrive /)).toBeVisible();
  await expect(trip(page).getByText('Times if the road were open')).toBeVisible();
  await details(page, '.wf-closure-card');
  await expect(
    trip(page).getByText('This closure was made for testing. It is not real.'),
  ).toBeVisible();
  await expect(trip(page).getByText('Bridge work <b>today</b>')).toBeVisible();
  await expect(figure(page, 'With the way round')).toHaveText(/\d+:\d\d [AP]M NT$/);
  expect(await tripsOf(db, await user())).toMatchObject([{ routeRevision: before?.routeRevision }]);

  await trip(page).getByRole('button', { name: 'Take the way round' }).click();
  await expect(card).toHaveCount(0);
  await expect(trip(page).getByText('New route: it goes round the closed part')).toBeVisible();
  await expect(trip(page).getByText('New route ready')).toHaveCount(0);
  await expect(trip(page).getByText('if the road were open')).toHaveCount(0);
  const [after] = await tripsOf(db, await user());
  expect(after?.routeRevision).toBe((before?.routeRevision ?? 0) + 1);
  expect(after?.revision).toBe(before?.revision);
  expect(after?.stops).toEqual(before?.stops);
});
