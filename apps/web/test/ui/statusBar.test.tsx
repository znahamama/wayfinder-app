// @vitest-environment jsdom
// A badge keeps its own colours inside the status line, whose own text is quiet.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';

afterEach(() => document.body.replaceChildren());

describe('the status line', () => {
  it('leaves the colours of a badge alone', () => {
    const style = document.createElement('style');
    // jsdom does not resolve custom properties, so the token values go in first.
    const tokens = new Map(
      [...readFileSync('src/styles/tokens.css', 'utf8').matchAll(/(--wf-[\w-]+):\s*([^;]+);/g)].map(
        ([, name, value]) => [name, value] as [string, string],
      ),
    );
    style.textContent = (
      readFileSync('src/styles.css', 'utf8') + readFileSync('src/styles/devStatus.css', 'utf8')
    ).replace(/var\((--wf-[\w-]+)\)/g, (_, name: string) => tokens.get(name) ?? '');
    document.body.innerHTML = `
      <header class="wf-dev-status"><span id="name">Development</span>
        <strong id="inside" class="badge badge-simulated">Simulated fault: places_down</strong></header>
      <strong id="outside" class="badge badge-simulated">Simulated GPS</strong>`;
    document.body.append(style);
    const colours = (id: string) => {
      const { color, backgroundColor } = getComputedStyle(document.getElementById(id) as Element);
      return { color, backgroundColor };
    };
    expect(colours('inside')).toEqual(colours('outside'));
    // White on ink, not the ink of the status line's own text.
    expect(colours('inside')).toEqual({
      color: 'rgb(255, 255, 255)',
      backgroundColor: 'rgb(29, 33, 37)',
    });
    expect(colours('name').color).toBe('rgb(91, 98, 107)');
  });
});
