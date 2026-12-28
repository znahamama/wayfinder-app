// Place photos for this page only (D18), in React state and never in any browser storage. Each
// ref and size is fetched once for as long as the page is open: no fetch again on a re-render, a
// new selection or a rerank. Successes and failures are both kept.
import { createContext, useContext, useState, type ReactNode } from 'react';
import type { PhotoCreditWithImage, PhotoSize } from '@wayfinder/shared';
import { getPhotoCredit } from '../api';

export type PhotoState =
  { status: 'loading' } | { status: 'ok'; photo: PhotoCreditWithImage } | { status: 'missing' };

export type PhotoFetcher = (ref: string, size: PhotoSize) => Promise<PhotoCreditWithImage | null>;

const LOADING: PhotoState = { status: 'loading' };
const MISSING: PhotoState = { status: 'missing' };

export const photoKey = (ref: string, size: PhotoSize) => `${ref}:${size}`;

export class PhotoCache {
  private readonly entries = new Map<string, PhotoState>();
  /** Keys whose one retry after an image error is used up. */
  private readonly retried = new Set<string>();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly fetchPhoto: PhotoFetcher = getPhotoCredit) {}

  get(key: string): PhotoState | undefined {
    return this.entries.get(key);
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Asks once per ref and size. A request still on its way is shared, not repeated. */
  request(ref: string, size: PhotoSize): void {
    const key = photoKey(ref, size);
    if (this.entries.has(key)) return;
    this.load(key, ref, size, null);
  }

  /**
   * The image of `failedUri` did not load. Once per key, a fresh credit request replaces both the
   * image and its credit; the same image is never loaded again. After that, the tile, for good.
   */
  imageFailed(ref: string, size: PhotoSize, failedUri: string): void {
    const key = photoKey(ref, size);
    const now = this.entries.get(key);
    if (now?.status !== 'ok' || now.photo.imageUri !== failedUri) return;
    if (this.retried.has(key)) {
      this.set(key, MISSING);
      return;
    }
    this.retried.add(key);
    this.load(key, ref, size, failedUri);
  }

  private load(key: string, ref: string, size: PhotoSize, failedUri: string | null): void {
    this.set(key, LOADING);
    this.fetchPhoto(ref, size).then(
      (photo) => {
        const usable = photo && photo.authors.length > 0 && photo.imageUri !== failedUri;
        this.set(key, usable ? { status: 'ok', photo } : MISSING);
      },
      () => this.set(key, MISSING),
    );
  }

  private set(key: string, state: PhotoState): void {
    this.entries.set(key, state);
    for (const listener of this.listeners) listener();
  }
}

const PhotoCacheContext = createContext<PhotoCache | null>(null);

export function PhotoCacheProvider(props: { children: ReactNode; fetchPhoto?: PhotoFetcher }) {
  const [cache] = useState(() => new PhotoCache(props.fetchPhoto));
  return <PhotoCacheContext value={cache}>{props.children}</PhotoCacheContext>;
}

/** Without a provider (a component rendered alone), photos are simply not loaded. */
export function usePhotoCache(): PhotoCache | null {
  return useContext(PhotoCacheContext);
}
