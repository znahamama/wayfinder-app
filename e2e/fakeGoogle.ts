// A small stand-in for Google's map, for the browser tests of what stands on it. No key, and nothing is
// asked of Google: its one script is answered with the one below. It draws flat colours, the lines and
// the markers, and has a camera that can turn. The app in front of it is the production build with a key
// that is no key (apps/web/vite.e2e.config.ts).
import path from 'node:path';
import type { Page } from '@playwright/test';
import { WEB_ORIGIN } from './ports.js';

export const MAP_BUILD = path.resolve(
  import.meta.dirname,
  '../node_modules/.cache/wayfinder-e2e-map',
);

/** Runs in the page, so it uses nothing from outside of it. */
function google(): void {
  type Point = { x: number; y: number };
  type At = { lat: number; lng: number };
  type Camera = { center: At; zoom: number; heading: number; tilt: number };
  type Edges = { top: number; right: number; bottom: number; left: number };
  const maps = (window as unknown as { google: { maps: Record<string, unknown> } }).google.maps;

  class Events {
    private readonly runs = new Map<string, Set<(event?: unknown) => void>>();
    addListener(name: string, run: (event?: unknown) => void) {
      const all = this.runs.get(name) ?? new Set();
      this.runs.set(name, all.add(run));
      return { remove: () => void all.delete(run) };
    }
    say(name: string, event?: unknown) {
      for (const run of [...(this.runs.get(name) ?? [])]) run(event);
    }
    forget() {
      this.runs.clear();
    }
  }
  const literal = (at: { lat: unknown; lng: unknown }): At => {
    const read = (value: unknown) =>
      typeof value === 'function' ? Number(value.call(at)) : Number(value);
    return { lat: read(at.lat), lng: read(at.lng) };
  };
  const toWorld = ({ lat, lng }: At): Point => {
    const sin = Math.sin((lat * Math.PI) / 180);
    return {
      x: 256 * (0.5 + lng / 360),
      y: 256 * (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)),
    };
  };
  const toLatLng = ({ x, y }: Point): At => ({
    lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 256))) * 180) / Math.PI,
    lng: (x / 256 - 0.5) * 360,
  });
  const latLng = (at: At) => ({
    lat: () => at.lat,
    lng: () => at.lng,
    toJSON: () => at,
  });

  class FakeMap extends Events {
    camera: Camera;
    readonly layers = new Set<{ draw: () => void }>();
    readonly buttons: HTMLElement;
    readonly svg: SVGSVGElement;
    private idle = 0;
    constructor(
      readonly div: HTMLElement,
      options: { center: At; zoom: number; disableDefaultUI?: boolean },
    ) {
      super();
      this.camera = { center: literal(options.center), zoom: options.zoom, heading: 0, tilt: 0 };
      div.style.position = 'relative';
      div.style.overflow = 'hidden';
      // As on Google's map: what is on it is never over what the app puts above the map.
      div.style.isolation = 'isolate';
      div.style.background = '#efede7';
      div.innerHTML =
        '<svg style="position:absolute;inset:0;width:100%;height:100%;overflow:visible" fill="none" ' +
        'stroke-linecap="round" stroke-linejoin="round"></svg>' +
        '<b data-google="logo" style="position:absolute;left:6px;bottom:3px;font:500 20px Arial;color:#5f6368">Google</b>' +
        '<span data-google="terms" style="position:absolute;right:0;bottom:0;padding:0 6px;font:10px/14px Arial;color:#444;background:#ffffffb0">Map data ©2026 Google &nbsp; Terms</span>' +
        '<button data-google="button" type="button" aria-label="Map camera controls" style="position:absolute;right:10px;bottom:24px;width:40px;height:40px;min-height:0;border:0;border-radius:50%;background:#fff;box-shadow:0 1px 4px #0004"></button>';
      this.svg = div.querySelector('svg')!;
      this.buttons = div.querySelector('[data-google="button"]')!;
      this.setOptions(options);
      div.addEventListener('click', () =>
        this.say('click', { latLng: latLng(this.camera.center) }),
      );
      new ResizeObserver(() => this.draw()).observe(div);
      setTimeout(() => {
        this.say('renderingtype_changed');
        this.say('projection_changed');
        this.say('tilesloaded');
      }, 0);
    }
    setOptions(options: { disableDefaultUI?: boolean }) {
      if ('disableDefaultUI' in options) this.buttons.hidden = options.disableDefaultUI === true;
      this.buttons.style.display = this.buttons.hidden ? 'none' : 'block';
    }
    getDiv = () => this.div;
    getRenderingType = () => 'VECTOR';
    getCenter = () => latLng(this.camera.center);
    getZoom = () => this.camera.zoom;
    getHeading = () => this.camera.heading;
    getTilt = () => this.camera.tilt;
    getBounds = () => null;
    getProjection = () => ({
      fromLatLngToPoint: (at: { lat: unknown; lng: unknown }) => toWorld(literal(at)),
      fromPointToLatLng: (point: Point) => latLng(toLatLng(point)),
    });
    moveCamera(to: Partial<Camera> & { center?: { lat: unknown; lng: unknown } }) {
      const before = this.camera;
      this.camera = { ...before, ...to, center: to.center ? literal(to.center) : before.center };
      this.draw();
      if (before.zoom !== this.camera.zoom) this.say('zoom_changed');
      if (before.heading !== this.camera.heading) this.say('heading_changed');
      this.say('bounds_changed');
      clearTimeout(this.idle);
      this.idle = window.setTimeout(() => this.say('idle'), 40);
    }
    setCenter = (center: At) => this.moveCamera({ center });
    panTo = (center: At) => this.moveCamera({ center });
    setZoom = (zoom: number) => this.moveCamera({ zoom });
    panBy(x: number, y: number) {
      const middle = toWorld(this.camera.center);
      const scale = 2 ** this.camera.zoom;
      this.moveCamera({ center: toLatLng({ x: middle.x + x / scale, y: middle.y + y / scale }) });
    }
    fitBounds(bounds: Bounds | { points?: At[] }, padding: number | Partial<Edges> = 0) {
      const around = (side: keyof Edges) =>
        typeof padding === 'number' ? padding : (padding[side] ?? 0);
      const points = (bounds.points ?? []).map(toWorld);
      if (points.length === 0) return;
      const [xs, ys] = [points.map(({ x }) => x), points.map(({ y }) => y)];
      const [west, east] = [Math.min(...xs), Math.max(...xs)];
      const [north, south] = [Math.min(...ys), Math.max(...ys)];
      const { clientWidth: width, clientHeight: height } = this.div;
      const across = width - around('left') - around('right');
      const down = height - around('top') - around('bottom');
      const zoom = Math.min(
        19,
        Math.log2(Math.min(across / (east - west || 1e-9), down / (south - north || 1e-9))),
      );
      const scale = 2 ** zoom;
      this.moveCamera({
        zoom,
        heading: 0,
        tilt: 0,
        center: toLatLng({
          x: (west + east) / 2 - (around('left') - around('right')) / 2 / scale,
          y: (north + south) / 2 - (around('top') - around('bottom')) / 2 / scale,
        }),
      });
    }
    /** From the top left corner of the map. */
    pixel(at: At): Point {
      const [middle, point] = [toWorld(this.camera.center), toWorld(at)];
      const scale = 2 ** this.camera.zoom;
      const turned = (-this.camera.heading * Math.PI) / 180;
      const [x, y] = [(point.x - middle.x) * scale, (point.y - middle.y) * scale];
      const right = x * Math.cos(turned) - y * Math.sin(turned);
      const behind = x * Math.sin(turned) + y * Math.cos(turned);
      // Google's lens (drivingView.ts): what is further away is smaller. Flat, this changes nothing.
      const tilt = (this.camera.tilt * Math.PI) / 180;
      const away = (this.div.clientHeight * 0.5) / Math.tan((12.5 * Math.PI) / 180);
      const down = (behind * Math.cos(tilt)) / Math.max(0.05, 1 - (behind * Math.sin(tilt)) / away);
      const larger = 1 + (down * Math.tan(tilt)) / away;
      return {
        x: this.div.clientWidth / 2 + right * larger,
        y: this.div.clientHeight / 2 + down,
      };
    }
    draw() {
      for (const layer of this.layers) layer.draw();
    }
  }

  class Bounds {
    points: At[] = [];
    extend(at: { lat: unknown; lng: unknown }) {
      this.points.push(literal(at));
      return this;
    }
  }

  interface LineOptions {
    path?: Iterable<At>;
    map?: FakeMap | null;
    strokeColor?: string;
    strokeWeight?: number;
    strokeOpacity?: number;
    zIndex?: number;
    icons?: unknown[];
  }
  /** A line of our own, or a part of the ground: water, land, roads. */
  class Line extends Events {
    private map: FakeMap | null = null;
    private options: LineOptions = {};
    readonly path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    private points: At[] = [];
    constructor(options: LineOptions = {}) {
      super();
      this.path.addEventListener('click', () => this.say('click', {}));
      this.setOptions(options);
    }
    setMap(map: FakeMap | null) {
      this.map?.layers.delete(this);
      this.path.remove();
      this.map = map;
      if (!map) return;
      map.layers.add(this);
      this.setOptions({});
    }
    setPath(path: Iterable<At>) {
      this.points = [...path].map(literal);
      this.draw();
    }
    getPath = () => ({ getArray: () => this.points });
    setOptions(options: LineOptions) {
      this.options = { ...this.options, ...options };
      const { map, strokeColor, strokeWeight, strokeOpacity, zIndex = 0, icons } = this.options;
      if (options.path) this.points = [...options.path].map(literal);
      const dotted = (icons?.length ?? 0) > 0;
      this.path.setAttribute('stroke', dotted ? '#5b626b' : (strokeColor ?? 'none'));
      this.path.setAttribute('stroke-width', String(dotted ? 3 : (strokeWeight ?? 1)));
      this.path.setAttribute('stroke-opacity', String(dotted ? 1 : (strokeOpacity ?? 1)));
      if (dotted) this.path.setAttribute('stroke-dasharray', '0 8');
      this.path.dataset.z = String(zIndex);
      if (map !== undefined && map !== this.map) return this.setMap(map);
      if (!this.map) return;
      const above = [...this.map.svg.children].find(
        (other) => other !== this.path && Number((other as SVGElement).dataset.z) > zIndex,
      );
      if (this.path.parentNode !== this.map.svg || above) {
        this.map.svg.insertBefore(this.path, above ?? null);
      }
      this.draw();
    }
    draw() {
      const { map } = this;
      if (!map) return;
      const at = this.points.map((point) => map.pixel(point));
      this.path.setAttribute('d', at.map(({ x, y }, i) => `${i ? 'L' : 'M'}${x} ${y}`).join(''));
    }
  }

  class MarkerElement extends HTMLElement {
    private onMap: FakeMap | null = null;
    private at: At | null = null;
    private inside: HTMLElement | null = null;
    anchorLeft = '-50%';
    anchorTop = '-100%';
    addListener(name: string, run: () => void) {
      this.addEventListener(name, run);
      return { remove: () => this.removeEventListener(name, run) };
    }
    get map() {
      return this.onMap;
    }
    set map(map: FakeMap | null) {
      this.onMap?.layers.delete(this);
      this.remove();
      this.onMap = map;
      if (!map) return;
      map.layers.add(this);
      map.div.append(this);
      this.draw();
    }
    get content() {
      return this.inside;
    }
    set content(element: HTMLElement | null) {
      this.inside = element;
      this.replaceChildren(...(element ? [element] : []));
    }
    get position() {
      return this.at;
    }
    set position(at: At | null) {
      this.at = at && literal(at);
      this.draw();
    }
    set zIndex(z: number) {
      this.style.zIndex = String(z ?? 0);
    }
    set gmpClickable(on: boolean) {
      this.tabIndex = on ? 0 : -1;
      if (on) this.setAttribute('role', 'button');
      else this.removeAttribute('role');
      this.onclick = on ? () => this.dispatchEvent(new Event('gmp-click')) : null;
    }
    draw() {
      if (!this.onMap) return;
      this.style.position = 'absolute';
      this.style.left = '0';
      this.style.top = '0';
      this.style.display = this.at ? 'block' : 'none';
      if (!this.at) return;
      const { x, y } = this.onMap.pixel(this.at);
      this.style.transform = `translate(${x}px, ${y}px) translate(${this.anchorLeft}, ${this.anchorTop})`;
    }
  }
  customElements.define('gmp-advanced-marker', MarkerElement);

  const event = {
    addListener: (on: Events, name: string, run: () => void) => on.addListener(name, run),
    addListenerOnce(on: Events, name: string, run: () => void) {
      const listener = on.addListener(name, () => {
        listener.remove();
        run();
      });
      return listener;
    },
    removeListener: (listener?: { remove: () => void }) => listener?.remove(),
    clearInstanceListeners: (on: Partial<Events>) => on.forget?.(),
    trigger: (on: Events, name: string) => on.say(name),
  };
  Object.assign(maps, {
    version: '3.65.0',
    event,
    Map: FakeMap,
    Polyline: Line,
    LatLngBounds: Bounds,
    LatLng: class {
      constructor(
        readonly a: number,
        readonly b: number,
      ) {}
      lat = () => this.a;
      lng = () => this.b;
    },
    Point: class {
      constructor(
        readonly x: number,
        readonly y: number,
      ) {}
    },
    marker: { AdvancedMarkerElement: MarkerElement },
    Settings: { getInstance: () => ({}) },
    importLibrary: (name: string) => Promise.resolve(name === 'marker' ? maps.marker : maps),
  });
  (maps.__ib__ as () => void)();
}

/** Before the page is opened. Everything but the API comes from the build that has a map. */
export async function useFakeMap(page: Page): Promise<void> {
  await page.route('https://maps.googleapis.com/**', (route) =>
    route.fulfill({ contentType: 'text/javascript', body: `(${google.toString()})();` }),
  );
  await page.route(
    ({ origin, pathname }) => origin === WEB_ORIGIN && !pathname.startsWith('/api/'),
    (route) => {
      const { pathname } = new URL(route.request().url());
      return route.fulfill({
        path: path.join(MAP_BUILD, pathname === '/' ? 'index.html' : pathname),
      });
    },
  );
}
