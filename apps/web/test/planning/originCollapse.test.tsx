// @vitest-environment jsdom
// The start folds to one line once chosen, is gone after "Change", and never hides a problem.
import { act, useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OriginPanel } from '../../src/OriginPanel';
import type { Journey, JourneyOrigin } from '../../src/useJourney';
import { useStart } from '../../src/useStart';
import { cleanup, render } from '../ui/helpers';

function Harness() {
  const [origin, setOrigin] = useState<JourneyOrigin | null>(null);
  const journey = {
    picks: { origin, stop: null, destination: null },
    pick: (next: { origin: JourneyOrigin }) => setOrigin(next.origin),
    dropStart: () => setOrigin(null),
    epoch: 0,
    expire: () => undefined,
    found: () => undefined,
  } as unknown as Journey;
  const field = useRef<HTMLInputElement>(null);
  const start = useStart({ journey, field, text: '', active: false, savedVersion: 0 });
  return <OriginPanel journey={journey} start={start} field={field} />;
}

type Answer = { ok: true } | { ok: false; code: number };
let answer: Answer;
let accuracy = 12.4;
beforeEach(() => {
  answer = { ok: true };
  accuracy = 12.4;
  const geolocation = {
    getCurrentPosition: (ok: PositionCallback, fail: PositionErrorCallback) => {
      if (answer.ok) {
        ok({
          coords: { latitude: 47.56, longitude: -52.71, accuracy },
        } as GeolocationPosition);
      } else {
        fail({ code: answer.code, PERMISSION_DENIED: 1, TIMEOUT: 3 } as GeolocationPositionError);
      }
    },
  };
  Object.defineProperty(navigator, 'geolocation', { value: geolocation, configurable: true });
});
afterEach(() => cleanup());

const button = (name: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === name);
function press(name: string) {
  const target = button(name);
  if (!target) throw new Error(`no button ${name} in ${document.body.textContent}`);
  act(() => target.click());
}

describe('the start', () => {
  it('folds to one line once chosen, with focus on "Change"', () => {
    render(<Harness />);
    expect(document.querySelector('.wf-origin--collapsed')).toBeNull();
    press('Use my location');
    const card = document.querySelector('.wf-origin--collapsed');
    // Its street name is on its way: startLabel.test.tsx has what comes after that.
    expect(card?.textContent).toContain('Finding your street…');
    expect(button('Use my location')).toBeUndefined();
    expect(document.body.textContent).not.toContain('Search for a starting place');
    expect(document.activeElement).toBe(button('Change'));
  });

  it('is gone after "Change", and the focus is in the search', () => {
    render(<Harness />);
    press('Use my location');
    press('Change');
    expect(document.querySelector('.wf-origin--collapsed')).toBeNull();
    expect(document.querySelector('[role=status]')?.textContent).toBe('');
    expect(document.body.textContent).not.toMatch(/your location|Starting from/);
    expect(document.querySelector('.wf-origin-dot--hollow')).not.toBeNull();
    expect(button('Use my location')).toBeDefined();
    expect(document.activeElement).toBe(document.querySelector('.wf-origin input'));
  });

  it.each([
    ['with no start yet', false],
    ['after a start was chosen', true],
  ])('shows the denied message in full %s', (_, chosenFirst) => {
    render(<Harness />);
    if (chosenFirst) {
      press('Use my location');
      press('Change');
    }
    answer = { ok: false, code: 1 };
    press('Use my location');
    expect(document.querySelector('.wf-origin--collapsed')).toBeNull();
    expect(document.querySelector('[role=alert]')?.textContent).toBe(
      'Location access was denied. Search for a starting place instead.',
    );
    expect(document.body.textContent).toContain('Search for a starting place');
  });

  it.each([
    [100, 'Your location'],
    [101, 'Your approximate location'],
  ])('with an accuracy of %d m is "%s", without the number', async (metres, words) => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')));
    accuracy = metres;
    render(<Harness />);
    press('Use my location');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(document.querySelector('[role=status]')?.textContent).toBe(`Starting from ${words}`);
    expect(document.body.textContent).not.toMatch(/±|\d/);
    vi.unstubAllGlobals();
  });

  it('asks for the location with an icon, also again after "Change"', () => {
    render(<Harness />);
    const icon = () => button('Use my location')?.querySelector('svg[aria-hidden=true]');
    expect(icon()).toBeTruthy();
    expect(button('Use my location')?.className).toBe('wf-button');
    press('Use my location');
    press('Change');
    expect(icon()).toBeTruthy();
    expect(button('Use my location')?.className).toBe('wf-button');
  });
});
