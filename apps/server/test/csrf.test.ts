import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { ErrorEnvelope } from '@wayfinder/shared';
import { WEB_ORIGIN, buildApp, counts, resetDb } from './helpers.js';

describe('[6] CSRF guard on POST /api/v1/echo', () => {
  beforeEach(resetDb);
  const body = { message: 'hello' };

  it('rejects a missing Origin with 403 and creates no session', async () => {
    const res = await request(buildApp()).post('/api/v1/echo').send(body);
    expect(res.status).toBe(403);
    expect(ErrorEnvelope.parse(res.body).error.code).toBe('forbidden_origin');
    expect(await counts()).toEqual({ users: 0, sessions: 0 });
  });

  it('rejects a wrong Origin with 403', async () => {
    const res = await request(buildApp())
      .post('/api/v1/echo')
      .set('Origin', 'https://evil.example')
      .send(body);
    expect(res.status).toBe(403);
    expect(ErrorEnvelope.parse(res.body).error.code).toBe('forbidden_origin');
  });

  it('rejects a non-JSON content type with 415', async () => {
    const res = await request(buildApp())
      .post('/api/v1/echo')
      .set('Origin', WEB_ORIGIN)
      .set('Content-Type', 'text/plain')
      .send('message=hello');
    expect(res.status).toBe(415);
    expect(ErrorEnvelope.parse(res.body).error.code).toBe('unsupported_media_type');
  });

  it.each([
    ['application/json', 404],
    ['Application/JSON; charset=utf-8', 404],
    [undefined, 415],
    ['text/plain', 415],
    ['application/jsonp', 415],
    ['text/plain; application/json', 415],
  ])('a DELETE without a body and with Content-Type %s gives %i', async (type, status) => {
    const req = request(buildApp()).delete('/api/v1/trips/nope').set('Origin', WEB_ORIGIN);
    if (type) void req.set('Content-Type', type);
    expect((await req).status).toBe(status); // 404 comes from the route: the guard let it pass
  });

  it('a DELETE needs the Origin too', async () => {
    const res = await request(buildApp())
      .delete('/api/v1/me')
      .set('Content-Type', 'application/json');
    expect(res.status).toBe(403);
  });

  it('accepts a JSON request from the web origin', async () => {
    const res = await request(buildApp()).post('/api/v1/echo').set('Origin', WEB_ORIGIN).send(body);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(body);
  });
});
