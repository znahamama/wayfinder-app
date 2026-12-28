import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildApp, counts, resetDb, sessionCookie, testConfig } from './helpers.js';

describe('general rate limit (per IP, before sessions)', () => {
  beforeEach(resetDb);

  it('[10] with limit 2, the third request returns 429 with the envelope', async () => {
    const app = buildApp({ config: testConfig({ RATE_LIMIT_PER_MIN: '2' }) });
    const first = await request(app).get('/api/v1/me');
    const cookie = sessionCookie(first.headers['set-cookie']);
    expect((await request(app).get('/api/v1/me').set('Cookie', cookie)).status).toBe(200);

    const third = await request(app).get('/api/v1/me').set('Cookie', cookie);
    expect(third.status).toBe(429);
    expect(third.body).toEqual({
      error: { code: 'rate_limited', message: 'Too many requests, slow down', retryable: true },
    });
  });

  it('[10b] cookieless clients cannot bypass the limit or create unbounded users', async () => {
    const app = buildApp({ config: testConfig({ RATE_LIMIT_PER_MIN: '2' }) });
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) statuses.push((await request(app).get('/api/v1/me')).status);

    expect(statuses).toEqual([200, 200, 429]);
    expect((await counts()).users).toBeLessThanOrEqual(2);
  });
});
