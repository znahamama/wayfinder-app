// @vitest-environment jsdom
// Place photos (D18): fetched once per ref and size, each image with its own credit, the tile on
// any failure, and nothing kept in browser storage.
import { act, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PhotoCreditWithImage, PhotoSize } from '@wayfinder/shared';
import { PhotoCacheProvider, type PhotoFetcher } from '../../src/photos/PhotoCacheProvider';
import { CreditFull, CreditLine } from '../../src/photos/PhotoCredit';
import { GoogleMapsLogo } from '../../src/photos/GoogleMapsLogo';
import { PlacePhotoFrame } from '../../src/photos/PlacePhoto';
import { usePlacePhoto, type PlacePhotoTarget } from '../../src/photos/usePlacePhoto';
import { MediaSlot } from '../../src/ui/MediaSlot';
import { cafeLargeCredit, candidateThumbCredit, mallLargeCredit } from '../fixtures/increment2';
import { intersection } from '../setup';
import { cleanup, render } from '../ui/helpers';

afterEach(() => {
  cleanup();
  intersection.visible = true;
  vi.restoreAllMocks();
});

const flush = () => act(async () => await new Promise((r) => setTimeout(r, 0)));

/** A fetcher that records each call and answers from `answers`, in order, per key. */
function fakeFetcher(answers: Record<string, (PhotoCreditWithImage | null)[]>) {
  const calls: string[] = [];
  const fetchPhoto: PhotoFetcher = (ref: string, size: PhotoSize) => {
    const key = `${ref}:${size}`;
    calls.push(key);
    return Promise.resolve(answers[key]?.shift() ?? null);
  };
  return { calls, fetchPhoto };
}

const MALL: PlacePhotoTarget = { ref: 'pl_mall', name: 'Avalon Mall', hasPhoto: true };

function Thumb({ place }: { place: PlacePhotoTarget }) {
  const { observe, loading, image, photo } = usePlacePhoto(place, 'thumb');
  return (
    <div ref={observe} data-place={place.ref}>
      <MediaSlot size={48} category={place.category} loading={loading} image={image} />
      {photo && <CreditLine credit={photo} />}
    </div>
  );
}

const img = () => document.querySelector('img');
const fail = () => act(() => img()?.dispatchEvent(new Event('error')));

