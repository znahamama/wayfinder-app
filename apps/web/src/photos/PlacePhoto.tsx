// A large place photo with its own credit, from one credit?size= response.
// On any failure: the category tile, silently. Never a banner.
import type { PhotoSize } from '@wayfinder/shared';
import { MediaFrame, type MediaAspect } from '../ui/MediaFrame';
import { CreditFull } from './PhotoCredit';
import { usePlacePhoto, type PlacePhotoTarget } from './usePlacePhoto';

/** A large frame with its full credit from the same response, under it. */
export function PlacePhotoFrame(props: {
  place: PlacePhotoTarget;
  aspect: MediaAspect;
  size?: PhotoSize;
}) {
  const { observe, loading, image, photo } = usePlacePhoto(props.place, props.size ?? 'large');
  return (
    <figure className="wf-photo-figure" ref={observe}>
      <MediaFrame
        aspect={props.aspect}
        category={props.place.category}
        loading={loading}
        image={image}
      />
      {photo && (
        <figcaption>
          <CreditFull credit={photo} />
        </figcaption>
      )}
    </figure>
  );
}
