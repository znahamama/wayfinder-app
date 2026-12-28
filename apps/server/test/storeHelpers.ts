// Looks into the in-memory stores, and holds a provider call or a row of the database while something
// else happens.
import { setTimeout as sleep } from 'node:timers/promises';
import type { Express } from 'express';
import type { AppDeps } from '../src/app.js';
import { createApp } from '../src/app.js';
import type { FakeMapsAdapter } from '../src/maps/fake.js';
import { SessionStore } from '../src/refs/sessionStore.js';
import { buildApp, ownerDb } from './helpers.js';

const STORES = ['refs', 'offers', 'solves', 'names', 'suggestions', 'live'] as const;
export type StoreName = (typeof STORES)[number];

/** The app together with the stores it was built with. */
export function appWithStores(opts: Parameters<typeof buildApp>[0]) {
  let deps: AppDeps | undefined;
  const app: Express = buildApp({ ...opts, build: (all) => createApp((deps = all)) });
  if (!deps) throw new Error('unreachable');
  const stores = deps;
  /** What a store holds, expired entries included. */
  const held = (name: StoreName): unknown[] => {
    const inner = Object.values(stores[name]).find((value) => value instanceof SessionStore);
    const { entries } = inner as unknown as { entries: Map<string, { value: unknown }> };
    return [...entries.values()].map(({ value }) => value);
  };
  /** Entries in each store. */
  const owned = () =>
    Object.fromEntries(STORES.map((name) => [name, held(name).length])) as Record<
      StoreName,
      number
    >;
  return { app, deps: stores, held, owned };
}
export const NOTHING = { refs: 0, offers: 0, solves: 0, names: 0, suggestions: 0, live: 0 };

type Method = 'searchText' | 'computeRoute' | 'getPlace' | 'getPlaceDetails' | 'autocomplete';

/** The call number `nth` (from 1) of this method answers only after `release`. */
export function hold(maps: FakeMapsAdapter, method: Method, nth = 1) {
  let release = () => {};
  let arrived = () => {};
  const open = new Promise<void>((done) => (release = done));
  const reached = new Promise<void>((done) => (arrived = done));
  const original = maps[method].bind(maps) as (...args: unknown[]) => Promise<unknown>;
  let calls = 0;
  Object.assign(maps, {
    [method]: async (...args: unknown[]) => {
      calls += 1;
      if (calls === nth) {
        arrived();
        await open;
      }
      return original(...args);
    },
  });
  return { reached, release };
}

/** Runs `during` while another transaction holds the lock on the proposal. */
export async function whileLocked(proposalId: string, during: () => Promise<void>): Promise<void> {
  await ownerDb.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM proposals WHERE id = ${proposalId}::uuid FOR UPDATE`;
    await during();
  });
}

/** Until this many connections wait for a lock. pg_locks shows those of every role. */
export async function waiting(count: number): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const [row] = await ownerDb.$queryRaw<{ n: number }[]>`
      SELECT count(DISTINCT pid)::int AS n FROM pg_locks WHERE NOT granted`;
    if (row?.n === count) return;
    await sleep(10);
  }
  throw new Error(`never saw ${count} waiting connections`);
}
