// Smoke evidence: printed as a table, written as JSON with METRICS ONLY (D15).
// The record type admits numbers, booleans and fixed reason codes; there is no field that
// could hold a place name, address, coordinate, polyline, place id, key or model text.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { repoRoot } from '../src/loadDotenv.js';

export type ReasonCode =
  | 'ok'
  | 'http_error'
  | 'timeout'
  | 'network_error'
  | 'invalid_response'
  | 'no_results'
  | 'skipped_dependency_failed'
  | 'unexpected_shape'
  | 'unexpected_rejection'
  | 'not_rejected'
  | 'key_restricted'
  // Anthropic
  | 'no_tool_use'
  | 'tool_input_invalid'
  | 'wrong_stops'
  | 'wrong_change'
  | 'api_error'
  | 'request_rejected_400';

export interface CheckRecord {
  check: string; // fixed check label from the script, never provider data
  pass: boolean;
  status: number | null;
  latencyMs: number | null;
  reason: ReasonCode;
  counts?: Record<string, number>;
  flags?: Record<string, boolean>;
  stopReason?: string | null; // Anthropic enum (end_turn, tool_use, ...)
  providerStatus?: string; // provider's status code, e.g. PERMISSION_DENIED (see providerCode)
  providerReason?: string; // provider's reason code, e.g. API_KEY_SERVICE_BLOCKED (see providerCode)
}

export interface EvidenceFile {
  script:
    'smoke-google' | 'smoke-anthropic' | 'measure-warmup' | 'measure-planning' | 'eval-trip-change';
  ranAt: string;
  model?: string;
  allPassed: boolean;
  checks: CheckRecord[];
}

/**
 * Accepts only enum-shaped provider codes (UPPER_SNAKE_CASE). Anything else, including free
 * text that could carry provider content, is dropped. Keeps evidence files D15-clean.
 */
export function providerCode(value: unknown): string | undefined {
  return typeof value === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(value) ? value : undefined;
}

const EVIDENCE_DIR = path.join(repoRoot(), 'evidence', 'smoke');

export function printTable(
  records: CheckRecord[],
  extra?: (r: CheckRecord) => Record<string, string>,
): void {
  console.table(
    records.map((r) => ({
      check: r.check,
      pass: r.pass ? 'PASS' : 'FAIL',
      status: r.status ?? '-',
      latencyMs: r.latencyMs ?? '-',
      reason: r.reason,
      ...(r.counts ?? {}),
      ...Object.fromEntries(Object.entries(r.flags ?? {}).map(([k, v]) => [k, String(v)])),
      ...(r.stopReason !== undefined ? { stopReason: r.stopReason ?? '-' } : {}),
      ...(r.providerStatus ? { providerStatus: r.providerStatus } : {}),
      ...(r.providerReason ? { providerReason: r.providerReason } : {}),
      ...(extra ? extra(r) : {}),
    })),
  );
}

export function writeEvidence(file: Omit<EvidenceFile, 'ranAt' | 'allPassed'>): string {
  const ranAt = new Date().toISOString();
  const full: EvidenceFile = {
    script: file.script,
    ranAt,
    ...(file.model ? { model: file.model } : {}),
    allPassed: file.checks.every((c) => c.pass),
    checks: file.checks,
  };
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  const target = path.join(EVIDENCE_DIR, `${file.script}-${ranAt.replace(/[:.]/g, '-')}.json`);
  writeFileSync(target, JSON.stringify(full, null, 2) + '\n');
  return path.relative(process.cwd(), target);
}
