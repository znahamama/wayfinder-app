import { describe, expect, it } from 'vitest';
import { PlacesSearchRequest, RoutePreviewRequest } from '@wayfinder/shared';
import { GPS } from './helpers.js';

const searchOk = (body: unknown) => PlacesSearchRequest.safeParse(body).success;
const previewOk = (body: unknown) => RoutePreviewRequest.safeParse(body).success;

describe('request schemas', () => {
  it('search requires exactly one of query or category', () => {
    expect(searchOk({ query: 'mall', near: GPS })).toBe(true);
    expect(searchOk({ category: 'fuel', near: GPS })).toBe(true);
    expect(searchOk({ query: 'mall', category: 'fuel', near: GPS })).toBe(false);
    expect(searchOk({ near: GPS })).toBe(false);
  });

  it('search allows a query without near, but a category needs near or alongRouteRef', () => {
    expect(searchOk({ query: 'mall' })).toBe(true);
    expect(searchOk({ category: 'fuel' })).toBe(false);
    expect(searchOk({ category: 'fuel', alongRouteRef: 'rt_x' })).toBe(true);
  });

  it('search bounds query length and maxResults, defaulting to 5', () => {
    expect(PlacesSearchRequest.parse({ query: 'mall' }).maxResults).toBe(5);
    expect(searchOk({ query: '   ' })).toBe(false);
    expect(searchOk({ query: 'x'.repeat(81) })).toBe(false);
    expect(searchOk({ query: 'mall', maxResults: 11 })).toBe(false);
    expect(searchOk({ query: 'mall', maxResults: 0 })).toBe(false);
  });

  it('coordinates must be in range and raw provider ids are not accepted', () => {
    expect(searchOk({ query: 'mall', near: { ...GPS, lat: 90.1 } })).toBe(false);
    expect(searchOk({ query: 'mall', near: { ...GPS, lng: -180.1 } })).toBe(false);
    expect(searchOk({ query: 'mall', placeId: 'ChIJx' })).toBe(false);
  });

  it('preview takes 1 to 4 stops', () => {
    expect(previewOk({ origin: GPS, stops: [] })).toBe(false);
    expect(previewOk({ origin: GPS, stops: ['a'] })).toBe(true);
    expect(previewOk({ origin: GPS, stops: ['a', 'b', 'c', 'd'] })).toBe(true);
    expect(previewOk({ origin: GPS, stops: ['a', 'b', 'c', 'd', 'e'] })).toBe(false);
  });
});
