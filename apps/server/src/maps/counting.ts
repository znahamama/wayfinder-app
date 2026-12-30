// Counts every request to the maps provider, at the provider itself, so that no caller and no retry
// can be forgotten. One set of counts per turn.
import type { MapsCalls } from '@wayfinder/shared';
import type { MapsProvider } from './types.js';

export const noMapsCalls = (): MapsCalls => ({
  destinationSearches: 0,
  stopSearches: 0,
  matrixElements: 0,
  routes: 0,
  placeLookups: 0,
  requests: 0,
});

/** The same provider. Each request is counted when it is sent, whatever comes of it. */
export function counted(maps: MapsProvider, calls: MapsCalls): MapsProvider {
  const add = (kind: Exclude<keyof MapsCalls, 'requests'>, amount = 1) => {
    calls[kind] += amount;
    calls.requests += 1;
  };
  return {
    searchText: (args, signal) => {
      add(args.alongRoutePolyline || args.forStop ? 'stopSearches' : 'destinationSearches');
      return maps.searchText(args, signal);
    },
    searchNearby: (args, signal) => {
      add('stopSearches');
      return maps.searchNearby(args, signal);
    },
    geocode: (query, signal) => {
      add('destinationSearches');
      return maps.geocode(query, signal);
    },
    // A turn never asks for the street of a position (UX-02). Should one ever, it shows here.
    reverseGeocode: (location, signal) => {
      calls.requests += 1;
      return maps.reverseGeocode(location, signal);
    },
    getPlace: (placeId, signal) => {
      add('placeLookups');
      return maps.getPlace(placeId, signal);
    },
    // A turn never asks for suggestions (UX-03). Should one ever, it shows among the requests.
    autocomplete: (args, signal) => {
      calls.requests += 1;
      return maps.autocomplete(args, signal);
    },
    getPlaceDetails: (placeId, sessionToken, signal) => {
      calls.requests += 1;
      return maps.getPlaceDetails(placeId, sessionToken, signal);
    },
    computeRoute: (args, signal) => {
      add('routes');
      return maps.computeRoute(args, signal);
    },
    computeMatrix: (args, signal) => {
      add('matrixElements', args.origins.length * args.destinations.length);
      return maps.computeMatrix(args, signal);
    },
    // A turn never asks for photos (D18). Should one ever, it shows among the requests.
    getPlacePhoto: (placeId, signal) => {
      calls.requests += 1;
      return maps.getPlacePhoto(placeId, signal);
    },
    getPhotoUri: (name, maxWidthPx, signal) => {
      calls.requests += 1;
      return maps.getPhotoUri(name, maxWidthPx, signal);
    },
  };
}
