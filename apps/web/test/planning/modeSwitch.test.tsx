// @vitest-environment jsdom
// The two start modes with the real style sheets: a hidden mode must not show, whatever its
// own display rule says.
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addStyles, mountApp, pass, press, unmountApp } from '../navigationHelpers';

vi.mock('@vis.gl/react-google-maps', () => ({
  __resetModuleState: () => undefined,
  APIProvider: (props: { children: ReactNode }) => props.children,
  Map: () => null,
  useMap: () => null,
  useMapsLibrary: () => null,
}));

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn((path: string) =>
      Promise.resolve(
        path === '/api/v1/health'
          ? Response.json({ status: 'ok', db: 'ok' })
          : Response.json({ userId: 'u', sessionId: 's' }),
      ),
    ),
  );
});
afterEach(unmountApp);

/** Shown on screen: neither it nor any element around it computes to display none. */
function shown(element: Element | null | undefined): boolean {
  for (let el = element; el; el = el.parentElement) {
    if (getComputedStyle(el).display === 'none') return false;
  }
  return !!element;
}
const field = (label: string) =>
  [...document.querySelectorAll('label')]
    .find((l) => l.textContent.startsWith(label))
    ?.querySelector('input');

describe('the start modes', () => {
  it('shows only the start and the composer in "Describe your trip"', async () => {
    mountApp();
    addStyles();
    await pass();
    expect(shown(field('Search for a starting place'))).toBe(true);
    expect(shown(document.querySelector('textarea'))).toBe(true);
    expect(shown(field('Search for a destination'))).toBe(false);
    expect(shown(document.querySelector('.wf-manual'))).toBe(false);
  });

  it('shows the destination search in "Pick stops yourself", and no composer', async () => {
    mountApp();
    addStyles();
    await pass();
    await press('Pick stops yourself');
    expect(shown(field('Search for a destination'))).toBe(true);
    expect(shown(field('Search for a starting place'))).toBe(true);
    expect(shown(document.querySelector('textarea'))).toBe(false);
  });
});
