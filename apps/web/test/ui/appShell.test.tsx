// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppShell } from '../../src/ui/AppShell';
import { cleanup, css, render, rule } from './helpers';

afterEach(cleanup);

/** The rules from a width on that are for the floating panel. */
function floating(from: number): string {
  const block = css('styles/base.css')
    .split('@media ')
    .find(
      (part) => part.startsWith(`(min-width: ${from}px)`) && part.includes('.wf-shell--floating'),
    );
  if (!block) throw new Error(`Nothing floats from ${from} px`);
  return block.slice(block.indexOf('{') + 1);
}

describe('AppShell', () => {
  it('has the same parts in the same order when the panel floats over the map', () => {
    const view = render(
      <AppShell layout="floating" panel={<p>Panel</p>} map={<div>Map view</div>} action="Go" />,
    );
    const shell = view.firstElementChild;
    expect(shell?.className).toBe('wf-shell wf-shell--with-action wf-shell--floating');
    expect([...(shell?.children ?? [])].map((c) => c.className)).toEqual([
      'wf-shell-panel',
      'wf-shell-map',
    ]);
    expect(view.querySelector('main .wf-shell-action')?.textContent).toBe('Go');
  });

  it('floats the panel over a map that fills the window, above what Google has at the bottom', () => {
    const tablet = floating(768);
    const map = rule(tablet, '.wf-shell--floating > .wf-shell-map');
    const panel = rule(tablet, '.wf-shell--floating > .wf-shell-panel');
    for (const part of [map, panel]) expect(part).toContain('grid-area: stage');
    expect(map).toContain('border-radius: 0');
    expect(panel).toContain('--wf-panel-gap: 12px');
    // Solid white, so that no name on the map shines through.
    expect(panel).toContain('background: var(--wf-surface);');
    expect(panel).toContain('calc(48px + env(safe-area-inset-bottom))');
    const desktop = rule(floating(1024), '.wf-shell--floating > .wf-shell-panel');
    expect(desktop).toContain('--wf-panel-gap: 16px');
    expect(desktop).toContain('margin-bottom: calc(52px + env(safe-area-inset-bottom))');
  });

  it('keeps everything in the map below the panel, also a message with a z-index of its own', () => {
    // jsdom does not paint. That a click reaches the panel is in the browser tests, without a key.
    const tablet = floating(768);
    const level = (part: string) => {
      const found = /\sz-index: (\d+);/.exec(rule(tablet, `.wf-shell--floating > ${part}`));
      if (!found) throw new Error(`${part} has no z-index`);
      return Number(found[1]);
    };
    // A number, and not "auto", makes a stacking context of a positioned element.
    expect(rule(css('styles/base.css'), '.wf-shell-map')).toContain('position: relative');
    expect(level('.wf-shell-map')).toBe(0);
    expect(level('.wf-shell-panel')).toBeGreaterThan(level('.wf-shell-map'));
  });

  it('has the message for a missing key in the middle, where the top bar does not cover it', () => {
    const message = [...floating(768).matchAll(/([^{}]+)\{([^}]*)\}/g)].find(
      ([, selector]) => selector?.trim() === '.wf-shell--floating .wf-shell-map > .error-banner',
    )?.[2];
    expect(message).toMatch(/display: flex;\s+align-items: center;\s+justify-content: center;/);
    expect(message).toContain('height: 100%');
  });

  it('has the composer of Start over the same map, and lets the pointer through beside it', () => {
    const block = css('styles/base.css')
      .split('@media ')
      .find((part) => part.startsWith('(min-width: 768px)') && part.includes('.wf-shell--start'));
    const start = (block ?? '').slice((block ?? '').indexOf('{') + 1);
    const map = rule(start, '.wf-shell--start > .wf-shell-map');
    const panel = rule(start, '.wf-shell--start > .wf-shell-panel');
    for (const part of [map, panel]) expect(part).toContain('grid-area: stage');
    expect(map).toContain('z-index: 0');
    expect(panel).toContain('z-index: 1');
    expect(panel).toContain('pointer-events: none');
    expect(panel).toContain('calc(40px + env(safe-area-inset-bottom))');
    // The panel has no colour of its own. The map is seen behind the title too.
    expect(panel).toContain('background: none');
    const parts = css('styles/planning.css');
    for (const part of ['.wf-panel-header > *', '.wf-start-column']) {
      expect(rule(parts, `.wf-shell--start ${part}`)).toContain('pointer-events: auto');
    }
    expect(rule(parts, '.wf-shell--start .wf-start-column')).toContain('overflow-y: auto');
  });

  it('has the message in place of a map right of the composer, and below it on a tablet', () => {
    const messages = css('styles/base.css')
      .split('@media ')
      .filter((part) => part.includes('.wf-shell--start .map-unavailable,'))
      .map((part) => [
        part.slice(0, part.indexOf(' {')),
        /\.wf-shell--start \.wf-shell-map > \.error-banner \{[^}]*?(padding[^;]*);/.exec(part)?.[1],
      ]);
    expect(messages).toEqual([
      [
        '(min-width: 768px)',
        'padding-left: calc(50% + var(--wf-composer-width) / 2 + var(--wf-space-6))',
      ],
      [
        '(min-width: 768px) and (max-width: 1191px)',
        'padding-left: calc(var(--wf-composer-width) + 20px + var(--wf-space-6))',
      ],
      ['(min-width: 768px) and (max-width: 1023px)', 'padding: 0 var(--wf-space-6) 56px'],
    ]);
  });

  it('scrolls only the body of the floating panel and of the card, never the page or the button', () => {
    const tablet = floating(768);
    const body = rule(tablet, '.wf-shell--floating .wf-shell-panel-body');
    expect(body).toContain('overflow-y: auto');
    expect(body).toContain('overscroll-behavior: contain');
    const card = css('styles/live.css');
    expect(card).toMatch(/\n {2}\.wf-planning-card \{[^}]*overflow: hidden/);
    expect(rule(card, '.wf-planning-body')).toContain('overflow-y: auto');
    expect(rule(card, '.wf-planning-foot')).toContain('flex: none');
    expect(css('styles/base.css')).toMatch(
      /@media \(min-width: 768px\) \{\s*body \{\s*overflow: hidden/,
    );
  });

  it('holds hidden words for a screen reader in the panel that scrolls, in both layouts', () => {
    const [, wide = ''] = css('styles/base.css').split(
      /@media \(min-width: 768px\) \{\s*body \{\s*overflow: hidden;\s*\}/,
    );
    // e2e/overlays measures it. jsdom has no layout.
    expect(wide).toMatch(
      /^[^{]*\.wf-shell-panel,\s*\.wf-shell-panel-body \{\s*position: relative;/,
    );
  });

  it('has the header, the panel as main and the map as a region named Map, in that order', () => {
    const view = render(
      <AppShell header={<header>Status</header>} panel={<p>Panel</p>} map={<div>Map view</div>} />,
    );
    const shell = view.firstElementChild;
    expect(shell?.className).toBe('wf-shell');
    expect([...(shell?.children ?? [])].map((c) => c.className)).toEqual([
      'wf-shell-header',
      'wf-shell-panel',
      'wf-shell-map',
    ]);
    expect(view.querySelectorAll('main')).toHaveLength(1);
    expect(view.querySelector('main')?.textContent).toBe('Panel');
    const map = view.querySelector('section');
    expect(map?.getAttribute('aria-label')).toBe('Map');
    expect(map?.textContent).toBe('Map view');
    expect(view.querySelector('.wf-shell-action')).toBeNull();
  });

  it('shows the sticky action slot only when given an action', () => {
    const view = render(
      <AppShell panel={<p>Panel</p>} map={null} action={<button type="button">Confirm</button>} />,
    );
    expect(view.firstElementChild?.className).toBe('wf-shell wf-shell--with-action');
    expect(view.querySelector('.wf-shell-header')).toBeNull();
    const action = view.querySelector('main .wf-shell-action');
    expect(action?.textContent).toBe('Confirm');
  });

  it('measures the whole border box of the action bar, for the room a phone leaves for it', () => {
    let measure: () => void = () => undefined;
    const observe = vi.fn();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(changed: () => void) {
          measure = changed;
        }
        observe = observe;
        disconnect = vi.fn();
      },
    );
    const height = () => document.documentElement.style.getPropertyValue('--wf-action-height');
    const view = render(<AppShell panel={null} map={null} action={<button>Go</button>} />);
    const bar = view.querySelector('.wf-shell-action');
    expect(observe).toHaveBeenCalledWith(bar, { box: 'border-box' });
    vi.spyOn(bar as Element, 'getBoundingClientRect').mockReturnValue({ height: 159 } as DOMRect);
    measure();
    expect(height()).toBe('159px');
    cleanup();
    expect(height()).toBe('');
    vi.unstubAllGlobals();

    // Measured, the safe area is in it already: it is added only to the fallback.
    const phone = css('styles/base.css').split('@media (max-width: 767px)')[1] ?? '';
    for (const selector of [
      'html:has(.wf-shell--with-action)',
      '.wf-shell--with-action .wf-shell-panel-body',
    ]) {
      const room = rule(phone, selector).replace(/\s+/g, ' ');
      expect(room).toMatch(
        /var\( ?--wf-action-height, ?calc\([^;]*env\(safe-area-inset-bottom\)\) ?\)/,
      );
      expect(room.match(/safe-area/g)).toHaveLength(1);
    }
  });

  it('lays out a panel of 400 px and a map to the edges, inset below 1024 px, one column below 768 px', () => {
    const base = css('styles/base.css');
    expect(rule(base, '.wf-shell')).toContain('grid-template-columns: 400px minmax(0, 1fr)');
    expect(rule(base, '.wf-shell')).toContain('height: 100dvh');
    // Square corners; only the bars of the device take room from it.
    expect(rule(base, '.wf-shell-map')).not.toContain('border-radius');
    expect(rule(base, '.wf-shell-map')).toContain(
      'margin: 0 env(safe-area-inset-right) env(safe-area-inset-bottom) 0',
    );
    const tablet = base.slice(base.indexOf('@media (max-width: 1023px)'));
    expect(tablet).toContain('grid-template-columns: 360px minmax(0, 1fr)');
    // 20 px on top; 12 px at the bottom keeps Google's attribution whole.
    expect(rule(tablet, '.wf-shell-map')).toContain('margin: var(--wf-space-3)');
    expect(rule(tablet, '.wf-shell-map')).toMatch(
      /border-radius: var\(--wf-radius-panel\) var\(--wf-radius-panel\) var\(--wf-radius-input\)\s+var\(--wf-radius-input\)/,
    );
    const mobile = base.slice(base.indexOf('@media (max-width: 767px)'));
    expect(mobile).toContain('height: 40dvh');
    expect(mobile).toContain('env(safe-area-inset-bottom)');
    expect(mobile).toContain('position: fixed');
  });

  it('insets the map below 768 px, on an opaque slot that keeps its place and heights', () => {
    const base = css('styles/base.css');
    const mobile = base.slice(base.indexOf('@media (max-width: 767px)'));
    const slot = rule(mobile, '.wf-shell-map');
    expect(slot).toContain('position: sticky');
    expect(slot).toContain('height: 40dvh');
    expect(slot).toContain('padding: var(--wf-space-2) var(--wf-space-2) 0');
    expect(slot).toContain('background: var(--wf-canvas)');

    const sheet = css('styles.css');
    const phone = (selector: string) => {
      const block = sheet
        .split('@media ')
        .find(
          (part) =>
            part.startsWith('(max-width: 767px)') && part.replace(/\s+/g, ' ').includes(selector),
        );
      if (!block) throw new Error(`No phone rule for ${selector}`);
      return rule(block.slice(block.indexOf('{') + 1), selector);
    };
    const corners =
      /border-radius: var\(--wf-radius-card\) var\(--wf-radius-card\) var\(--wf-radius-input\)\s+var\(--wf-radius-input\)/;
    expect(phone('.map-area')).toMatch(corners);
    expect(phone('.map-area')).toContain('overflow: hidden');
    expect(phone('.map-area')).toContain('border: var(--wf-border)');
    // The messages that take the map's place.
    expect(phone('.map-unavailable, .wf-shell-map > .error-banner')).toMatch(corners);
    // From 768 px the shell draws the frame, and the map in it has none of its own.
    expect(rule(sheet, '.map-area')).not.toMatch(/border|overflow/);
  });
});
