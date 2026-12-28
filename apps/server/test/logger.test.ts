import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createLogger } from '../src/logger.js';
import { WEB_ORIGIN, buildApp, coordinatesIn, memoryStream } from './helpers.js';

describe('[12] logger redaction (real logger factory, only the stream swapped)', () => {
  it('logs requests without cookie, authorization, set-cookie or body values', async () => {
    const { stream, output } = memoryStream();
    const app = buildApp({ logger: createLogger('info', stream) });

    const cookieValue = 'wf_sid=cookie-value-that-must-not-be-logged';
    const authValue = 'Bearer token-that-must-not-be-logged';
    await request(app).get('/api/v1/me').set('Cookie', cookieValue).set('Authorization', authValue);
    await request(app)
      .post('/api/v1/echo')
      .set('Origin', WEB_ORIGIN)
      .send({ message: 'body-text-that-must-not-be-logged' });

    const logs = output();
    expect(logs).toContain('"path":"/api/v1/me"'); // the request was logged
    expect(logs).not.toContain('cookie-value-that-must-not-be-logged');
    expect(logs).not.toContain('token-that-must-not-be-logged');
    expect(logs).not.toContain('body-text-that-must-not-be-logged');
    expect(logs).not.toMatch(/"set-cookie":\s*\[?"wf_sid=/);
  });

  it('[F15] logs an allow-list: no query string and no header of any kind', async () => {
    const { stream, output } = memoryStream();
    const app = buildApp({ logger: createLogger('info', stream) });
    await request(app)
      .get('/api/v1/health?q=secret-query&at=47.561234,-52.712345')
      .set('X-Fault-Inject', 'secret-header')
      .set('X-Anything', 'other-secret');
    const logs = output();
    expect(logs).not.toMatch(/secret|headers/);
    expect(coordinatesIn(logs, { lat: 47.561234, lng: -52.712345 })).toEqual([]);
    const { req, res } = JSON.parse(logs.trim().split('\n').at(-1) ?? '') as Record<string, object>;
    expect(req).toEqual({
      id: expect.any(String) as string,
      method: 'GET',
      path: '/api/v1/health',
    });
    expect(res).toEqual({ statusCode: 200 });
  });
});