describe('the photo cache', () => {
  it('asks once per ref and size, shared by concurrent users and kept across re-renders', async () => {
    const { calls, fetchPhoto } = fakeFetcher({ 'pl_mall:thumb': [candidateThumbCredit()] });
    let rerender = () => undefined as void;
    function Page() {
      const [n, setN] = useState(0);
      rerender = () => setN(n + 1);
      // A new selection or a rerank: the cards come again, with new objects for the same place.
      return [0, 1, 2].map((i) => <Thumb key={`${n}-${i}`} place={{ ...MALL }} />);
    }
    render(
      <PhotoCacheProvider fetchPhoto={fetchPhoto}>
        <Page />
      </PhotoCacheProvider>,
    );
    await flush();
    expect(calls).toEqual(['pl_mall:thumb']);
    expect(document.querySelectorAll('img')).toHaveLength(3);
    act(() => rerender());
    await flush();
    expect(calls).toEqual(['pl_mall:thumb']);
    expect(document.querySelectorAll('img')).toHaveLength(3);
  });

  it('keeps one cache per page: a second render inside the same provider asks nothing', async () => {
    const { calls, fetchPhoto } = fakeFetcher({ 'pl_mall:thumb': [candidateThumbCredit()] });
    function Twice() {
      return (
        <>
          <Thumb place={MALL} />
          <Thumb place={{ ...MALL }} />
        </>
      );
    }
    render(
      <PhotoCacheProvider fetchPhoto={fetchPhoto}>
        <Twice />
      </PhotoCacheProvider>,
    );
    await flush();
    await flush();
    expect(calls).toEqual(['pl_mall:thumb']);
  });

  it('keeps a 404 and does not ask again', async () => {
    const { calls, fetchPhoto } = fakeFetcher({});
    const view = (
      <PhotoCacheProvider fetchPhoto={fetchPhoto}>
        <Thumb place={MALL} />
        <Thumb place={MALL} />
      </PhotoCacheProvider>
    );
    render(view);
    await flush();
    expect(calls).toEqual(['pl_mall:thumb']);
    expect(img()).toBeNull();
    expect(document.querySelector('.wf-media--tile')).not.toBeNull();
  });

  it.each([
    ['hasPhoto is absent', { ref: 'pl_mall', name: 'Avalon Mall' }],
    ['hasPhoto is false', { ref: 'pl_mall', name: 'Avalon Mall', hasPhoto: false }],
    ['the place may not show one', { ref: 'f', name: 'Fuel', category: 'fuel', hasPhoto: true }],
  ] as const)('asks nothing when %s', async (_, place) => {
    const { calls, fetchPhoto } = fakeFetcher({});
    render(
      <PhotoCacheProvider fetchPhoto={fetchPhoto}>
        <Thumb place={place} />
      </PhotoCacheProvider>,
    );
    await flush();
    expect(calls).toEqual([]);
    expect(document.querySelector('.wf-media--tile')).not.toBeNull();
  });

  it('asks only once the place is on screen', async () => {
    intersection.visible = false;
    const { calls, fetchPhoto } = fakeFetcher({ 'pl_mall:thumb': [candidateThumbCredit()] });
    render(
      <PhotoCacheProvider fetchPhoto={fetchPhoto}>
        <Thumb place={MALL} />
      </PhotoCacheProvider>,
    );
    await flush();
    expect(calls).toEqual([]);
  });

  it('after an image error, asks once more and replaces both image and credit', async () => {
    const second: PhotoCreditWithImage = {
      authors: [{ name: 'Dora Murre', uri: null }],
      photoMapsUri: null,
      imageUri: 'https://lh3.googleusercontent.com/place-photos/other=w128',
    };
    const { calls, fetchPhoto } = fakeFetcher({
      'pl_mall:thumb': [candidateThumbCredit(), second],
    });
    render(
      <PhotoCacheProvider fetchPhoto={fetchPhoto}>
        <Thumb place={MALL} />
      </PhotoCacheProvider>,
    );
    await flush();
    expect(img()?.getAttribute('src')).toBe(candidateThumbCredit().imageUri);
    expect(document.body.textContent).toContain('Ada Puffin');
    await fail();
    await flush();
    expect(calls).toEqual(['pl_mall:thumb', 'pl_mall:thumb']);
    expect(img()?.getAttribute('src')).toBe(second.imageUri);
    expect(document.body.textContent).toContain('Dora Murre');
    expect(document.body.textContent).not.toContain('Ada Puffin');

    // A second failure: the tile, kept, and no further request.
    await fail();
    await flush();
    expect(calls).toHaveLength(2);
    expect(img()).toBeNull();
    expect(document.querySelector('.wf-media--tile')).not.toBeNull();
    expect(document.body.textContent).not.toContain('Dora Murre');
    expect(document.querySelector('[role=alert], [role=status]')).toBeNull();
  });

  it('never loads the same image again after it failed', async () => {
    const { calls, fetchPhoto } = fakeFetcher({
      'pl_mall:thumb': [candidateThumbCredit(), candidateThumbCredit()],
    });
    render(
      <PhotoCacheProvider fetchPhoto={fetchPhoto}>
        <Thumb place={MALL} />
      </PhotoCacheProvider>,
    );
    await flush();
    await fail();
    await flush();
    expect(calls).toHaveLength(2);
    expect(img()).toBeNull(); // the fresh answer had the same image: the tile instead
  });

  it('writes nothing to browser storage', async () => {
    const writes = [
      vi.spyOn(Storage.prototype, 'setItem'),
      vi.spyOn(window.indexedDB ?? { open: () => undefined }, 'open' as never),
    ];
    const { fetchPhoto } = fakeFetcher({ 'pl_mall:large': [mallLargeCredit()] });
    render(
      <PhotoCacheProvider fetchPhoto={fetchPhoto}>
        <PlacePhotoFrame place={MALL} aspect="16:9" />
      </PhotoCacheProvider>,
    );
    await flush();
    expect(img()).not.toBeNull();
    for (const spy of writes) expect(spy).not.toHaveBeenCalled();
    expect(localStorage.length + sessionStorage.length).toBe(0);
  });
});

