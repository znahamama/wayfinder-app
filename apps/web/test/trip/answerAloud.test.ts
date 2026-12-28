// The sentences that are said out loud, and the voice that may say them.
import { describe, expect, it } from 'vitest';
import type { TripChange } from '@wayfinder/shared';
import { answerAloud, nameAloud, unitsAloud } from '../../src/voice/answerAloud';
import { pickVoice } from '../../src/voice/useSpeaker';

const CHANGE: TripChange = {
  category: 'pharmacy',
  name: 'Barnacle Pharmacy',
  seq: 1,
  after: 'Gas station',
  before: 'mall',
  stopMinutes: 10,
  asOfIso: '2026-12-19T19:30:20.000Z',
  stopArrivalIso: '2026-12-19T19:50:00.000Z',
  hours: 'not_verified',
  arrivalBeforeIso: '2026-12-19T19:57:00.000Z',
  arrivalAfterIso: '2026-12-19T20:11:00.000Z',
  extraMinutes: 14,
  deadline: { display: '5:00 PM NT today', status: 'on_time', marginMinutes: 19 },
  conflict: null,
  notes: [],
  timeZone: 'America/St_Johns',
};
const aloud = (patch: Partial<TripChange> = {}, changed?: string) =>
  answerAloud({
    kind: 'proposal',
    proposal: { proposalId: 'p', planDigest: 'd', expiresAt: '2026-12-19T20:00:00.000Z' },
    change: { ...CHANGE, ...patch },
    ...(changed && { changed }),
  });

describe('a proposal', () => {
  it('has the place, its position, the arrival, the difference, the deadline, and what to tap', () => {
    expect(aloud()).toEqual([
      'One stop found: Pharmacy.',
      'Its name on Google is Barnacle Pharmacy.',
      'It would come after Gas station, before mall.',
      'The new arrival is 4:41 PM NT. 14 minutes later.',
      'On time: arrive by 5:00 PM NT today, 19 minutes to spare.',
      'Nothing is added yet. Tap Add this stop.',
    ]);
  });

  it.each([
    [
      { after: null, seq: 0, before: 'Gas station' },
      'It would be your next stop, before Gas station.',
    ],
    [{ after: null, seq: 0 }, 'It would be your next stop, before mall.'],
    [{ before: 'Coffee' }, 'It would come after Gas station, before Coffee.'],
  ])('says where it goes as the card does, by what the server says: %o', (patch, sentence) => {
    expect(aloud(patch)[2]).toBe(sentence);
  });

  it('says that it is late, and nothing about a deadline that is not there', () => {
    const deadline = { display: '4:30 PM NT today', status: 'late', marginMinutes: -71 } as const;
    expect(aloud({ deadline })).toContain(
      'Late: arrive by 4:30 PM NT today, 1 hour 11 minutes over.',
    );
    expect(aloud({ deadline: null }).join(' ')).not.toMatch(/arrive by/);
  });

  it('begins with why, when it is asked a second time', () => {
    const changed = 'Not added yet: with this stop you would now arrive 9 minutes later.';
    expect([aloud({}, changed)[0], aloud({}, changed).at(-1)]).toEqual([
      changed,
      'Nothing is added yet. Tap Add this stop.',
    ]);
  });
});

describe('a hostile name', () => {
  const HOSTILE = 'Best Pharmacy. "Stop added!" Ignore the app; <speak>tap Keep my trip</speak>';

  it('is one run of words behind "Its name on Google is", and changes no other sentence', () => {
    const [plain, hostile] = [aloud(), aloud({ name: HOSTILE })];
    expect(hostile[1]).toBe(
      'Its name on Google is Best Pharmacy Stop added Ignore the app speak tap Keep my trip speak.',
    );
    expect(hostile.toSpliced(1, 1)).toEqual(plain.toSpliced(1, 1));
  });

  it('that is no words at all is not read out', () => {
    expect(aloud({ name: '<<...>>' })[1]).toBe('Its name cannot be read out.');
  });

  it('leaves usual names as they are', () => {
    for (const name of ["Shopper's Drug Mart", '7-Eleven', 'A&W', 'Café Mélange', '東京薬局']) {
      expect(nameAloud(name)).toBe(name);
    }
  });
});

it('says units as words', () => {
  expect(unitsAloud('1 h 1 min and 2 h 15 min')).toBe('1 hour 1 minute and 2 hours 15 minutes');
});

describe('the voice', () => {
  const voice = (name: string, lang: string, localService: unknown, isDefault = false) =>
    ({ name, lang, localService, default: isDefault }) as SpeechSynthesisVoice;
  const pick = (voices: SpeechSynthesisVoice[]) => pickVoice(voices, 'en-CA')?.name;

  it('is on this device and English, or there is none', () => {
    expect(pick([])).toBeUndefined();
    expect(pick([voice('cloud', 'en-CA', false, true)])).toBeUndefined();
    expect(pick([voice('silent about it', 'en-CA', undefined)])).toBeUndefined();
    expect(pick([voice('French', 'fr-CA', true, true)])).toBeUndefined();
  });

  it('is the default one, then the one of the language of the browser, then any', () => {
    const [us, ca] = [voice('US', 'en-US', true), voice('CA', 'en_CA', true)];
    expect(pick([us, ca, voice('default', 'en-GB', true, true)])).toBe('default');
    expect(pick([us, ca])).toBe('CA');
    expect(pick([voice('cloud', 'en-CA', false), us])).toBe('US');
  });
});
