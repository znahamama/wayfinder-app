/** Google reports a refused key only once per page load, so a retried map that draws nothing in this time has failed. */
export const MAP_RETRY_TIMEOUT_MS = 8_000;

/**
 * Makes the map library forget a failed load, which it otherwise remembers for the life of the page.
 * `reset` is its `__resetModuleState`, an internal export that another version may not have; then
 * only a page reload helps. Returns whether the map can be mounted again now.
 */
export function resetMapLibrary(reset: (() => void) | undefined, reload: () => void): boolean {
  if (typeof reset === 'function') {
    reset();
    return true;
  }
  reload();
  return false;
}
