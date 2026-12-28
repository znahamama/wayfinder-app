// Development only, and not part of the build (tsconfig.build.json compiles src alone): outages of
// the two providers that can be turned on and off while the server runs. The providers are wrapped,
// so the app itself does not know about it.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Logger } from 'pino';
import { z } from 'zod';
import { ModelError, type ModelAdapter } from '../src/ai/model/types.js';
import { ProviderUnavailable } from '../src/maps/errors.js';
import type { MapsProvider } from '../src/maps/types.js';

export const FaultName = z.enum([
  'model_timeout',
  'model_error',
  'places_down',
  'routes_down',
  /** Like `routes_down`, but only from the next Start on, so that a trip can be planned first. */
  'routes_down_nav',
  /** The first maps call of the next planning turn fails. Then this turns itself off. */
  'maps_fail_once',
  /** Every photo request answers 404, for the category-tile fallback. Plans are not touched. */
  'photos_down',
]);
export type FaultName = z.infer<typeof FaultName>;

type Service = 'places' | 'routes' | 'photos';

export class Faults {
  private fault: FaultName | null = null;
  private tripStarted = false;
  /** Set during a turn whose first maps call must fail. */
  private readonly turn = new AsyncLocalStorage<{ armed: boolean; fromMenu: boolean }>();

  constructor(private readonly logger: Logger) {}

  get current(): FaultName | null {
    return this.fault;
  }

  set(fault: FaultName | null): void {
    if (fault === this.fault) return;
    this.fault = fault;
    this.tripStarted = false;
    if (fault) this.logger.warn(`Simulated fault: ${fault}`);
    else this.logger.info('no simulated fault');
  }

  /** For `routes_down_nav`. */
  onTripStarted(): void {
    this.tripStarted = true;
  }

  /** The first maps call made by `run`, at any depth, fails. */
  failFirstMapsCall(run: () => void): void {
    this.turn.run({ armed: true, fromMenu: false }, run);
  }

  /** A planning turn. With `maps_fail_once` on, its first maps call fails, at any depth. */
  planningTurn(run: () => void): void {
    if (this.fault !== 'maps_fail_once') return run();
    this.turn.run({ armed: true, fromMenu: true }, run);
  }

  model(real: ModelAdapter): ModelAdapter {
    return {
      model: real.model,
      createTurn: (request) => {
        if (this.fault === 'model_error') return Promise.reject(new ModelError(true, 503));
        if (this.fault === 'model_timeout') return untilAborted(request.signal);
        return real.createTurn(request);
      },
    };
  }

  maps(real: MapsProvider): MapsProvider {
    const guard = <A extends unknown[], R>(
      service: Service,
      call: (...args: A) => Promise<R>,
    ): ((...args: A) => Promise<R>) => {
      return (...args) =>
        this.fails(service) ? Promise.reject(new ProviderUnavailable('http_5xx')) : call(...args);
    };
    return {
      searchText: guard('places', real.searchText.bind(real)),
      searchNearby: guard('places', real.searchNearby.bind(real)),
      geocode: guard('places', real.geocode.bind(real)),
      reverseGeocode: guard('places', real.reverseGeocode.bind(real)),
      getPlace: guard('places', real.getPlace.bind(real)),
      autocomplete: guard('places', real.autocomplete.bind(real)),
      getPlaceDetails: guard('places', real.getPlaceDetails.bind(real)),
      computeRoute: guard('routes', real.computeRoute.bind(real)),
      computeMatrix: guard('routes', real.computeMatrix.bind(real)),
      getPlacePhoto: guard('photos', real.getPlacePhoto.bind(real)),
      getPhotoUri: guard('photos', real.getPhotoUri.bind(real)),
    };
  }

  private fails(service: Service): boolean {
    if (service === 'photos') return this.fault === 'photos_down' || this.fault === 'places_down';
    const turn = this.turn.getStore();
    if (turn?.armed) {
      turn.armed = false;
      if (!turn.fromMenu) return true;
      // Turned off meanwhile, or used up by another turn at the same time: nothing fails.
      if (this.fault === 'maps_fail_once') {
        this.set(null);
        return true;
      }
    }
    if (service === 'places') return this.fault === 'places_down';
    return this.fault === 'routes_down' || (this.fault === 'routes_down_nav' && this.tripStarted);
  }
}

/** A provider that never answers. */
function untilAborted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    const stop = () => reject(new ModelError(false, null));
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
  });
}
