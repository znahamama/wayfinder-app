// @vitest-environment jsdom
// Production: no status bar, and one health call on load that decides a banner. Start also asks for
// the trips, to lead back to one that is still running.
import type { ReactNode } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetSession } from '../src/api';
import { UNREACHABLE } from '../src/ProductionHealth';

vi.mock('@vis.gl/react-google-maps', () => ({
  __resetModuleState: () => undefined,
  APIProvider: (props: { children: ReactNode }) => props.children,
  Map: (props: { children: ReactNode }) => <div data-testid="map">{props.children}</div>,
  AdvancedMarker: () => null,
  Polyline: () => null,
  useMap: () => null,
  useMapsLibrary: () => null,
}));

let root: Root | undefined;
let calls: string[];

/** The App, as a build with `DEV` set to this value renders it. */
async function mount(dev: boolean, health: () => Promise<Response>) {
  vi.stubEnv('DEV', dev);
  vi.stubEnv('VITE_GOOGLE_MAPS_BROWSER_KEY', 'test-key');
  vi.resetModules();
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) => {
      calls.push(path);
      if (path === '/api/v1/health') return health();
      if (path === '/api/v1/me') return Response.json({ userId: 'u', sessionId: 's' });
      return Response.json({}, { status: 404 });
    }),
  );
  const { App } = await import('../src/App');
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement('div');
  document.body.replaceChildren(container);
  root = createRoot(container);
  act(() => root?.render(<App />));
  for (let i = 0; i < 10; i++) await act(() => new Promise((r) => setTimeout(r, 0)));
}

beforeEach(() => resetSession());
afterEach(() => {
  act(() => root?.unmount());
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const ok = () => Promise.resolve(Response.json({ status: 'ok', db: 'ok' }));
const banner = () =>
  [...document.querySelectorAll('[role=alert]')].find((el) => el.textContent === UNREACHABLE);

describe('a production build', () => {
  it('makes exactly one health call on load and shows nothing when it answers', async () => {
    await mount(false, ok);
    expect(calls).toEqual(['/api/v1/health', '/api/v1/me', '/api/v1/trips']);
    expect(banner()).toBeUndefined();
    expect(document.querySelector('.wf-dev-status')).toBeNull();
    expect(document.body.textContent).not.toContain('API:');
    expect(document.querySelector('[data-testid=fault]')).toBeNull();
  });

  it.each([
    ['answers with an error', () => Promise.resolve(Response.json({}, { status: 503 }))],
    ['cannot be reached', () => Promise.reject(new TypeError('network down'))],
  ])('says so when the server %s', async (_, health) => {
    await mount(false, health);
    expect(calls.filter((path) => path === '/api/v1/health')).toHaveLength(1);
    expect(banner()).toBeDefined();
    expect(UNREACHABLE).toBe(
      "Can't reach Wayfinder right now. Check your connection and try again.",
    );
  });
});

describe('a development build', () => {
  it('still has the status bar, and no production banner', async () => {
    await mount(true, ok);
    expect(document.querySelector('.wf-dev-status')?.textContent).toContain('API: ok (db ok)');
    expect(calls.filter((path) => path === '/api/v1/health')).toHaveLength(1);
    expect(banner()).toBeUndefined();
  });

  it('has a label and no user ID in the bar', async () => {
    await mount(true, ok);
    const bar = document.querySelector('.wf-dev-status');
    expect(bar?.textContent).toBe('DevelopmentAPI: ok (db ok)');
  });
});
