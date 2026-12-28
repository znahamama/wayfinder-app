import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { MeResponse } from '@wayfinder/shared';
import { buildApp, counts, ownerDb, resetDb, sessionCookie } from './helpers.js';

describe('anonymous signed-cookie sessions', () => {
  beforeEach(resetDb);

  it('[2] GET /me without a cookie creates one user + one session and sets a hardened cookie', async () => {
    const res = await request(buildApp()).get('/api/v1/me');
    expect(res.status).toBe(200);
    expect(MeResponse.safeParse(res.body).success).toBe(true);

    const setCookie = res.headers['set-cookie'] as unknown as string[];
    const raw = setCookie.find((c) => c.startsWith('wf_sid='));
    expect(raw).toBeDefined();
    expect(raw).toMatch(/; HttpOnly/i);
    expect(raw).toMatch(/; SameSite=Lax/i);
    expect(raw).toMatch(/; Path=\//);
    expect(raw).not.toMatch(/; Secure/i); // Secure only when NODE_ENV=production
    expect(await counts()).toEqual({ users: 1, sessions: 1 });
  });

  it('[3] a second /me with that cookie returns the same user and creates no rows', async () => {
    const app = buildApp();
    const first = await request(app).get('/api/v1/me');
    const cookie = sessionCookie(first.headers['set-cookie']);
    const before = await ownerDb.user.findFirstOrThrow();

    const second = await request(app).get('/api/v1/me').set('Cookie', cookie);
    expect(second.status).toBe(200);
    expect(MeResponse.parse(second.body).userId).toBe(MeResponse.parse(first.body).userId);
    expect(second.headers['set-cookie']).toBeUndefined();
    expect(await counts()).toEqual({ users: 1, sessions: 1 });

    const after = await ownerDb.user.findFirstOrThrow();
    expect(after.lastSeenAt.getTime()).toBeGreaterThanOrEqual(before.lastSeenAt.getTime());
  });

  it('[4] a tampered cookie gets a new user; the original session is untouched', async () => {
    const app = buildApp();
    const first = await request(app).get('/api/v1/me');
    const cookie = sessionCookie(first.headers['set-cookie']);
    const original = await ownerDb.session.findFirstOrThrow();

    const last = cookie.slice(-1);
    const tampered = cookie.slice(0, -1) + (last === 'A' ? 'B' : 'A');
    const res = await request(app).get('/api/v1/me').set('Cookie', tampered);

    expect(res.status).toBe(200);
    expect(MeResponse.parse(res.body).userId).not.toBe(MeResponse.parse(first.body).userId);
    expect(await counts()).toEqual({ users: 2, sessions: 2 });
    expect(await ownerDb.session.findUniqueOrThrow({ where: { id: original.id } })).toEqual(
      original,
    );
  });

  it('[5] an expired session gets a new session', async () => {
    const app = buildApp();
    const first = await request(app).get('/api/v1/me');
    const cookie = sessionCookie(first.headers['set-cookie']);
    await ownerDb.session.updateMany({ data: { expiresAt: new Date(Date.now() - 1_000) } });

    const res = await request(app).get('/api/v1/me').set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(sessionCookie(res.headers['set-cookie'])).not.toBe(cookie);
    expect(MeResponse.parse(res.body).userId).not.toBe(MeResponse.parse(first.body).userId);
    expect(new Date(MeResponse.parse(res.body).sessionExpiresAt).getTime()).toBeGreaterThan(
      Date.now(),
    );
    expect(await counts()).toEqual({ users: 2, sessions: 2 });
  });
});
