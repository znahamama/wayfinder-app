import { describe, expect, it } from 'vitest';
import { PHOTO_IMAGE_ORIGIN } from '@wayfinder/shared';
import { POLICY } from '../../csp';

describe('the build policy', () => {
  it('lets the bundled font and the Google map fonts load, and nothing else', () => {
    expect(POLICY['font-src'].split(' ').sort()).toEqual(["'self'", 'https://fonts.gstatic.com']);
  });

  it('lets place photos load from their one host only, and the attribution logo from the app', () => {
    const sources = POLICY['img-src'].split(' ');
    expect(sources).toContain(PHOTO_IMAGE_ORIGIN);
    expect(sources.filter((source) => source.includes('googleusercontent'))).toEqual([
      'https://lh3.googleusercontent.com',
    ]);
    expect(sources).toContain("'self'"); // /attribution/GoogleMaps_Logo_*.svg
    expect(sources).not.toContain('https:');
    expect(sources).not.toContain('*');
  });
});
