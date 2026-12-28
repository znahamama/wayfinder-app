import type { ReactNode } from 'react';
import { Icon, categoryIcon, type IconSize } from './Icon';

export type MediaSize = 40 | 48 | 52 | 56;

const ICON_SIZE: Record<MediaSize, IconSize> = { 40: 20, 48: 20, 52: 24, 56: 24 };

/** A photo to show in a media slot or frame. `alt` is the place's name. */
export interface MediaImage {
  src: string;
  alt: string;
  onError: () => void;
}

/** The image itself. Google's photo host gets no referrer. */
export function MediaImg({ image }: { image: MediaImage }) {
  return (
    <img
      className="wf-media-img"
      src={image.src}
      alt={image.alt}
      onError={image.onError}
      decoding="async"
      referrerPolicy="no-referrer"
    />
  );
}

/**
 * A fixed-size square for a place's picture, so nothing moves when one arrives. While loading it is
 * a neutral skeleton; with an image, the photo; otherwise a tile with the category's icon (the map
 * pin for anything else). The skeleton and tile are decorative: the name is always next to them.
 */
export function MediaSlot(props: {
  size: MediaSize;
  category?: string | null;
  loading?: boolean;
  image?: MediaImage | null;
}): ReactNode {
  const base = `wf-media wf-media--${props.size}`;
  if (props.image) {
    return (
      <span className={`${base} wf-media--image`}>
        <MediaImg image={props.image} />
      </span>
    );
  }
  if (props.loading) return <span className={`${base} wf-media--skeleton`} aria-hidden="true" />;
  return (
    <span className={`${base} wf-media--tile`} aria-hidden="true">
      <Icon name={categoryIcon(props.category)} size={ICON_SIZE[props.size]} />
    </span>
  );
}
