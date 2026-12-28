// Content that must never travel inside free text: links, addresses of mailboxes, coordinates and
// identifiers. Place names are cleaned of it, user text is redacted before the model sees it, and
// model-written strings that contain it are rejected.

// Bare domains are recognised by these endings only, so that "St.John's" or "No.5" survive.
const TLDS =
  'com|net|org|info|biz|edu|gov|io|co|app|dev|ai|xyz|link|shop|site|online|ca|uk|us|eu|ru|cn|example|test|invalid';
const DEGREE = String.raw`[-+−]?\d{1,3}(?:\.\d+)?(?:\s*°?\s*[NSEW]\b|\s*°)?`;

const FORBIDDEN: readonly RegExp[] = [
  /\b[a-z][a-z0-9+.-]*:\/\/\S*/gi, // any scheme
  /\/\/\S*/g, // scheme-relative
  /\bmailto:\S*/gi,
  /[^\s@]+@[^\s@]+\.[^\s@]+/g, // email
  /\bwww\.\S*/gi,
  /(?:[\p{L}\p{N}-]+\.)+[a-z]{2,}\/\S*/giu, // domain with a path
  new RegExp(String.raw`(?:[\p{L}\p{N}-]+\.)+(?:${TLDS})(?![\p{L}\p{N}-])(?:[:?#]\S*)?`, 'giu'),
  /\blat(?:itude)?\W{0,3}\d+(?:\.\d+)?\W+(?:lng|lon|long|longitude)\W{0,3}\d+(?:\.\d+)?/gi,
  /\bChIJ[\w-]*/g, // Google place ID
  /\b(?:pl|rt)_[\w-]{6,}/g, // our own refs
  // A number this precise is part of a position, also alone. No trip request needs one.
  /[-+−]?(?<![\d.])\d+\.\d{4,}/g,
];
const AXIS = '(?:lat(?:itude)?|lng|lon(?:g(?:itude)?)?|x|y)';
/** What people put between the two numbers. A dash only with a space after it: it is no sign. */
const SEPARATORS = String.raw`(?:[\s,;/|:&=()\[\]{}<>"']|[-–—](?=\s)|and|is|${AXIS})+`;
const COORDINATE_PAIR = new RegExp(
  String.raw`(?:(?<![\p{L}\p{N}])${AXIS}(?:\s+is\b)?[\s:="']{0,4})?(?<![\d.])${DEGREE}${SEPARATORS}${DEGREE}(?!\d)`,
  'giu',
);
/** Two plain numbers such as "4.30, 5.30" are not coordinates without a sign or real precision. */
const LOOKS_PRECISE = /[-+−]\d{1,3}\.\d|\.\d{3,}|\d\s*°/;

// Explicit degree or hemisphere notation is a coordinate at any precision: "47.5 N, 52.7 W",
// "47° N, 52° W", "47°33'N 52°42'W", "N47.5 W52.7". One half alone ("Unit 5 N") never is.
const NUMBER = String.raw`(?<![\d.])\d{1,3}(?:\.\d+)?`;
const MINUTES_SECONDS = String.raw`(?:\s*\d{1,2}(?:\.\d+)?\s*['′’]?)?(?:\s*\d{1,2}(?:\.\d+)?\s*(?:["”]|['′’]{2}))?`;
const DEGREES = String.raw`${NUMBER}\s*(?:°|deg(?:rees?)?(?!\p{L}))${MINUTES_SECONDS}`;
const ANGLE = `(?:${DEGREES}|${NUMBER})`;
const half = (letters: string) =>
  String.raw`(?:(?<![\p{L}\p{N}'’])(?:${letters})\s*${ANGLE}(?!\d)|[-+−]?${ANGLE}\s*(?:${letters})(?!\p{L}))`;
const LATITUDE = half('N(?:orth)?|S(?:outh)?');
const LONGITUDE = half('E(?:ast)?|W(?:est)?');
const BETWEEN = String.raw`\s*(?:[,;/]\s*|and\s+)?`;
const HEMISPHERE_PAIR = new RegExp(
  `${LATITUDE}${BETWEEN}${LONGITUDE}|${LONGITUDE}${BETWEEN}${LATITUDE}`,
  'giu',
);
/**
 * Whole numbers without a degree sign also occur in addresses ("50 N 100 W", "Unit 5 N, 12 W Main
 * St"), so they count only as a list that no further word follows: "47 N, 52 W".
 */
const PRECISE_OR_DEGREES = /\d\.\d|°|deg/i;
const WHOLE_NUMBER_LIST = /^\d+\s*[NSEW]\s*[,;]\s*\d+\s*[NSEW]$/i;
const isCoordinate = (pair: string, at: number, text: string) =>
  PRECISE_OR_DEGREES.test(pair) ||
  (WHOLE_NUMBER_LIST.test(pair) && !/^\s+[\p{L}\p{N}]/u.test(text.slice(at + pair.length)));
