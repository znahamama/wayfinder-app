import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { ErrorEnvelope } from '@wayfinder/shared';
import { WEB_ORIGIN, buildApp } from './helpers.js';

describe('[7] request body validation', () => {
  it('returns 400 with field details for an invalid /echo body', async () => {
    const res = await request(buildApp())
      .post('/api/v1/echo')
      .set('Origin', WEB_ORIGIN)
      .send({ message: '', count: -1 });
    expect(res.status).toBe(400);
    const parsed = ErrorEnvelope.parse(res.body);
    expect(parsed.error.code).toBe('validation_error');
    expect(parsed.error.details?.map((d) => d.path).sort()).toEqual(['count', 'message']);
  });
});
