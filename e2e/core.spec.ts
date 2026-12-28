import { positionOf } from '../apps/server/e2e/places.js';
import { REQUESTS } from '../apps/server/e2e/model.js';
import { confirmations, expect, test, tripsOf } from './fixtures.js';
import { GAS, MALL, START, drive, moveTo, plan, progress, review, trip } from './steps.js';

test('plans with a stop, confirms, drives, arrives, finishes and finds the trip in the history', async ({
  page,
  context,
  db,
  user,
}) => {
  await context.grantPermissions(['geolocation']);
  await moveTo(page, positionOf(START));
  const confirmed = confirmations(page);

  await plan(page, REQUESTS.gas);
  const itinerary = page.getByRole('list', { name: 'Itinerary' }).getByRole('listitem');
  await expect(itinerary).toHaveText([/Leave now/, new RegExp(GAS), new RegExp(MALL)]);

  // Nothing is saved before the user confirms: not on this page, not in the database.
  await review(page);
  await expect(page.getByRole('button', { name: 'Confirm and start' })).toBeEnabled();
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await expect(page.getByText('No saved trips.')).toBeVisible();
  await page.getByRole('button', { name: 'Back to planning' }).click();
  expect(confirmed).toEqual([]);
  expect(await tripsOf(db, await user())).toEqual([]);

  await page.getByRole('button', { name: 'Confirm and start' }).click();
  await expect(trip(page).getByRole('heading', { name: GAS })).toBeVisible();
  expect(confirmed).toHaveLength(1);
  expect(await tripsOf(db, await user())).toMatchObject([
    { status: 'active', stops: [{ kind: 'stop', category: 'fuel' }, { kind: 'destination' }] },
  ]);
  await expect(progress(page)).toHaveText([/, next$/, /, upcoming$/]);

  await drive(page, positionOf(GAS));
  await expect(trip(page).getByRole('heading', { name: `Arrived at ${GAS}` })).toBeVisible();
  await expect(trip(page).getByText('Detected from your location')).toBeVisible();
  await trip(page)
    .getByRole('button', { name: `Continue to ${MALL}` })
    .click();
  await expect(trip(page).getByRole('heading', { name: MALL })).toBeVisible();
  await expect(progress(page)).toHaveText([/, done$/, /, next$/]);

  await drive(page, positionOf(MALL));
  await expect(trip(page).getByRole('heading', { name: `Arrived at ${MALL}` })).toBeVisible();
  await trip(page).getByRole('button', { name: 'Finish trip' }).click();
  await expect(
    trip(page).getByRole('heading', { name: new RegExp(`You made it to .*${MALL}`) }),
  ).toBeVisible();

  await trip(page).getByRole('button', { name: 'See your trips' }).click();
  const saved = page.getByRole('button', { name: MALL });
  await expect(saved).toHaveCount(1);
  await expect(saved).toHaveAccessibleName(/1 stop on the way, Saved .*, Completed/);
  await saved.click();
  await expect(page.getByText('Status: Completed')).toBeVisible();
  await expect(page.getByText(`From: ${START}`)).toBeVisible();
});
