// Turns a zod env schema into a fail-fast parser whose errors name variables, never values.
import type { z } from 'zod';

export type EnvSource = Record<string, string | undefined>;

export class EnvError extends Error {
  constructor(public readonly variables: string[]) {
    super(`Missing or invalid environment variables: ${variables.join(', ')}`);
    this.name = 'EnvError';
  }
}

/**
 * Parse `env` with `schema`. Empty strings count as missing.
 * On failure, throws an EnvError listing variable names and whether each is missing or invalid.
 * zod issue messages are deliberately not included: they could echo the offending value.
 */
export function parseEnv<S extends z.ZodType>(schema: S, env: EnvSource): z.infer<S> {
  const cleaned: EnvSource = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && value !== '') cleaned[key] = value;
  }
  const result = schema.safeParse(cleaned);
  if (result.success) return result.data;

  const names = new Set<string>();
  for (const issue of result.error.issues) {
    const name = String(issue.path[0] ?? '(root)');
    names.add(`${name} (${cleaned[name] === undefined ? 'missing' : 'invalid'})`);
  }
  throw new EnvError([...names].sort());
}
