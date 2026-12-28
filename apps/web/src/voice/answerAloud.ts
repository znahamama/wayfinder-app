// What is said out loud for an answer to "Add a stop": our own sentences with the figures of the
// card. The server's refusals are fixed sentences too, which quote the user's words at most.
import { CATEGORIES, type TripChange, type TripChangeResponse } from '@wayfinder/shared';
import { ALOUD } from '../lib/copy';
import { difference, formatArrivalTime } from '../lib/format';
import { deadlineText } from '../navigationBanners';

/**
 * A name from outside as one run of words. Without its full stops, quotation marks and tags it
 * cannot sound like a sentence of the app, and a speech engine finds no markup in it.
 */
export function nameAloud(name: string): string {
  return name
    .replace(/[^\p{L}\p{M}\p{N}&'’-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** "1 h 15 min" as it is said: "1 hour 15 minutes". */
export function unitsAloud(text: string): string {
  const unit = (word: string) => (_: string, n: string) => `${n} ${word}${n === '1' ? '' : 's'}`;
  return text.replace(/\b(\d+) h\b/g, unit('hour')).replace(/\b(\d+) min\b/g, unit('minute'));
}

/** Between the same two stops as on the card. Both are the server's words for them. */
function positionAloud({ after, before }: TripChange): string {
  const next = nameAloud(before);
  return after === null ? ALOUD.next(next) : ALOUD.between(nameAloud(after), next);
}

/** One entry for each sentence. */
export function answerAloud(answer: TripChangeResponse): string[] {
  if (answer.kind !== 'proposal') return [unitsAloud(answer.message)];
  const { change, changed } = answer;
  const name = nameAloud(change.name);
  const arrival = formatArrivalTime(change.arrivalAfterIso, change.asOfIso, change.timeZone);
  const deadline = deadlineText(change);
  return [
    ...(changed ? [unitsAloud(changed)] : []),
    ALOUD.kind(CATEGORIES[change.category].label),
    name === '' ? ALOUD.noName : ALOUD.name(name),
    positionAloud(change),
    unitsAloud(ALOUD.arrival(arrival, difference(change.extraMinutes))),
    ...(deadline ? [`${unitsAloud(deadline)}.`] : []),
    ALOUD.notYet,
  ];
}
