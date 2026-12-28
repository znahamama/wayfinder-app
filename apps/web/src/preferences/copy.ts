// The words of the saved preferences, in one place. Each has to stay true of the server.
import { PREFERENCE_EXTRA_MINUTES, type PreferenceInput } from '@wayfinder/shared';

/**
 * What is stored, and for how long. A session ends 30 days after it began, however often it is used
 * (D8), and nobody can reach its user after that. The purge deletes a user 30 days after the last visit.
 */
export const STORED =
  'Your choice, how strict it is and the date of your last change are stored, and for a place only its Google ID and your word for it, until you delete it or until your session in this browser ends, 30 days after it began; the server then deletes it within another 30 days.';
export const PRIVATE =
  'Nothing is saved unless you tap to save it, and what you saved is not sent to the AI assistant. It gets your request, your local time, and the names, short addresses and kinds of the places found, with whether they are open now.';
export const NEXT_PLAN =
  'Used when you describe a trip, and not when you pick the stops yourself. What you ask for in a request always comes first. A change counts from your next plan on.';

interface Kind {
  key: PreferenceInput['key'];
  title: string;
  /** When it is used. */
  used: string;
  field: string;
  /** One value alone is no choice: it is saved or it is not. */
  values: readonly (readonly [value: PreferenceInput['value'], label: string])[];
}

export const PLACES = {
  title: 'Usual destinations',
  used: 'Used only when your request names one, such as "Take me home".',
  expired: 'Not saved. This place has expired, so search for it again.',
};

export const KINDS: readonly Kind[] = [
  {
    key: 'avoid_tolls',
    title: 'Avoid tolls',
    // Google's own words on what it does, and nothing beyond them.
    used: 'Google is asked to avoid toll roads where reasonable. It does not promise a route without them, so this cannot be always required.',
    field: 'Tolls',
    values: [[true, 'Avoid toll roads']],
  },
  {
    key: 'fuel_type',
    title: 'Fuel type',
    used: 'Used only when a trip has a gas station.',
    field: 'Fuel',
    values: [
      ['regular_unleaded', 'Regular unleaded'],
      ['midgrade', 'Midgrade'],
      ['premium', 'Premium'],
      ['diesel', 'Diesel'],
    ],
  },
  {
    key: 'accessibility_need',
    title: 'Accessibility need',
    used: 'Used for every stop and the destination. If it is always required, every stop must report it. A destination that does not report it is still used, with a warning. One that reports that it has none is not.',
    field: 'What you need',
    values: [
      ['wheelchair_entrance', 'Wheelchair-accessible entrance'],
      ['wheelchair_parking', 'Wheelchair-accessible parking'],
    ],
  },
];

export const STRENGTHS = [
  [
    'prefer',
    'Prefer',
    `Under “Fastest”, a plan that meets it can come first when it takes up to ${PREFERENCE_EXTRA_MINUTES} minutes longer.`,
  ],
  ['must', 'Always required', 'Only stops that report it are used, even if no plan is left.'],
] as const;

export const valueLabel = ({ key, value }: Pick<PreferenceInput, 'key' | 'value'>): string =>
  KINDS.find((kind) => kind.key === key)?.values.find(([v]) => v === value)?.[1] ?? String(value);

/** "Diesel, always required". Avoiding tolls has no strength to tell. */
export const inWords = (preference: PreferenceInput): string =>
  preference.key === 'avoid_tolls'
    ? valueLabel(preference)
    : `${valueLabel(preference)}, ${preference.strength === 'must' ? 'always required' : 'preferred'}`;