describe('credits', () => {
  it('shows each image with the authors and link of its own response', async () => {
    const { fetchPhoto } = fakeFetcher({
      'pl_cafe_A:thumb': [{ ...cafeLargeCredit(), imageUri: candidateThumbCredit().imageUri }],
      'pl_cafe_A:large': [mallLargeCredit()],
    });
    const cafe = {
      ref: 'pl_cafe_A',
      name: 'Kittiwake Coffee',
      category: 'coffee',
      hasPhoto: true,
    } as const;
    render(
      <PhotoCacheProvider fetchPhoto={fetchPhoto}>
        <section data-test="thumb">
          <Thumb place={cafe} />
        </section>
        <section data-test="large">
          <PlacePhotoFrame place={cafe} aspect="16:9" />
        </section>
      </PhotoCacheProvider>,
    );
    await flush();
    const thumb = document.querySelector('[data-test=thumb]');
    const large = document.querySelector('[data-test=large]');
    expect(thumb?.textContent).toContain('Cora Tern');
    expect(thumb?.textContent).not.toContain('Ada Puffin');
    expect(large?.textContent).toContain('Ada Puffin');
    expect(large?.textContent).toContain('Bert Gannet');
    expect(large?.textContent).not.toContain('Cora Tern');
    const mapsLink = (el: Element | null) =>
      [...(el?.querySelectorAll('a') ?? [])].find(
        (a) => a.textContent === 'View photo on Google Maps',
      );
    expect(mapsLink(thumb)?.href).toBe(cafeLargeCredit().photoMapsUri);
    expect(mapsLink(large)?.href).toBe(mallLargeCredit().photoMapsUri);
    for (const image of document.querySelectorAll('img')) {
      expect(image.alt).toBe('Kittiwake Coffee');
    }
  });

  it('opens every link in a new tab without an opener, and shows a null uri as text', () => {
    render(<CreditFull credit={mallLargeCredit()} />);
    const links = [...document.querySelectorAll('a')];
    expect(links.map((a) => a.textContent)).toEqual(['Ada Puffin', 'View photo on Google Maps']);
    for (const a of links) {
      expect(a.target).toBe('_blank');
      expect(a.rel).toBe('noopener noreferrer');
    }
    expect(document.body.textContent).toContain('Photo: Ada Puffin, Bert Gannet');
  });

  it('shows an author name with markup as text', () => {
    const hostile = '<img src=x onerror=alert(1)>Eve';
    render(<CreditLine credit={{ authors: [{ name: hostile, uri: null }], photoMapsUri: null }} />);
    expect(document.querySelector('img')).toBeNull();
    expect(document.body.textContent).toBe(`Photo: ${hostile}`);
  });
});

describe('Google Maps logo', () => {
  it('uses an official asset, unchanged, 16 to 19 px tall', () => {
    render(<GoogleMapsLogo />);
    const logo = document.querySelector('img');
    expect(logo?.getAttribute('src')).toBe('/attribution/GoogleMaps_Logo_Gray.svg');
    expect(logo?.alt).toBe('Google Maps');
    expect(Number(logo?.getAttribute('height'))).toBeGreaterThanOrEqual(16);
    expect(Number(logo?.getAttribute('height'))).toBeLessThanOrEqual(19);
  });
});
