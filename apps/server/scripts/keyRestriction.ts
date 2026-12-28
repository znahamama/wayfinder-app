// Smoke check 7: decides whether Google rejected the browser key *because of its restrictions*.
// Pure function over the HTTP status and the structured error body, so it is unit-tested
// without network calls. Reads error.status and error.details[].reason only; never the message.
import { z } from 'zod';
import { providerCode, type ReasonCode } from './evidence.js';

/** ErrorInfo reasons that mean "this key is not allowed to call this API from here". */
export const KEY_RESTRICTION_REASONS = [
  'API_KEY_SERVICE_BLOCKED',
  'API_KEY_HTTP_REFERRER_BLOCKED',
  'ACCESS_DENIED',
] as const;

const GoogleErrorBody = z.object({
  error: z.object({
    status: z.string().optional(), // google.rpc.Code name, e.g. PERMISSION_DENIED
    details: z.array(z.object({ reason: z.string().optional() }).loose()).optional(),
  }),
});

export interface RestrictionInput {
  status: number | null;
  body: unknown;
  failure?: 'timeout' | 'network_error';
}

export interface RestrictionResult {
  pass: boolean;
  reason: ReasonCode;
  providerStatus?: string;
  providerReason?: string;
}

export function classifyKeyRestriction(res: RestrictionInput): RestrictionResult {
  if (res.failure) return { pass: false, reason: res.failure };
  if (res.status !== null && res.status >= 200 && res.status < 300) {
    return { pass: false, reason: 'not_rejected' }; // the key is unrestricted
  }

  const parsed = GoogleErrorBody.safeParse(res.body);
  const providerStatus = parsed.success ? providerCode(parsed.data.error.status) : undefined;
  const reasons = parsed.success
    ? (parsed.data.error.details ?? [])
        .map((d) => providerCode(d.reason))
        .filter((r) => r !== undefined)
    : [];
  const allowed = reasons.find((r) => (KEY_RESTRICTION_REASONS as readonly string[]).includes(r));
  const providerReason = allowed ?? reasons[0];
  const codes = {
    ...(providerStatus ? { providerStatus } : {}),
    ...(providerReason ? { providerReason } : {}),
  };

  const pass =
    res.status === 403 && providerStatus === 'PERMISSION_DENIED' && allowed !== undefined;
  return { pass, reason: pass ? 'key_restricted' : 'unexpected_rejection', ...codes };
}
