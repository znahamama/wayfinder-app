import { describe, expect, it } from 'vitest';
import { classifyKeyRestriction } from '../scripts/keyRestriction.js';

/** A Google error body as returned by the Routes API, minus the human-readable message. */
function googleError(status: string, reason?: string): unknown {
  return {
    error: {
      code: 403,
      message: 'ignored by the classifier',
      status,
      details: reason ? [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason }] : [],
    },
  };
}

describe('smoke check 7: classifyKeyRestriction (pure, no network)', () => {
  it('passes on 403 + PERMISSION_DENIED + ACCESS_DENIED', () => {
    expect(
      classifyKeyRestriction({
        status: 403,
        body: googleError('PERMISSION_DENIED', 'ACCESS_DENIED'),
      }),
    ).toEqual({
      pass: true,
      reason: 'key_restricted',
      providerStatus: 'PERMISSION_DENIED',
      providerReason: 'ACCESS_DENIED',
    });
  });

  it('passes on 403 + PERMISSION_DENIED + API_KEY_SERVICE_BLOCKED', () => {
    const result = classifyKeyRestriction({
      status: 403,
      body: googleError('PERMISSION_DENIED', 'API_KEY_SERVICE_BLOCKED'),
    });
    expect(result.pass).toBe(true);
    expect(result.providerReason).toBe('API_KEY_SERVICE_BLOCKED');
  });

  it('fails with not_rejected on 200 (the key is unrestricted)', () => {
    expect(classifyKeyRestriction({ status: 200, body: { routes: [] } })).toEqual({
      pass: false,
      reason: 'not_rejected',
    });
  });

  it('fails with unexpected_rejection on 403 with an unknown reason, recording the codes', () => {
    expect(
      classifyKeyRestriction({
        status: 403,
        body: googleError('PERMISSION_DENIED', 'BILLING_DISABLED'),
      }),
    ).toEqual({
      pass: false,
      reason: 'unexpected_rejection',
      providerStatus: 'PERMISSION_DENIED',
      providerReason: 'BILLING_DISABLED',
    });
  });

  it('fails with unexpected_rejection on 400, even with an allow-listed reason', () => {
    const result = classifyKeyRestriction({
      status: 400,
      body: googleError('INVALID_ARGUMENT', 'ACCESS_DENIED'),
    });
    expect(result).toMatchObject({
      pass: false,
      reason: 'unexpected_rejection',
      providerStatus: 'INVALID_ARGUMENT',
    });
  });

  it('fails on 403 with an allow-listed reason but a status other than PERMISSION_DENIED', () => {
    expect(
      classifyKeyRestriction({ status: 403, body: googleError('UNAUTHENTICATED', 'ACCESS_DENIED') })
        .pass,
    ).toBe(false);
  });
});
