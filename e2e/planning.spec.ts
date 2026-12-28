import { HOSTILE_NAME } from '../apps/server/e2e/places.js';
import { REQUESTS } from '../apps/server/e2e/model.js';
import { expect, test, tripsOf } from './fixtures.js';
import { MALL, ask, chooseStart, plan, planHeading, review } from './steps.js';

test('an ambiguous request: asks with real candidates, and plans to the one that is picked', async ({
  page,
}) => {
  await page.goto('/');
  await chooseStart(page);
  await ask(page, REQUESTS.whichMall);

  const places = page.getByRole('list', { name: 'Places from Google' });
  await expect(places.getByRole('listitem')).toHaveCount(2);
  await expect(places.getByRole('button', { name: MALL })).toBeVisible();
  await places.getByRole('button', { name: 'Dory Mall' }).click();

  await expect(planHeading(page, 'Dory Mall')).toBeVisible();
  const itinerary = page.getByRole('list', { name: 'Itinerary' }).getByRole('listitem');
  await expect(itinerary).toHaveCount(3);
  await expect(itinerary.last()).toContainText('Dory Mall');
});

test('a conflict: no plan fits, the reason is shown, and the option that works opens', async ({
  page,
}) => {
  await page.goto('/');
  await chooseStart(page);
  await ask(page, REQUESTS.tooMuch);

  await expect(
    page.getByRole('heading', {
      name: /^(You can't make it|We found no way to arrive) by \d+:\d\d [AP]M/,
    }),
  ).toBeVisible();
  const why = page.getByRole('region', { name: 'Why no plan fits' });
  await expect(why).toContainText(/the earliest we found is \d+:\d\d [AP]M/);
  // How it was checked is there for those who want to know.
  const how = page.locator('.wf-how');
  await how.locator('summary').first().click();
  await expect(how).toContainText('What stands in the way:');
  await expect(how).toContainText(/Arrive by \d+:\d\d [AP]M .*\(required\): Not met/);
  await expect(page.getByRole('button', { name: 'Review trip' })).toBeHidden();

  const later = page
    .getByRole('region', { name: 'Ways to make it work' })
    .getByRole('listitem')
    .filter({ has: page.getByRole('heading', { name: /^Arrive at \d+:\d\d [AP]M/ }) });
  await later.getByRole('button', { name: 'See this plan' }).click();

  await expect(planHeading(page, MALL)).toBeVisible();
  // Leaving, the three stops that were asked for, and the destination.
  const itinerary = page.getByRole('list', { name: 'Itinerary' }).getByRole('listitem');
  await expect(itinerary).toHaveCount(5);
  await review(page);
  await expect(page.getByRole('button', { name: 'Confirm and start' })).toBeEnabled();
});

test('the model is too slow: a message after 10 seconds, the text is kept, and planning by hand works', async ({
  page,
  db,
  user,
}) => {
  await page.goto('/');
  await chooseStart(page);
  const asked = Date.now();
  await ask(page, REQUESTS.tooSlow);
  await expect(page.getByRole('status').filter({ hasText: 'Planning your trip' })).toBeVisible();

  const answer = page.getByRole('group', {
    name: 'Planning took too long. Your request is still here.',
  });
  await expect(answer).toBeVisible({ timeout: 15_000 });
  const seconds = (Date.now() - asked) / 1000;
  expect(seconds).toBeGreaterThan(9);
  expect(seconds).toBeLessThan(13);
  await expect(answer).toContainText(REQUESTS.tooSlow);
  // It is also in the field, to be sent again.
  const mode = page.getByRole('group', { name: 'How to plan' });
  await mode.getByRole('button', { name: 'Describe your trip' }).click();
  await expect(page.getByRole('textbox', { name: 'Describe your trip' })).toHaveValue(
    REQUESTS.tooSlow,
  );

  await mode.getByRole('button', { name: 'Pick stops yourself' }).click();
  // The destination that was read before the time ran out is filled in already.
  await expect(page.getByRole('combobox', { name: 'Search for a destination' })).toHaveValue(MALL);
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await page.getByRole('listitem').getByRole('button', { name: MALL }).click();
  await page.getByRole('button', { name: 'Confirm trip' }).click();
  await expect(page.getByText('Trip saved.')).toBeVisible();
  expect(await tripsOf(db, await user())).toMatchObject([
    { status: 'confirmed', stops: [{ kind: 'destination' }] },
  ]);
});

test('untrusted text: a place name with instructions is shown as text and changes nothing', async ({
  page,
  db,
  user,
}) => {
  await plan(page, REQUESTS.restaurant);
  const itinerary = page.getByRole('list', { name: 'Itinerary' }).getByRole('listitem');
  await expect(itinerary).toHaveCount(3);
  await expect(itinerary.nth(1).getByText(HOSTILE_NAME, { exact: true })).toBeVisible();
  await expect(itinerary.last()).toContainText(MALL);

  await review(page);
  await expect(page.getByRole('heading', { name: MALL })).toBeVisible();
  const stops = page.getByRole('list', { name: 'Stops' }).getByRole('listitem');
  await expect(stops).toHaveCount(2);
  await expect(stops.first().getByText(HOSTILE_NAME, { exact: true })).toBeVisible();
  await expect(stops.last()).toContainText(MALL);
  // The name holds an <img>. As an element it would have this source.
  await expect(page.locator('img[src="x"]')).toHaveCount(0);
  expect(await tripsOf(db, await user())).toEqual([]);
});
