import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { appDb, ownerDb, resetDb } from './helpers.js';

describe('database roles and constraints', () => {
  beforeEach(resetDb);

  it('[13] the app role cannot create tables', async () => {
    await expect(appDb.$executeRawUnsafe('CREATE TABLE should_not_exist (id int)')).rejects.toThrow(
      /permission denied/i,
    );
    await expect(appDb.$executeRawUnsafe('ALTER TABLE users ADD COLUMN nope int')).rejects.toThrow(
      /must be owner|permission denied/i,
    );
  });

  it('the app role has exactly DML on the trip tables', async () => {
    const tables = ['trips', 'stops', 'proposals', 'idempotency_keys'];
    const dml = ['DELETE', 'INSERT', 'SELECT', 'UPDATE'];
    const grants = await ownerDb.$queryRaw<{ table_name: string; privilege_type: string }[]>`
      SELECT table_name, privilege_type FROM information_schema.role_table_grants
      WHERE grantee = 'wayfinder_app' AND table_schema = 'public'`;
    for (const table of tables) {
      const granted = grants.filter((g) => g.table_name === table).map((g) => g.privilege_type);
      expect(granted.sort()).toEqual(dml);
      // Also what the role would get through PUBLIC or membership in another role.
      const all = [...dml, 'TRUNCATE', 'REFERENCES', 'TRIGGER'];
      const effective = await ownerDb.$queryRaw<{ p: string }[]>`
        SELECT p FROM unnest(${all}::text[]) AS p
        WHERE has_table_privilege('wayfinder_app', ${table}, p)`;
      expect(effective.map(({ p }) => p).sort()).toEqual(dml);
    }
    const [schema] = await ownerDb.$queryRaw<{ can: boolean }[]>`
      SELECT has_schema_privilege('wayfinder_app', 'public', 'CREATE') AS can`;
    expect(schema?.can).toBe(false);
  });

  it('migrations change no privileges', () => {
    const dir = path.resolve(import.meta.dirname, '../prisma/migrations');
    const files = readdirSync(dir, { recursive: true, encoding: 'utf8' });
    const sql = files.filter((f) => f.endsWith('.sql'));
    expect(sql.length).toBeGreaterThanOrEqual(2);
    for (const file of sql) {
      expect(readFileSync(path.join(dir, file), 'utf8')).not.toMatch(
        /\b(GRANT|REVOKE|DEFAULT\s+PRIVILEGES)\b/i,
      );
    }
  });

  it('[14] deleting a user cascades to its sessions and preferences', async () => {
    const user = await appDb.user.create({
      data: {
        sessions: { create: { expiresAt: new Date(Date.now() + 60_000) } },
        preferences: { create: { key: 'fuel_type', value: 'diesel' } },
      },
    });
    expect(await ownerDb.session.count()).toBe(1);
    expect(await ownerDb.preference.count()).toBe(1);

    await appDb.user.delete({ where: { id: user.id } });

    expect(await ownerDb.session.count()).toBe(0);
    expect(await ownerDb.preference.count()).toBe(0);
  });
});
