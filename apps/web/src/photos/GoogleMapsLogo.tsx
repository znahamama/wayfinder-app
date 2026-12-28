export type GoogleMapsLogoVariant =
  'Gray' | 'DarkGray' | 'White' | 'WithDarkOutline' | 'WithLightOutline';

/**
 * Google's official Google Maps logo, unmodified, from /attribution/. Shown next to Places content
 * that has no Google map beside it. Its height is 16 to 19 px, with clear space around it.
 */
export function GoogleMapsLogo(props: {
  variant?: GoogleMapsLogoVariant;
  height?: 16 | 17 | 18 | 19;
}) {
  const height = props.height ?? 16;
  return (
    <span className="wf-maps-logo">
      <img
        src={`/attribution/GoogleMaps_Logo_${props.variant ?? 'Gray'}.svg`}
        alt="Google Maps"
        height={height}
      />
    </span>
  );
}
