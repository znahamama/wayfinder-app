// The credit of one displayed photo, from the same response as its image (D18). Author names come
// from Google, so they are always text, never markup.
import { Fragment } from 'react';
import type { PhotoCredit } from '@wayfinder/shared';
import { PHOTO_BY, VIEW_PHOTO } from '../lib/copy';

const external = { target: '_blank', rel: 'noopener noreferrer' } as const;

function Authors({ authors }: Pick<PhotoCredit, 'authors'>) {
  return authors.map((author, i) => (
    <Fragment key={i}>
      {i > 0 && ', '}
      {author.uri ? (
        <a href={author.uri} {...external}>
          {author.name}
        </a>
      ) : (
        <span>{author.name}</span>
      )}
    </Fragment>
  ));
}

function MapsLink({ uri }: { uri: string | null }) {
  return (
    uri && (
      <a href={uri} {...external}>
        {VIEW_PHOTO}
      </a>
    )
  );
}

/** One compact line at the smallest size, at most two lines when it wraps. */
export function CreditLine({ credit }: { credit: PhotoCredit }) {
  return (
    <p className="wf-credit wf-credit--line">
      {PHOTO_BY} <Authors authors={credit.authors} />
      {credit.photoMapsUri && ' · '}
      <MapsLink uri={credit.photoMapsUri} />
    </p>
  );
}

/** The same credit laid out in full, under a large photo. */
export function CreditFull({ credit }: { credit: PhotoCredit }) {
  return (
    <div className="wf-credit wf-credit--full">
      <p>
        {PHOTO_BY} <Authors authors={credit.authors} />
      </p>
      {credit.photoMapsUri && (
        <p>
          <MapsLink uri={credit.photoMapsUri} />
        </p>
      )}
    </div>
  );
}
