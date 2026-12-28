import { Icon, categoryIcon } from './Icon';
import { MediaImg, type MediaImage } from './MediaSlot';

export type MediaAspect = '16:9' | '3:1';

/**
 * A full-width picture of fixed proportions, with the same states as MediaSlot: skeleton, photo or
 * category tile.
 */
export function MediaFrame(props: {
  aspect: MediaAspect;
  category?: string | null;
  loading?: boolean;
  image?: MediaImage | null;
}) {
  const base = `wf-frame wf-frame--${props.aspect === '16:9' ? 'wide' : 'banner'}`;
  if (props.image) {
    return (
      <div className={`${base} wf-frame--image`}>
        <MediaImg image={props.image} />
      </div>
    );
  }
  if (props.loading) return <div className={`${base} wf-media--skeleton`} aria-hidden="true" />;
  return (
    <div className={`${base} wf-media--tile`} aria-hidden="true">
      <Icon name={categoryIcon(props.category)} size={24} />
    </div>
  );
}