const DEGREE_HALF = String.raw`[-+−]?${DEGREES}(?:\s*[NSEW](?!\p{L}))?`;
const DEGREE_PAIR = new RegExp(String.raw`${DEGREE_HALF}(?:\s*[,;/]\s*|\s+)${DEGREE_HALF}`, 'giu');

// ---- pairs ----

const CURRENCY_BEFORE = /[$€£¥]\s*[-+−]?$/;
const UNIT_AFTER =
  /^\s*(?:[€£¢%]|(?:km|kms|kilomet(?:er|re)s?|m|met(?:er|re)s?|mi|miles?|min|mins|minutes?|h|hrs?|hours?|l|lit(?:er|re)s?|dollars?|cents?|[ap]\.?m)(?![\p{L}\p{N}'’]))/iu;
/** "2 coffee stops": a small whole number with a plural, at once or after one more word. */
const COUNTED = /^(?:1?\d)\s+(?:\p{L}+\s+)?\p{L}{2,}s(?!\p{L})/iu;
const TWO_DECIMALS = /\.\d[^]*\.\d/;

interface Pair {
  start: number;
  end: number;
  /** Where its two numbers begin. */
  first: number;
  last: number;
  isFull: boolean;
}

/**
 * Replaces every pair that `pattern` finds and `isPair` accepts. Each number is tried with the one
 * after it, so an earlier number never hides a pair. A price, a measure or a count is no half of
 * one, and neither is a whole number beside a pair of two decimals: "Stop 1: 49.57, -55.73".
 */
function replacePairs(
  text: string,
  replacement: string,
  pattern: RegExp,
  isPair: (pair: string, at: number, text: string) => boolean,
): string {
  const found: Pair[] = [];
  const search = new RegExp(pattern);
  for (let match = search.exec(text); match; match = search.exec(text)) {
    const start = match.index;
    const [pair] = match;
    const end = start + pair.length;
    const numbers = [...pair.matchAll(/\d+(?:\.\d+)?/g)];
    const first = start + (numbers[0]?.index ?? 0);
    const last = start + (numbers.at(-1)?.index ?? 0);
    search.lastIndex = first + (numbers[0]?.[0].length ?? 1);
    const isOther =
      CURRENCY_BEFORE.test(text.slice(Math.max(0, first - 5), first)) ||
      UNIT_AFTER.test(text.slice(end, end + 20)) ||
      (!/[-+−]/.test(text[last - 1] ?? '') && COUNTED.test(text.slice(last, last + 60)));
    if (isOther || !isPair(pair, start, text)) continue;
    found.push({ start, end, first, last, isFull: TWO_DECIMALS.test(pair) });
  }
  const pairs = found.filter(({ isFull, first, last }, i) => {
    const [before, after] = [found[i - 1], found[i + 1]];
    const isBesideFull =
      (before?.isFull && before.last === first) || (after?.isFull && after.first === last);
    return isFull || !isBesideFull;
  });
  let [result, done] = ['', 0];
  for (const { start, end } of pairs) {
    if (start >= done) result += text.slice(done, start) + replacement;
    done = Math.max(done, end);
  }
  return result + text.slice(done);
}

// Control characters and bidirectional overrides, which can disguise what a name says.
const CONTROL = /[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu;
const MAX_LENGTH = 80;

export function replaceForbidden(text: string, replacement: string): string {
  // Compatibility forms and invisible characters could hide a link, so look behind them.
  // NFKC would turn the signs people type for degrees and minutes into letters and spaces.
  const folded = text
    .replace(/[º˚]/g, '°')
    .replace(/´/g, "'")
    .normalize('NFKC')
    .replace(/\p{Cf}/gu, '');
  const replaced = replaceIn(folded, replacement);
  return replaced === folded ? text : replaced;
}

export function hasForbiddenContent(text: string): boolean {
  return replaceForbidden(text, '\0') !== text;
}

function replaceIn(text: string, replacement: string): string {
  let rest = replacePairs(text, replacement, HEMISPHERE_PAIR, isCoordinate);
  rest = replacePairs(rest, replacement, DEGREE_PAIR, () => true);
  rest = replacePairs(
    rest,
    replacement,
    COORDINATE_PAIR,
    (pair) => LOOKS_PRECISE.test(pair) && pair.includes('.'),
  );
  return FORBIDDEN.reduce((kept, pattern) => kept.replace(pattern, replacement), rest);
}

/** A third-party name or address, ready to show and to send to the model. */
export function sanitizePlaceText(text: string): string {
  return replaceForbidden(text.replace(CONTROL, ' '), ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_LENGTH)
    .trimEnd();
}

export function sanitizePlace<T extends { name: string; shortAddress?: string }>(place: T): T {
  return {
    ...place,
    name: sanitizePlaceText(place.name) || 'Unnamed place',
    shortAddress: place.shortAddress && (sanitizePlaceText(place.shortAddress) || undefined),
  };
}
