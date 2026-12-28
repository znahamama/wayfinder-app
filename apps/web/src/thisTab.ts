// What a reload of this tab brings back, in sessionStorage: the ID of the trip on screen, and the
// user's own words for the next trip. The browser drops both with the tab. Never a position, a start,
// a plan or a name from Google. Storage can be blocked: then a reload begins with nothing.
const TRIP = 'wayfinder.trip';
const REQUEST = 'wayfinder.request';

const ID = /^[0-9a-f-]{36}$/i;
/** "47.5738" or "47° 34′" in the words: they may be a place on the map. */
const POSITION = /\d\.\d{3}|\d\s*°/;

function read(key: string): string {
  try {
    return sessionStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}
function write(key: string, value: string): void {
  try {
    if (value === '') sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, value);
  } catch {
    // Nothing is brought back after a reload.
  }
}

/** The trip that was on screen and not over. */
export function keptTrip(): string | null {
  const id = read(TRIP);
  return ID.test(id) ? id : null;
}
export const keepTrip = (id: string | null): void => write(TRIP, id ?? '');

export const keptRequest = (): string => read(REQUEST);
export const keepRequest = (words: string): void =>
  write(REQUEST, POSITION.test(words) ? '' : words);
export const forgetRequest = (): void => write(REQUEST, '');
