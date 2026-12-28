// @vitest-environment jsdom
// [UX-02] Without a map key there is no map, so Google's logo stands beside the street name.
import { afterEach, expect, it, vi } from 'vitest';
import { fuelCafePlan } from '../fixtures/increment2';
import { mountApp, pass, press, text, unmountApp } from '../navigationHelpers';
import { fakePosition, labelApi, labelled } from './startHelpers';

vi.hoisted(() => vi.stubEnv('VITE_GOOGLE_MAPS_BROWSER_KEY', ''));
afterEach(unmountApp);

it('shows the logo beside the name', async () => {
  const api = labelApi(fuelCafePlan());
  fakePosition();
  mountApp();
  await pass();
  await press('Use my location');
  expect(text()).toContain('VITE_GOOGLE_MAPS_BROWSER_KEY is not set');
  const logo = () => document.querySelector('.wf-origin img[alt="Google Maps"]');
  expect(logo()).toBeNull();
  await api.labels[0]?.answer(labelled('Elizabeth Avenue'));
  expect(document.querySelector('.wf-origin-near')?.textContent).toBe('Near Elizabeth Avenue');
  expect(logo()).not.toBeNull();
});
