// JSON text that is the same for equal values, for keys and digests.
import { createHash } from 'node:crypto';

/** Object keys are sorted, and strings found in `replace` are replaced. */
export function canonicalJson(
  value: unknown,
  replace: ReadonlyMap<string, string> = new Map(),
): string {
  return JSON.stringify(value, (_key, nested: unknown) => {
    if (typeof nested === 'string') return replace.get(nested) ?? nested;
    return typeof nested === 'object' && nested !== null && !Array.isArray(nested)
      ? Object.fromEntries(Object.entries(nested).sort(([a], [b]) => (a < b ? -1 : 1)))
      : nested;
  });
}

/** SHA-256 of the canonical JSON, as 64 hex characters. */
export function digestOf(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}
