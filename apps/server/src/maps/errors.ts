// Typed provider failures. They carry machine-readable facts only: never provider messages,
// URLs, keys, queries or coordinates, so they are safe to log.

export abstract class ProviderError extends Error {
  abstract readonly retryable: boolean;
}

export type UnavailableReason = 'http_5xx' | 'network' | 'timeout' | 'rate_limited';

/** The provider could not answer now; the same request may succeed later. */
export class ProviderUnavailable extends ProviderError {
  override readonly name = 'ProviderUnavailable';
  readonly retryable = true;
  constructor(readonly reason: UnavailableReason) {
    super(`maps provider unavailable (${reason})`);
  }
}

/** The provider refused the request (4xx other than a rate limit); repeating it will not help. */
export class ProviderRejected extends ProviderError {
  override readonly name = 'ProviderRejected';
  readonly retryable = false;
  constructor(readonly status: number) {
    super(`maps provider rejected the request (${status})`);
  }
}

/** The provider answered, but not in the shape we require. */
export class ProviderInvalidResponse extends ProviderError {
  override readonly name = 'ProviderInvalidResponse';
  /** `retryable` for figures that follow the traffic: computing them again may well work. */
  constructor(readonly retryable = false) {
    super('maps provider returned an invalid response');
  }
}
