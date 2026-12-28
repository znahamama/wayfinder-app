// @vitest-environment jsdom
// The focus frame is for the keyboard. After a click there is none, wherever the focus goes.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { watchInputMode } from '../../src/ui/inputMode';
import { css, rule } from './helpers';

let stop: () => void;
beforeEach(() => {
  document.body.innerHTML = '<button>Go</button><input /><textarea></textarea>';
  stop = watchInputMode();
});
afterEach(() => stop());

const at = (selector: string) => document.querySelector(selector) ?? document.body;
const click = () => at('button').dispatchEvent(new Event('pointerdown', { bubbles: true }));
const key = (name: string, target = 'button', more: KeyboardEventInit = {}) =>
  at(target).dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, ...more }));
const framed = () => !document.documentElement.hasAttribute('data-pointer');

describe('the focus frame', () => {
  it('is left to the browser until something is used', () => {
    expect(framed()).toBe(true);
  });

  it('is off after a click and back with the keyboard', () => {
    click();
    expect(framed()).toBe(false);
    key('Tab');
    expect(framed()).toBe(true);
    click();
    expect(framed()).toBe(false);
  });

  it.each([
    ['Tab', 'input'],
    ['Tab', 'textarea'],
    ['Escape', 'textarea'],
    ['Enter', 'input'],
    ['ArrowDown', 'input'],
    ['Enter', 'button'],
    [' ', 'button'],
  ])('comes back with %j in %s', (name, target) => {
    click();
    key(name, target);
    expect(framed()).toBe(true);
  });

  it.each([
    ['a', 'input', {}],
    ['a', 'textarea', {}],
    ['Enter', 'textarea', {}],
    ['ArrowDown', 'textarea', {}],
    ['Shift', 'button', {}],
    ['c', 'button', { metaKey: true }],
  ])('stays off while %j is typed or held in %s', (name, target, more) => {
    click();
    key(name, target, more);
    expect(framed()).toBe(false);
  });

  it('is hidden by one rule, and the request has its own', () => {
    expect(rule(css('styles/base.css'), ':root[data-pointer] :focus-visible')).toContain(
      'outline: none',
    );
    expect(css('styles/planning.css')).toMatch(
      /:root:not\(\[data-pointer\]\)\s+\.wf-composer label:has/,
    );
  });
});
