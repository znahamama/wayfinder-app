import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { buildApp } from './helpers.js';

describe('error envelope', () => {
  it('[8] unknown route returns 404 with the envelope', async () => {
    const res = await request(buildApp()).get('/api/v1/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      error: { code: 'not_found', message: 'No route for GET /api/v1/does-not-exist' },
    });
  });

  it('[9] a thrown error returns 500 with the envelope and leaks nothing', async () => {
    const res = await request(buildApp()).get('/api/v1/__boom');
    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      error: { code: 'internal_error', message: 'Something went wrong' },
    });
    expect(res.text).not.toMatch(/secret internal detail|postgres:\/\/|stack|\.ts:\d+/);
  });
});
