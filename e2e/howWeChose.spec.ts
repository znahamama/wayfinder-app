import { REQUESTS } from '../apps/server/e2e/model.js';
import { expect, test } from './fixtures.js';
import { plan } from './steps.js';

test('"How we chose" opens in place, with the steps, their times and the counts', async ({
  page,
}) => {
  await plan(page, REQUESTS.gas);

  const how = page.locator('details.wf-how');
  const steps = how.getByRole('list', { name: 'Planning steps' }).getByRole('listitem');
  await expect(steps.first()).toBeHidden();
  await how.getByText('How we chose', { exact: true }).click();
  await expect(steps).toHaveText([
    /^Read your request/,
    /^Found your destination/,
    /^Compared plans on real routes/,
  ]);
  await expect(how.getByText(/^\d+ plans? compared, .*1 chosen\.$/)).toBeInViewport({ ratio: 1 });
  await expect(how.getByText(/^\d+\.\d s in total, \d AI calls?$/)).toBeVisible();

  await expect(how.getByText('Only real places from Google')).toBeHidden();
  await how.getByText('Technical details', { exact: true }).click();
  await expect(how.getByText('Only real places from Google')).toBeVisible();
  await how.getByText('How we chose', { exact: true }).click();
  await expect(steps.first()).toBeHidden();
});
