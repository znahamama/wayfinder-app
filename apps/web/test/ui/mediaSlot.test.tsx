// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Icon } from '../../src/ui/Icon';
import { MediaFrame } from '../../src/ui/MediaFrame';
import { MediaSlot } from '../../src/ui/MediaSlot';
import { cleanup, css, render, rule } from './helpers';

afterEach(cleanup);
const base = css('styles/base.css');

describe('MediaSlot', () => {
  it.each([40, 48, 52, 56] as const)('has a fixed %i px size', (size) => {
    const slot = render(<MediaSlot size={size} category="fuel" />).firstElementChild;
    expect(slot?.className).toContain(`wf-media--${size}`);
    const box = rule(base, `.wf-media--${size}`);
    expect(box).toContain(`width: ${size}px`);
    expect(box).toContain(`height: ${size}px`);
  });

  it('shows a neutral skeleton while loading', () => {
    const slot = render(<MediaSlot size={48} loading />).firstElementChild;
    expect(slot?.className).toBe('wf-media wf-media--48 wf-media--skeleton');
    expect(slot?.getAttribute('aria-hidden')).toBe('true');
    expect(slot?.querySelector('svg')).toBeNull();
  });

  it('shows the category icon on the soft accent', () => {
    const slot = render(<MediaSlot size={56} category="coffee" />).firstElementChild;
    expect(slot?.className).toBe('wf-media wf-media--56 wf-media--tile');
    expect(slot?.querySelector('svg')?.innerHTML).toBe(
      render(<Icon name="coffee" />).querySelector('svg')?.innerHTML,
    );
    expect(rule(base, '.wf-media--tile')).toContain('background: var(--wf-accent-soft)');
  });

  it('falls back to the map pin', () => {
    const pin = renderToStaticMarkup(<Icon name="map-pin" size={20} />);
    for (const category of [undefined, null, 'bakery']) {
      const slot = renderToStaticMarkup(<MediaSlot size={40} category={category} />);
      expect(slot).toContain(pin);
    }
  });

  it('has radius 12, and its shimmer stops with reduced motion', () => {
    expect(rule(base, '.wf-media')).toContain('border-radius: var(--wf-radius-media)');
    expect(rule(base, '.wf-media--skeleton')).toContain('animation: wf-shimmer');
    const reduced = base.slice(base.indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(reduced).toContain('animation: none !important');
  });
});

describe('MediaSlot with an image', () => {
  it('shows the photo with the place name as alt text, and reports a failed load', () => {
    let failed = 0;
    const image = {
      src: 'https://lh3.googleusercontent.com/p=w128',
      alt: 'Avalon Mall',
      onError: () => (failed += 1),
    };
    const slot = render(<MediaSlot size={48} image={image} />).firstElementChild;
    expect(slot?.className).toBe('wf-media wf-media--48 wf-media--image');
    const img = slot?.querySelector('img');
    expect(img?.alt).toBe('Avalon Mall');
    expect(img?.getAttribute('referrerpolicy')).toBe('no-referrer');
    img?.dispatchEvent(new Event('error'));
    expect(failed).toBe(1);
  });
});

describe('MediaFrame', () => {
  it.each([
    ['16:9', 'wf-frame--wide', 'aspect-ratio: 16 / 9'],
    ['3:1', 'wf-frame--banner', 'aspect-ratio: 3 / 1'],
  ] as const)('keeps a %s frame', (aspect, className, ratio) => {
    const frame = render(<MediaFrame aspect={aspect} category="coffee" />).firstElementChild;
    expect(frame?.className).toContain(className);
    expect(frame?.className).toContain('wf-media--tile');
    expect(frame?.getAttribute('aria-hidden')).toBe('true');
    expect(rule(base, `.${className}`)).toContain(ratio);
  });

  it('has the skeleton while loading, and then the photo', () => {
    expect(render(<MediaFrame aspect="16:9" loading />).firstElementChild?.className).toContain(
      'wf-media--skeleton',
    );
    const image = {
      src: 'https://lh3.googleusercontent.com/p=w800',
      alt: 'Mall',
      onError: () => {},
    };
    const frame = render(<MediaFrame aspect="16:9" image={image} />).firstElementChild;
    expect(frame?.querySelector('img')?.alt).toBe('Mall');
  });
});
