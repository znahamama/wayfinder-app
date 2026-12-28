// The app plans for leaving now. A later time of leaving is not used, and the answer says so once.
import { describe, expect, it } from 'vitest';
import { departureNote, unusedTimeNote } from '../src/ai/templates.js';
import { SEARCH, SOLVE, expectKind, intent, planner } from './aiHelpers.js';

const notesOf = async (text: string, recorded: Record<string, unknown> = {}) => {
  const record = intent([], null, 'Puffin Plaza', recorded);
  const { run } = planner({ script: [{ tools: [record, SEARCH] }, { tools: [SOLVE] }] });
  return expectKind(await run({ text }), 'plan').notes;
};

describe('a time in the request that the plan does not use', () => {
  it('has its own sentence when it is of leaving', () => {
    expect(departureNote('9 PM')).toBe("9 PM wasn't used: the app can only plan for leaving now.");
    expect(departureNote('half nine')).toMatch(/^Half nine wasn't used/);
  });

  it.each([
    ['Leave at 9 PM for Puffin Plaza', '9 PM'],
    ["tonight around 9 I'm heading to Puffin Plaza", '9 PM'],
    ["Tonight around 9, I'm heading to Puffin Plaza", '9 PM'],
    ["at 9 I'm leaving for Puffin Plaza", '9'],
    ["I'm leaving around 9 for Puffin Plaza", '9'],
    ['heading out at 9:30 to Puffin Plaza', '9:30'],
    ['Leave after 9 PM for Puffin Plaza', '9 PM'],
    ['Leave at noon for Puffin Plaza', 'noon'],
    ['Leave tomorrow at 9 am for Puffin Plaza', '9 am'],
    ['Leave at 9 PM for Puffin Plaza, so leaving at 9', '9 PM'],
  ])('says that the app plans for now: %s', async (text, time) => {
    expect(await notesOf(text)).toEqual([departureNote(time)]);
  });

  it.each([
    ['Puffin Plaza, my flight is at 9 PM', '9 PM'],
    ['Take me to Puffin Plaza at 9 PM', '9 PM'],
    ['around 9 tonight take me to Puffin Plaza', '9'],
  ])('is quoted when it is not clear what it belongs to: %s', async (text, time) => {
    expect(await notesOf(text)).toEqual([unusedTimeNote(time)]);
  });

  it.each([
    'Take me to Puffin Plaza, it closes at 9',
    'Take me to Puffin Plaza, at 9 it closes',
    'Take me to Puffin Plaza, they open at 9 am',
    'My shift starts at 9, take me to Puffin Plaza',
    'My bus is leaving at 9, take me to Puffin Plaza',
    'Leave now for Puffin Plaza',
    'Leaving right now for Puffin Plaza',
    'Take me to Puffin Plaza tonight with 5 people',
  ])('is not mentioned when it is of something else: %s', async (text) => {
    expect(await notesOf(text)).toEqual([]);
  });

  it.each([
    'Take me to Puffin Plaza by 5 PM',
    'Take me to Puffin Plaza at 5 PM',
    'Leave now and be at Puffin Plaza by 5 PM',
    'Leaving now for Puffin Plaza by 5 PM',
  ])('is not mentioned when it is the deadline: %s', async (text) => {
    const recorded = { arrival_deadline_local: '17:00', deadline_strength: 'must' };
    expect(await notesOf(text, recorded)).toEqual([]);
  });

  it('is told beside a deadline', async () => {
    const recorded = { arrival_deadline_local: '17:00', deadline_strength: 'must' };
    expect(await notesOf('Leave at 4 PM for Puffin Plaza, be there by 5 PM', recorded)).toEqual([
      departureNote('4 PM'),
    ]);
  });
});
