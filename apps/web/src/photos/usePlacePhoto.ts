import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { photoEligible, type Category, type PhotoSize } from '@wayfinder/shared';
import type { MediaImage } from '../ui/MediaSlot';
import { photoKey, usePhotoCache, type PhotoState } from './PhotoCacheProvider';

export interface PlacePhotoTarget {
  ref: string;
  /** The place's name: the image's alt text. */
  name: string;
  /** Absent for a destination or a destination candidate. */
  category?: Category | null | undefined;
  hasPhoto?: boolean | undefined;
}

const NONE: PhotoState = { status: 'missing' };
const noop = () => () => undefined;

/** It has a photo, and one of its kind may be shown. */
export const mayHavePhoto = ({ hasPhoto, category }: PlacePhotoTarget): boolean =>
  hasPhoto === true && photoEligible(category);

/** The photo of one place at one size, when somebody has asked for it. */
export function useAskedPhoto(target: PlacePhotoTarget, size: PhotoSize) {
  const cache = usePhotoCache();
  const allowed = mayHavePhoto(target) && cache !== null;
  const key = photoKey(target.ref, size);
  const state = useSyncExternalStore(
    cache?.subscribe ?? noop,
    () => (allowed ? cache?.get(key) : NONE),
    () => (allowed ? cache?.get(key) : NONE),
  );

  const photo = state?.status === 'ok' ? state.photo : null;
  const imageUri = photo?.imageUri;
  const onError = useCallback(() => {
    if (imageUri) cache?.imageFailed(target.ref, size, imageUri);
  }, [cache, target.ref, size, imageUri]);
  const image: MediaImage | null = photo
    ? { src: photo.imageUri, alt: target.name, onError }
    : null;

  return {
    /** Waiting for an answer: the skeleton. Undefined state means not asked yet. */
    loading: allowed && (state === undefined || state.status === 'loading'),
    /** The photo and its own credit, from one response. */
    photo,
    image,
  };
}

/**
 * The same, and asks for it. Only when the place has a photo, may show one, and its element is on
 * screen: attach `observe` to that element.
 */
export function usePlacePhoto(target: PlacePhotoTarget, size: PhotoSize) {
  const cache = usePhotoCache();
  const allowed = mayHavePhoto(target) && cache !== null;
  const [element, setElement] = useState<Element | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!allowed || !element || visible) return;
    if (typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) setVisible(true);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [allowed, element, visible]);

  useEffect(() => {
    if (allowed && visible) cache?.request(target.ref, size);
  }, [allowed, visible, cache, target.ref, size]);

  return {
    /** Put on the element whose visibility starts the request. */
    observe: setElement,
    ...useAskedPhoto(target, size),
  };
}
