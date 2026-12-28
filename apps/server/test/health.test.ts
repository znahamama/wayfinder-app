import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createDb } from '../src/db.js';
import { buildApp } from './helpers.js';

describe('GET /api/v1/health', () => {
  // Port 1 on localhost is closed; the short timeout keeps the test fast even if it were filtered.
  const unreachableDb = createDb('postgresql://nobody:nothing@127.0.0.1:1/none', 1_000);
  afterAll(() => unreachableDb.$disconnect());

  it('[1a] returns 200 with db ok', async () => {
    const res = await request(buildApp()).get('/api/v1/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', db: 'ok' });
  });

  it('[1b] returns 503 with the envelope and no stack when the database is unreachable', async () => {
    const res = await request(buildApp({ db: unreachableDb })).get('/api/v1/health');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      error: { code: 'db_unavailable', message: 'Database is unavailable' },
    });
    expect(res.text).not.toMatch(/stack|ECONNREFUSED|127\.0\.0\.1|at .*\.ts/i);
  });
});
