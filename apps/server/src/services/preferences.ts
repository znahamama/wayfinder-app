// What a user saved to be used for later trips (DESIGN.md, D). A row is written only by the two
// endpoints that a tap leads to. Nothing here is inferred, logged or sent to the model.
import { z } from 'zod';
import {
  PreferenceInput,
  type PreferencesResponse,
  type ReplacePreferenceRequest,
  type SavePreferenceRequest,
  type Preference as ShownPreference,
} from '@wayfinder/shared';
import type { Clock } from '../clock.js';
import { inTransaction, lockUser, type Db, type Tx } from '../db.js';
import { AppError } from '../errors.js';
import type { Preference as Row } from '../generated/prisma/client.js';
import { hasForbiddenContent } from '../maps/sanitize.js';
import type { RefStore } from '../refs/refStore.js';
import type { PlaceNames } from './placeNames.js';
import { isUuid } from './trips.js';
import { isSameName } from './usedPreferences.js';

const MAX_DESTINATIONS = 10;

export interface UsualDestination {
  key: 'usual_destination';
  /** The user's own word. */
  name: string;
  placeId: string;
}
export type SavedPreference = PreferenceInput | UsualDestination;

/** What a planning turn needs. Evals use a version without a database. */
export interface PreferenceReader {
  load(userId: string): Promise<readonly SavedPreference[]>;
}

/** The places apart from the rest: they count only for a request that names one. */
export function sorted(all: readonly SavedPreference[]): {
  saved: PreferenceInput[];
  destinations: UsualDestination[];
} {
  return {
    saved: all.flatMap((one) => (one.key === 'usual_destination' ? [] : [one])),
    destinations: all.flatMap((one) => (one.key === 'usual_destination' ? [one] : [])),
  };
}

export interface PreferenceDeps {
  db: Db;
  clock: Clock;
  refs: RefStore;
  names: PlaceNames;
}
export interface PreferenceOwner {
  userId: string;
  sessionId: string;
}

/** The same for an unknown one and for one of another user. */
const notFound = () => new AppError(404, 'preference_not_found', 'This preference does not exist');

/** Strict, so that nothing else about a place can slip in (D15). */
const StoredPlace = z.strictObject({ placeId: z.string().min(1) });
type StoredPlace = z.infer<typeof StoredPlace>;

export class PreferenceService implements PreferenceReader {
  constructor(private readonly deps: PreferenceDeps) {}

  /** Read for every plan, so a change or a deletion counts from the next one on. */
  async load(userId: string): Promise<SavedPreference[]> {
    return (await this.rowsOf(userId)).map(savedOf);
  }

  async list({ userId, sessionId }: PreferenceOwner): Promise<PreferencesResponse> {
    const rows = await this.rowsOf(userId);
    return { preferences: await Promise.all(rows.map((row) => this.shown(row, sessionId))) };
  }

  /**
   * One of each kind, and one place for each word. A second one is refused, so that no tap replaces
   * an earlier choice unseen.
   */
  async save(
    { userId, sessionId }: PreferenceOwner,
    input: SavePreferenceRequest,
  ): Promise<ShownPreference> {
    const updatedAt = new Date(this.deps.clock());
    const data = this.stored(input, sessionId);
    const row = await this.locked(userId, async (tx) => {
      if (input.key === 'usual_destination') {
        const others = await assertNewName(tx, userId, input.name);
        if (others >= MAX_DESTINATIONS) {
          const message = `You can save up to ${MAX_DESTINATIONS} places. Delete one first`;
          throw new AppError(409, 'preference_limit', message);
        }
      } else if (await tx.preference.findFirst({ where: { userId, key: input.key } })) {
        const message = 'You have already saved one of this kind. Change it under Preferences';
        throw new AppError(409, 'preference_exists', message);
      }
      const { value, ...rest } = data;
      if (value === undefined) throw new Error('a new preference without a value');
      return tx.preference.create({
        data: { userId, key: input.key, ...rest, value, updatedAt },
      });
    });
    return this.shown(row, sessionId);
  }

