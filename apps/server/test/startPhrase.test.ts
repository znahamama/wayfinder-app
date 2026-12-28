// The words that say where a trip starts, read by code alone. When it is not certain, there is none.
import { describe, expect, it } from 'vitest';
import { endsAtDevice, namedStart, startPhrase } from '../src/ai/grounding.js';

describe('a start in the sentence', () => {
  it.each([
    ['Take me from Memorial University to the Avalon Mall', 'Memorial University'],
    ['TAKE ME FROM MEMORIAL UNIVERSITY TO THE AVALON MALL', 'MEMORIAL UNIVERSITY'],
    ['take me from memorial to the mall', 'memorial'],
    ["from St. John's Airport, then the mall", "St. John's Airport"],
    ["Drive me from St. John's to Gander", "St. John's"],
    ['from Café Montréal to the Avalon Mall', 'Café Montréal'],
    ['Take me from the airport to Costco', 'airport'],
    ['Take me from The Rooms to Costco', 'The Rooms'],
    ['Take me from 120 Water Street to the Avalon Mall', '120 Water Street'],
    ['from Tim Hortons on Water Street to Costco', 'Tim Hortons on Water Street'],
    ['from Wal-Mart to the Avalon Mall', 'Wal-Mart'],
    ["I'm at Harbour Mall. Take me to the Avalon Mall and get gas on the way", 'Harbour Mall'],
    ["Starting at St. John's Airport, take me to the mall", "St. John's Airport"],
    ['Leaving from Memorial University to Avalon Mall', 'Memorial University'],
    // At the end of the sentence.
    ['Take me to the Avalon Mall from Memorial University', 'Memorial University'],
    ['I want to get to The Rooms from Memorial University.', 'Memorial University'],
    ['Take me to the Avalon Mall by 5 pm from Memorial University', 'Memorial University'],
    ['Avalon Mall with a gas stop, from Memorial University', 'Memorial University'],
    // With a deadline and a stop.
    ['from Memorial University by 5 to the Avalon Mall and stop for gas', 'Memorial University'],
    [
      'Take me from Memorial University to the Avalon Mall and stop for coffee, I need to be there by 5',
      'Memorial University',
    ],
    ['from Memorial University and stop for coffee, then Avalon Mall', 'Memorial University'],
    // Dictated, without a comma.
    ['from Memorial University I need gas', 'Memorial University'],
    ['starting at Memorial University I need gas first', 'Memorial University'],
    ["from Memorial University we'd like to go to Costco", 'Memorial University'],
    ['from Memorial University I want to go to Costco', 'Memorial University'],
    ["I'm heading from the Delta Hotel to the airport", 'Delta Hotel'],
    ['headed from Costco to the Avalon Mall', 'Costco'],
    // Said twice, it is still one.
    [
      "I'm at Memorial University, take me from Memorial University to Costco",
      'Memorial University',
    ],
  ])('is read: %s', (text, typed) => {
    expect(startPhrase(text)).toMatchObject({ kind: 'name', typed });
    // The assistant's own check knows the start by the same words.
    expect(namedStart(text, [typed])).toBe(typed);
  });

  it.each([
    ['from here to the mall', 'here'],
    ['From my location to Costco', 'my location'],
    ['Take me from my current location to Costco', 'my current location'],
    ['from where I am to the Avalon Mall', 'where I am'],
    ['from where I am I need gas', 'where I am'],
    ['Take me to the Avalon Mall from here', 'here'],
  ])('is the device: %s', (text, typed) => {
    expect(startPhrase(text)).toEqual({ kind: 'device', typed });
  });

  it.each([
    ['from my house to the mall', 'my house'],
    ['from home to work', 'home'],
    ['Take me home from work', 'work'],
    ["I'm at home, take me to Costco", 'home'],
    ["from my mom's house to Costco", "my mom's house"],
  ])('is a word of the user: %s', (text, typed) => {
    expect(startPhrase(text)).toMatchObject({ kind: 'own', typed });
  });

  it.each([
    ['from Port to Port Pharmacy to the Avalon Mall', 'Port', 'Port to Port Pharmacy'],
    ['from Bed and Breakfast Inn to the Avalon Mall', 'Bed', 'Bed and Breakfast Inn'],
  ])('may have "to" or "and" in its name: %s', (text, typed, longer) => {
    expect(startPhrase(text)).toMatchObject({ typed, longer });
  });

  it.each([
    "I'm in need of gas",
    'a gift from Costco',
    'a gift from Costco I need',
    'from what I need to buy take me to the mall',
    'from the hotel I am staying at to the mall',
    'from Memorial University take me to the mall',
    'She is heading from Halifax, take me to the airport',
  ])('is not guessed: %s', (text) => {
    expect(startPhrase(text)).toBeUndefined();
  });

  it.each([
    'from Memorial University to the mall and then to Costco',
    'from Memorial University to Avalon Mall and then to Costco',
    'from Memorial University and go to Costco',
  ])('takes nothing of the way for a part of its name: %s', (text) => {
    expect(startPhrase(text)).toMatchObject({ typed: 'Memorial University' });
    expect(startPhrase(text)).not.toHaveProperty('longer');
  });
});

