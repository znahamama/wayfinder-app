// @vitest-environment jsdom
// Speaking the request: the words go into the field after what is there, nothing is sent, and what
// the user typed is never lost. In the real App, with a browser that hears what a test says.
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { append } from '../../src/voice/speech';
import { LISTEN_MS, STOP_MS } from '../../src/voice/useVoice';
import { fuelCafePlan } from '../fixtures/increment2';
import { hasButton, mountApp, pass, press, text, unmountApp } from '../navigationHelpers';
import { css, rule } from '../ui/helpers';
import { begins, ends, FakeSpeech, fails, hears, results, speech } from '../voiceHelpers';
import { composer, pickStart, planningApi, type } from './planningHelpers';

vi.mock('@vis.gl/react-google-maps', async () => (await import('../map/mapMock')).mapMock());

const NOTICE = 'Your browser may send your voice to its speech service. Wayfinder stores no audio.';
const NOTHING = "Didn't catch that. Try again.";
const CUT = 'Only 500 characters fit. The rest was left out.';

const mic = () => document.querySelector<HTMLButtonElement>('.wf-voice');
const pressMic = async () => {
  act(() => mic()?.click());
  await pass();
};
const line = () => document.querySelector('.wf-voice-line')?.textContent ?? null;
const pressed = () => mic()?.getAttribute('aria-pressed');
const announced = () => document.getElementById('wf-announce')?.textContent;

let api: ReturnType<typeof planningApi>;
beforeEach(() => {
  FakeSpeech.install();
  api = planningApi(fuelCafePlan());
});
afterEach(unmountApp);

async function open() {
  mountApp();
  await pickStart();
}
/** Agreed, and listening. */
async function listen(typed = '') {
  await open();
  if (typed) type(composer(), typed);
  await pressMic();
  await press('Use voice');
  begins();
}

describe('the button', () => {
  it('is not there in a browser that cannot listen', async () => {
    vi.stubGlobal('webkitSpeechRecognition', undefined);
    await open();
    expect(mic()).toBeNull();
    expect(composer()?.closest('label')?.nextElementSibling).toBeNull(); // no room is kept for it
  });

  it('is by the field, has a name, and leaves the name of the field alone', async () => {
    await open();
    expect(mic()?.getAttribute('aria-label')).toBe('Speak your trip');
    expect(mic()?.previousElementSibling).toBe(composer()?.closest('label'));
    expect(composer()?.closest('label')?.textContent).toBe('Describe your trip');
    expect(pressed()).toBe('false');
    expect(rule(css('styles/planning.css'), '.wf-voice')).not.toMatch(/width|height/); // 44 px
  });

  it('is still with reduced motion', () => {
    const calm = css('styles/planning.css').split('@media (prefers-reduced-motion: reduce)').at(-1);
    expect(rule(calm ?? '', '.wf-voice--listening')).toContain('animation: none');
  });
});

describe('the notice', () => {
  it('comes before the first use, and nothing listens until the user agrees', async () => {
    await open();
    await pressMic();
    expect(document.querySelector('.wf-voice-notice > p')?.textContent).toBe(NOTICE);
    expect(document.activeElement?.textContent).toBe('Use voice');
    expect(FakeSpeech.all).toHaveLength(0);
    await press('Use voice');
    expect(FakeSpeech.all).toHaveLength(1);
    expect(speech().start).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(mic());
    expect(text()).not.toContain(NOTICE);
  });

  it('closes with "Not now", and comes again the next time', async () => {
    await open();
    await pressMic();
    await press('Not now');
    expect(text()).not.toContain(NOTICE);
    expect(document.activeElement).toBe(mic());
    await pressMic();
    expect(text()).toContain(NOTICE);
    expect(FakeSpeech.all).toHaveLength(0);
  });

  it('is not repeated once agreed, and nothing about it is stored', async () => {
    const stored = vi.spyOn(Storage.prototype, 'setItem');
    await listen();
    hears('to the mall.');
    ends();
    await pressMic();
    expect(text()).not.toContain(NOTICE);
    expect(FakeSpeech.all).toHaveLength(2);
    // Only the words, for a reload of this tab.
    expect(new Set(stored.mock.calls.map(([key]) => key))).toEqual(new Set(['wayfinder.request']));
  });
});

