import { describe, expect, it } from 'vitest';
import { EnvError } from '../src/env.js';
import { loadConfig } from '../src/config.js';
import { testConfig } from './helpers.js';

describe('[11] config validation', () => {
  const secretValue = 'super-secret-session-value-that-must-not-leak-123';
  const anthropicValue = 'sk-ant-should-never-appear';

  it('names missing variables and never includes values', () => {
    const attempt = () =>
      loadConfig({
        SESSION_SECRET: secretValue,
        WEB_ORIGIN: 'not a url',
        ANTHROPIC_API_KEY: anthropicValue,
      });

    expect(attempt).toThrow(EnvError);
    try {
      attempt();
    } catch (err) {
      const message = (err as Error).message;
      expect(message).toContain('DATABASE_URL (missing)');
      expect(message).toContain('GOOGLE_MAPS_SERVER_KEY (missing)');
      expect(message).toContain('WEB_ORIGIN (invalid)');
      expect(message).not.toContain(secretValue);
      expect(message).not.toContain(anthropicValue);
      expect(message).not.toContain('not a url');
    }
  });

  it('treats an empty string as missing', () => {
    expect(() =>
      loadConfig({
        DATABASE_URL: '',
        SESSION_SECRET: secretValue,
        WEB_ORIGIN: 'http://localhost:5173',
        GOOGLE_MAPS_SERVER_KEY: 'x',
        ANTHROPIC_API_KEY: 'y',
      }),
    ).toThrow('DATABASE_URL (missing)');
  });

  it('rejects a short session secret without echoing it', () => {
    expect(() =>
      loadConfig({
        DATABASE_URL: 'postgresql://a:b@localhost:5432/c',
        SESSION_SECRET: 'tooshort',
        WEB_ORIGIN: 'http://localhost:5173',
        GOOGLE_MAPS_SERVER_KEY: 'x',
        ANTHROPIC_API_KEY: 'y',
        MODEL_PRICE_INPUT_USD_PER_MTOK: '2',
        MODEL_PRICE_OUTPUT_USD_PER_MTOK: '10',
      }),
    ).toThrow(/^Missing or invalid environment variables: SESSION_SECRET \(invalid\)$/);
  });
});

describe('service area bias', () => {
  const base = {
    DATABASE_URL: 'postgresql://a:b@localhost:5432/c',
    SESSION_SECRET: 'x'.repeat(32),
    WEB_ORIGIN: 'http://localhost:5173',
    GOOGLE_MAPS_SERVER_KEY: 'x',
    ANTHROPIC_API_KEY: 'y',
    MODEL_PRICE_INPUT_USD_PER_MTOK: '2',
    MODEL_PRICE_OUTPUT_USD_PER_MTOK: '10',
  };

  it('has the name of its region', () => {
    expect(loadConfig(base).SERVICE_AREA_REGION).toBe('Newfoundland and Labrador');
    expect(loadConfig({ ...base, SERVICE_AREA_REGION: 'Iceland' }).SERVICE_AREA_REGION).toBe(
      'Iceland',
    );
  });

  it('defaults to a rectangle and rejects malformed or inverted values', () => {
    const { low, high } = loadConfig(base).SERVICE_AREA_BIAS;
    expect(low.lat).toBeLessThan(high.lat);
    expect(low.lng).toBeLessThan(high.lng);
    for (const SERVICE_AREA_BIAS of ['1,2,3', '1,2,,4', '3,2,1,4', 'a,b,c,d', '1,2,91,4']) {
      expect(() => loadConfig({ ...base, SERVICE_AREA_BIAS })).toThrow(
        'SERVICE_AREA_BIAS (invalid)',
      );
    }
  });
});

describe('AI configuration', () => {
  const base = {
    DATABASE_URL: 'postgresql://a:b@localhost:5432/c',
    SESSION_SECRET: 'x'.repeat(32),
    WEB_ORIGIN: 'http://localhost:5173',
    GOOGLE_MAPS_SERVER_KEY: 'x',
    ANTHROPIC_API_KEY: 'y',
  };

  it('requires both model prices only when AI is enabled', () => {
    expect(() => loadConfig(base)).toThrow(
      'MODEL_PRICE_INPUT_USD_PER_MTOK (missing), MODEL_PRICE_OUTPUT_USD_PER_MTOK (missing)',
    );
    expect(loadConfig({ ...base, AI_ENABLED: 'false' }).AI_ENABLED).toBe(false);
  });

  it('rejects an unknown time zone and keeps fault injection off by default', () => {
    const off = { ...base, AI_ENABLED: 'false' };
    expect(() => loadConfig({ ...off, TIMEZONE: 'Mars/Base' })).toThrow('TIMEZONE (invalid)');
    expect(loadConfig(off).FAULT_INJECTION_ENABLED).toBe(false);
  });
});

describe('location labels (UX-02)', () => {
  it('are on unless switched off', () => {
    expect(testConfig().LOCATION_LABELS_ENABLED).toBe(true);
    expect(testConfig({ LOCATION_LABELS_ENABLED: 'false' }).LOCATION_LABELS_ENABLED).toBe(false);
  });
});

describe('[F17] fault injection', () => {
  const base = {
    DATABASE_URL: 'postgresql://a:b@localhost:5432/c',
    SESSION_SECRET: 'x'.repeat(32),
    WEB_ORIGIN: 'http://localhost:5173',
    GOOGLE_MAPS_SERVER_KEY: 'x',
    ANTHROPIC_API_KEY: 'y',
    AI_ENABLED: 'false',
  };
  const read = (value?: string) =>
    loadConfig({ ...base, FAULT_INJECTION_ENABLED: value }).FAULT_INJECTION_ENABLED;

  it('accepts only the words true and false', () => {
    expect([read('true'), read('false'), read()]).toEqual([true, false, false]);
    for (const value of ['1', 'yes', 'on', 'enabled', 'TRUE', '0', 'no']) {
      expect(() => read(value)).toThrow('FAULT_INJECTION_ENABLED (invalid)');
    }
  });
});