describe('no start', () => {
  it.each([
    'Take me to the Avalon Mall',
    'I need to be there 20 minutes from now',
    'Take me to Costco, from now on without tolls',
    'The mall is open from 4 to 5',
    'from 4 to 5',
    'Take me to Costco from 4 pm to 5 pm',
    'a gift from Costco',
    'I need to get a gift from Costco',
    'pick up food from Sobeys',
    'Take me to pick up food from Sobeys',
    'Take me to the mall to buy a gift from Costco',
    'Take me to the Avalon Mall with coffee from Tim Hortons',
    'I need to be at the mall',
    'I need to be at the mall by 5',
    "I'm at the mall by 5",
    'the road from the airport is closed',
    'The drive from the airport is closed, take me to Costco',
    'not from home',
    "Don't start from home",
    'She is driving from Halifax, take me to the airport',
    'Meet me at Memorial University',
    "Stop for gas when I'm at Memorial University",
    "I'm in a hurry, take me to the mall",
    "I'm in need of gas",
    'Leaving in 10 minutes to the mall',
    'leaving now, take me to Costco',
    'a coffee shop not far from here',
    'ten minutes from here',
    'from a coffee shop to the mall',
    'from Marks & Spencer to the mall',
    'from Memorial University take me to the mall',
    'from',
    'from to',
    'from 47.5605,-52.7535 to the mall',
    'from https://example.com to the mall',
    // Two of them.
    'from Memorial University to the mall, from Costco to the airport',
    "I'm at work, take me from home to the mall",
  ])('is read in: %s', (text) => {
    expect(startPhrase(text)).toBeUndefined();
  });
});

describe('a trip that would end at the device', () => {
  it.each([
    'Take me from Memorial University to my location',
    'take me to my location',
    'To my current location, please',
    'I want to go to where I am',
    "Bring me to where I'm at",
    'Take me from Port to Port Pharmacy to my location',
    'from here to my location',
    'Take me from the airport to here by 5',
    'Take me to my location and stop for gas on the way, I need to be there by 5',
    'Take me to my location from Memorial University',
    'Take me to the Avalon Mall and back here',
    'Take me to Costco, then back to my location',
    'from Memorial University to Costco and back here',
  ])('is seen: %s', (text) => expect(endsAtDevice(text)).toBe(true));

  it.each([
    // From the device, and not to it.
    'Take me from here to the Avalon Mall',
    'Take me to the Avalon Mall from my location',
    'Take me to the Avalon Mall, starting at my location',
    // Something else goes there, or is near it.
    'Bring me something here',
    'Bring me something to my location',
    'The road from the airport to here is closed, take me to Costco',
    'Drive to here took an hour, take me home',
    'My friend is driving to my location, take me to the mall',
    'My friend went to the mall and back here',
    'Take me to the gas station closest to my location',
    'Take me to a cafe close to here',
    "I'll be back here by 5, take me to the Avalon Mall",
    // Not the end of the trip, or not the position.
    'Take me to my location and then to the Avalon Mall',
    'Take me to my location and the Avalon Mall',
    'Take me to my location, then take me to the mall',
    'Take me to my location history',
    'Take me to my house',
    'Take me to Here Cafe',
    'Take me back to Costco',
    '',
  ])('is not seen: %s', (text) => expect(endsAtDevice(text)).toBe(false));
});