describe('listening', () => {
  it('says so only once the browser listens', async () => {
    await open();
    await pressMic();
    await press('Use voice');
    expect([pressed(), line()]).toEqual(['true', null]);
    begins();
    expect([pressed(), line()]).toEqual(['true', 'Listening…']);
    expect(speech()).toMatchObject({ interimResults: true, continuous: false });
    expect(speech().lang).toBe(navigator.language);
  });

  it('shows the words as they come, and leaves them there without sending anything', async () => {
    await listen();
    const before = api.calls.length;
    hears('take me');
    expect(composer()?.value).toBe('take me');
    hears('take me to the mall.', ' and get');
    expect(composer()?.value).toBe('take me to the mall and get');
    hears('take me to the mall.', ' and get gas.');
    ends();
    await pass(LISTEN_MS + STOP_MS);
    expect(composer()?.value).toBe('take me to the mall and get gas');
    expect([pressed(), line()]).toEqual(['false', null]);
    expect(api.calls).toHaveLength(before);
    expect(hasButton('Plan trip')).toBe(true);
  });

  it('adds to what was typed, and to what was said before', async () => {
    await listen('To the mall');
    hears('with gas.');
    ends();
    await pressMic();
    begins();
    hears('and coffee.');
    ends();
    expect(composer()?.value).toBe('To the mall with gas and coffee');
  });

  it('puts the cursor after the last word', async () => {
    await listen();
    hears('to the mall.');
    ends();
    expect(document.activeElement).toBe(composer());
    expect(composer()?.selectionStart).toBe('to the mall'.length);
  });

  it('leaves the focus where the user went meanwhile', async () => {
    await listen();
    const elsewhere = document.querySelector<HTMLElement>('.wf-example');
    act(() => elsewhere?.focus());
    hears('to the mall.');
    ends();
    expect(document.activeElement).toBe(elsewhere);
  });

  it('stops when it is pressed again, and still takes the last words', async () => {
    await listen();
    hears('to the');
    await pressMic();
    expect(speech().stop).toHaveBeenCalledOnce();
    expect(speech().abort).not.toHaveBeenCalled();
    hears('to the mall.');
    ends();
    expect(composer()?.value).toBe('to the mall');
  });

  it('stops after 15 seconds, also when the browser does not say that it ended', async () => {
    await listen();
    hears('to the mall');
    await pass(LISTEN_MS - 1);
    expect(speech().stop).not.toHaveBeenCalled();
    await pass(1);
    expect(speech().stop).toHaveBeenCalledOnce();
    expect(pressed()).toBe('true');
    await pass(STOP_MS);
    expect(speech().abort).toHaveBeenCalledOnce();
    expect([pressed(), composer()?.value]).toEqual(['false', 'to the mall']);
  });

  it('never goes over 500 characters, says so, and keeps what was typed whole', async () => {
    const typed = 'a'.repeat(490);
    await listen(typed);
    hears('twelve letters.');
    expect(composer()?.value).toBe(`${typed} twelve le`);
    expect(line()).toBe(CUT);
    ends();
    expect([line(), announced()]).toEqual([CUT, CUT]);
  });
});

describe('when it does not work', () => {
  it.each([
    ['not-allowed', 'Microphone is blocked. You can type instead.'],
    ['no-speech', NOTHING],
    ['network', "Voice isn't available right now."],
    ['service-not-allowed', "Voice isn't available right now."],
    ['audio-capture', "Voice isn't available right now."],
  ])('says in one line what happened: %s', async (error, message) => {
    await listen('To the mall');
    fails(error);
    ends();
    expect([line(), announced(), pressed()]).toEqual([message, message, 'false']);
    expect(composer()?.value).toBe('To the mall');
    // The next try starts clean.
    await pressMic();
    expect([line(), announced()]).toEqual([null, '']);
  });

  it('says that nothing was heard when it just ends', async () => {
    await listen('To the mall');
    ends();
    expect([line(), composer()?.value]).toEqual([NOTHING, 'To the mall']);
  });

  it('drops only the words that were not settled', async () => {
    await listen('To the mall');
    hears('with gas.', ' and cough');
    fails('network');
    expect(composer()?.value).toBe('To the mall with gas');
    // No end comes after it.
    await pass(STOP_MS);
    expect([pressed(), line()]).toEqual(['false', "Voice isn't available right now."]);
  });

  it('survives a browser that refuses to start', async () => {
    FakeSpeech.refuses = true;
    await open();
    await pressMic();
    await press('Use voice');
    expect([pressed(), line()]).toEqual(['false', "Voice isn't available right now."]);
  });
});

describe('going on in another way', () => {
  /** Whatever the browser had still to say comes after `leave`. */
  async function late(leave: () => unknown) {
    const { onresult, onend } = speech();
    await leave();
    await pass();
    act(() => {
      onresult?.(results(['something else.']));
      onend?.({});
    });
    await pass();
    expect(speech().abort).toHaveBeenCalledOnce();
  }

  it('typing ends it, and the typed text wins', async () => {
    await listen();
    hears('to the mall');
    await late(() => type(composer(), 'to the hill'));
    expect([composer()?.value, pressed()]).toEqual(['to the hill', 'false']);
  });

  it('so does an example', async () => {
    await listen();
    const example = 'Get me to Signal Hill in 40 minutes with a gas stop';
    await late(() => press(example));
    expect(composer()?.value).toBe(example);
  });

  it('"Plan trip" sends what is on screen, and late words do not undo it', async () => {
    await listen();
    hears('to the mall');
    let answer: (response: Response) => void = () => undefined;
    api.answer = () => new Promise<Response>((resolve) => (answer = resolve));
    await late(() => press('Plan trip'));
    expect(api.sent('/ai/plan-turn').map(({ body }) => (body as { text: string }).text)).toEqual([
      'to the mall',
    ]);
    answer(Response.json(fuelCafePlan()));
    await pass();
    expect(hasButton('Review trip')).toBe(true);
  });

  it.each(['History', 'Pick stops yourself'])('"%s" ends it, and the text stays', async (label) => {
    await listen();
    hears('to the mall');
    await late(() => press(label));
    expect(composer()?.value).toBe('to the mall');
    expect([pressed(), line()]).toEqual(['false', null]);
  });

  it('so does leaving the page', async () => {
    await listen();
    const { abort } = speech();
    unmountApp();
    expect(abort).toHaveBeenCalledOnce();
  });
});

it('puts one space between what is there and what is added', () => {
  expect(append('', ' to the mall ')).toBe('to the mall');
  expect(append('To', 'the mall')).toBe('To the mall');
  expect(append('To ', ' the mall')).toBe('To the mall');
  expect(append('To\n', 'the mall')).toBe('To\nthe mall');
  expect(append('To  ', '  ')).toBe('To  ');
});