  /** Replaces what is saved. One of another kind counts as not found. */
  async replace(
    { userId, sessionId }: PreferenceOwner,
    id: string,
    input: ReplacePreferenceRequest,
  ): Promise<ShownPreference> {
    if (!isUuid(id)) throw notFound();
    const updatedAt = new Date(this.deps.clock());
    const data = this.stored(input, sessionId);
    const row = await this.locked(userId, async (tx) => {
      const where = { id, userId, key: input.key };
      if (!(await tx.preference.findFirst({ where }))) throw notFound();
      if (input.key === 'usual_destination') await assertNewName(tx, userId, input.name, id);
      return tx.preference.update({ where, data: { ...data, updatedAt } });
    });
    return this.shown(row, sessionId);
  }

  async delete(userId: string, id: string): Promise<void> {
    const { count } = isUuid(id)
      ? await this.deps.db.preference.deleteMany({ where: { id, userId } })
      : { count: 0 };
    if (count === 0) throw notFound();
  }

  /** One at a time for each user, so that two taps at once cannot both find nothing. */
  private locked(userId: string, work: (tx: Tx) => Promise<Row>): Promise<Row> {
    return inTransaction(this.deps.db, async (tx) => {
      if (!(await lockUser(tx, userId, 'NO KEY UPDATE'))) throw notFound();
      return work(tx);
    });
  }

  /**
   * Only a place that this session found: throws a 404 for any other ref. The word is checked here
   * and not in the schema, which also reads words that were saved before this check.
   */
  private stored(
    input: ReplacePreferenceRequest,
    sessionId: string,
  ): Partial<Pick<PreferenceInput, 'value' | 'strength'>> | { label: string; value?: StoredPlace } {
    if (input.key !== 'usual_destination') {
      const { value, strength } = input;
      return { value, strength };
    }
    const { name: label, placeRef } = input;
    if (hasForbiddenContent(label)) {
      const message = 'This word has coordinates or a link in it. Choose a word such as "home"';
      throw new AppError(400, 'validation_error', message);
    }
    if (placeRef === undefined) return { label }; // renamed only
    const { placeId } = this.deps.refs.resolvePlace(placeRef, sessionId);
    return { label, value: StoredPlace.parse({ placeId }) };
  }

  /** In the order of the kinds, which is the order of the page, and places by their word. */
  private rowsOf(userId: string): Promise<Row[]> {
    return this.deps.db.preference.findMany({
      where: { userId },
      orderBy: [{ key: 'asc' }, { label: 'asc' }],
    });
  }

  private async shown(row: Row, sessionId: string): Promise<ShownPreference> {
    const base = { id: row.id, updatedAt: row.updatedAt.toISOString() };
    const saved = savedOf(row);
    if (saved.key !== 'usual_destination') return { ...base, ...saved };
    const { key, name, placeId } = saved;
    const [found] = await this.deps.names.lookUp([placeId], sessionId);
    const place = found ? { name: found.name, shortAddress: found.shortAddress } : null;
    return { ...base, key, name, place };
  }
}

/** Returns how many places are saved besides `except`. */
async function assertNewName(
  tx: Tx,
  userId: string,
  name: string,
  except?: string,
): Promise<number> {
  const all = await tx.preference.findMany({ where: { userId, key: 'usual_destination' } });
  const others = all.filter(({ id }) => id !== except);
  if (others.some(({ label }) => isSameName(label, name))) {
    const message = `You have already saved a place as "${name}". Change it under Preferences`;
    throw new AppError(409, 'preference_exists', message);
  }
  return others.length;
}

function savedOf({ key, label, value, strength }: Row): SavedPreference {
  if (key !== 'usual_destination') return PreferenceInput.parse({ key, value, strength });
  return { key, name: label, placeId: StoredPlace.parse(value).placeId };
}
