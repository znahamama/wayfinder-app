/**
 * Words that can follow the complete name of a starting point. Anything else may belong to a longer,
 * other name. The server reads a start with them (ai/grounding.ts), and the page uses them only to
 * tell whether the words of the start have changed since it asked.
 */
export const AFTER_START: ReadonlySet<string> = new Set(
  'to with via and then by for through stop stopping going please now but so'.split(' '),
);

/**
 * "From Memorial University I need gas": dictated words have no comma, so a new sentence ends the name
 * too. Only these beginnings: "the hotel I am staying at" goes on with the place.
 */
const NEW_SENTENCE =
  /^(?:(?:i|we) (?:need|want|wanna|gotta|must|have to|would like)|(?:id|wed) like|(?:ill|well) need)(?: |$)/;
/** "From what I need", "from the shop that I want": here it is no new one. */
const GOES_ON = new Set('what where which who that'.split(' '));

/** The name of a starting point ends before `words[at]`. The words have no apostrophes. */
export const endsStart = (words: readonly string[], at: number): boolean =>
  AFTER_START.has(words[at] ?? '') ||
  (!GOES_ON.has(words[at - 1] ?? '') && NEW_SENTENCE.test(words.slice(at, at + 3).join(' ')));

/**
 * What the user calls the position of the device, without apostrophes. The server reads "from here" and
 * "to my location" with it, and the page only tells by it that the server has to be asked.
 */
export const DEVICE_WORDS: ReadonlySet<string> = new Set([
  'here',
  'right here',
  'my location',
  'my current location',
  'the current location',
  'current location',
  'my position',
  'my current position',
  'this location',
  'where i am',
  'where im',
  'where im at',
  'where i am at',
  'where we are',
  'where were at',
  'where i am right',
  'where i am currently',
]);
