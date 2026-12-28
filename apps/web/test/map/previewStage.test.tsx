// @vitest-environment jsdom
// What stands on the map during a preview: where a card goes, and its photo, which is asked for at the
// start and may come late or never.
import { act, createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { PhotoCreditWithImage, PlanStop } from '@wayfinder/shared';
import { PreviewStage, placeCard } from '../../src/map/PreviewStage';
import { PhotoCacheProvider } from '../../src/photos/PhotoCacheProvider';
import { css, render } from '../ui/helpers';

describe('the place of a card', () => {
  const free = { left: 16, top: 80, right: 1424, bottom: 673 };
  const marker = (x: number, y: number) => ({
    left: x - 20,
    right: x + 20,
    top: y - 20,
    bottom: y + 20,
  });
  const over = (
    at: ReturnType<typeof marker>,
    card: { left: number; top: number },
    size: { width: number; height: number },
  ) =>
    card.left < at.right &&
    card.left + size.width > at.left &&
    card.top < at.bottom &&
    card.top + size.height > at.top;

  it('is right of the marker and a little raised', () => {
    const [at, size] = [marker(720, 405), { width: 240, height: 250 }];
    const card = placeCard(at, size, free);
    expect(card.left).toBe(756);
    expect(card.top).toBeLessThan(405 - 125);
    expect(over(at, card, size)).toBe(false);
  });

  it('is left of it where the right has no room', () => {
    expect(placeCard(marker(1300, 405), { width: 240, height: 100 }, free).left).toBe(1024);
  });

  it('goes above or below on a narrow map, and never over the marker or out of the free part', () => {
    const narrow = { left: 16, top: 80, right: 344, bottom: 480 };
    for (const y of [120, 250, 440]) {
      const [at, size] = [marker(180, y), { width: 240, height: 100 }];
      const card = placeCard(at, size, narrow);
      expect(over(at, card, size)).toBe(false);
      expect(card.left).toBeGreaterThanOrEqual(narrow.left);
      expect(card.top).toBeGreaterThanOrEqual(narrow.top);
      expect(card.top + size.height).toBeLessThanOrEqual(narrow.bottom);
    }
  });

  it('stays between the pill and the bar in a low window', () => {
    const low = { ...free, bottom: 463 };
    const card = placeCard(marker(384, 120), { width: 240, height: 250 }, low);
    expect(card.top).toBe(80);
  });
});

describe('the photo of a card', () => {
  const stop = (name: string, more: Partial<PlanStop>): PlanStop => ({
    ref: `pl_${name.replace(' ', '')}`,
    name,
    arrivalIso: '2026-12-27T20:04:00.000Z',
    hours: 'open_at_arrival',
    ...more,
  });
  const fuel = stop('Irving Oil', {
    category: 'fuel',
    hours: 'open_for_visit',
    hasPhoto: true,
    leaveIso: '2026-12-27T20:11:00.000Z',
    stopMinutes: 7,
    shortAddress: "52 Kenmount Rd, St. John's",
  });
  const hill = stop('Signal Hill', {
    hasPhoto: true,
    shortAddress: "230 Signal Hill Rd, St. John's",
  });
  const credit: PhotoCreditWithImage = {
    authors: [{ name: 'Ada Puffin', uri: 'https://maps.google.com/maps/contrib/1' }],
    photoMapsUri: null,
    imageUri: 'https://lh3.googleusercontent.com/place-photos/fake=w800',
  };

  function show(
    place: number | null,
    fetcher: (ref: string) => Promise<PhotoCreditWithImage | null>,
  ) {
    render(
      <PhotoCacheProvider fetchPhoto={fetcher}>
        <PreviewStage
          route={{
            key: 'a',
            encodedPolyline: '',
            waypoints: [],
            label: '',
            arrivalIso: hill.arrivalIso,
            departIso: '2026-12-27T20:00:00.000Z',
            destinationName: 'Signal Hill',
            places: [fuel, hill],
          }}
          timeZone="America/St_Johns"
          withStops
          place={place}
          reached={place === null ? 1 : place + 2}
          line={createRef()}
          marker={createRef()}
          onEnd={() => undefined}
        />
      </PhotoCacheProvider>,
    );
  }
  const card = () => document.querySelector('.wf-place-card');
  const words = () => card()?.textContent.replace('Place name from Google: ', '');
  const settle = () => act(() => Promise.resolve());

  it('is asked for when the preview starts, once a place, and only where one may be shown', async () => {
    const fetcher = vi.fn((_ref: string) => Promise.resolve(credit));
    show(null, fetcher);
    await settle();
    // A gas station has none (D18), and its card has the icon of its kind.
    expect(fetcher.mock.calls.map(([ref]) => ref)).toEqual([hill.ref]);
  });

  it('is never waited for: the card is there with its words, and a late photo appears in it', async () => {
    let answer: (credit: PhotoCreditWithImage) => void = () => undefined;
    const late = new Promise<PhotoCreditWithImage>((resolve) => (answer = resolve));
    const waiting: { onload?: (() => void) | null }[] = [];
    vi.stubGlobal(
      'Image',
      class {
        constructor() {
          waiting.push(this);
        }
      },
    );
    show(1, () => late);
    await settle();
    expect(words()).toBe(
      'Destination · Arrive 4:34 PM NTSignal Hill230 Signal Hill Rd' +
        'Open when you are thereOpen when you arrive',
    );
    expect(card()?.querySelector('img')).toBeNull();
    answer(credit);
    await settle();
    // The answer alone is not a photo yet.
    expect(card()?.querySelector('img')).toBeNull();
    act(() => waiting.forEach((image) => image.onload?.()));
    expect(card()?.querySelector('img')?.getAttribute('src')).toBe(credit.imageUri);
    expect(card()?.textContent).toContain('Photo: Ada Puffin');
    vi.unstubAllGlobals();
  });

  it('stays away when there is none, and its credit too', async () => {
    show(1, () => Promise.resolve(null));
    await settle();
    expect(card()?.querySelector('img')).toBeNull();
    expect(card()?.textContent).not.toContain('Photo');
    expect(card()?.querySelector('.wf-icon')).not.toBeNull();
  });

  it('says the time at the stop, its kind and its street', () => {
    show(0, () => Promise.resolve(null));
    const lines = [...(card()?.querySelectorAll('p') ?? [])].map((line) =>
      line.textContent.replace('Place name from Google: ', ''),
    );
    expect(lines).toEqual([
      'Stop 1 · 4:34 to 4:41',
      'Irving Oil',
      'Gas station · 52 Kenmount Rd',
      // The label is for the eye, and the words after it for the ear.
      'Open when you are there',
      'Open for your whole visit',
    ]);
    const label = card()?.querySelector('.wf-hours');
    expect(label?.getAttribute('aria-hidden')).toBe('true');
    expect(label?.querySelector('.wf-hours-tag--open > svg')).not.toBeNull();
    expect(label?.nextElementSibling?.className).toBe('wf-sr-only');
  });
});

it('moves by transform and opacity only', () => {
  const preview = css('styles/preview.css');
  const moved = [...preview.matchAll(/transition:([^;]+);/g)].flatMap(([, list = '']) =>
    list.split(',').map((one) => one.trim().split(' ')[0]),
  );
  expect(new Set(moved)).toEqual(new Set(['transform', 'opacity']));
  expect(preview).not.toContain('@keyframes');
});
