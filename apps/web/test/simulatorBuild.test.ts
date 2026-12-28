// What a production build must not hold, whatever the flags say, and the policy that it must have.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** Everything `vite build` writes, as one text. */
function build(flag: string | undefined): string {
  const outDir = mkdtempSync(join(tmpdir(), 'wayfinder-build-'));
  const env: NodeJS.ProcessEnv = { ...process.env, VITE_ENABLE_GPS_SIM: flag };
  delete env.NODE_ENV; // vitest sets it to "test", which is not how a build runs
  try {
    const args = ['../../node_modules/vite/bin/vite.js', 'build', '--outDir', outDir];
    execFileSync(process.execPath, args, { env, stdio: 'pipe' });
    return readdirSync(outDir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name + readFileSync(join(entry.parentPath, entry.name), 'utf8'))
      .join('\n');
  } finally {
    rmSync(outDir, { recursive: true });
  }
}

describe('a production build', () => {
  it.each([undefined, 'true'])(
    'has no simulator and no fault switch with the flag %s',
    (flag) => {
      const output = build(flag);
      expect(output).toContain('Mark as arrived'); // the search does find what is there
      for (const trace of [
        ...['Simulated GPS', 'gpsSimulator', 'VITE_ENABLE_GPS_SIM'],
        ...['Simulated fault', 'FAULT_INJECT', 'dev/fault', 'model_timeout'],
        ...['maps_fail_once', 'maps fail once', 'Google failed once'],
        ...['dev/wrong-turn', 'Wrong turn', 'On the wrong road', 'askWrongTurn'],
        ...['roadM', 'onDrive'], // the car that the map draws without an answer
        ...['Looking for a side road', 'No side road here', 'Slower during the wrong turn'],
        ...['simulated-closure', 'Close the road', 'Open the road again', 'ClosureSimulator'],
        // The development status bar
        ...['API: ', 'checking…', 'ok (db', 'data-testid="health"', 'data-testid`:`health'],
        ...['status-bar', 'wf-dev-status', 'DevStatusBar'],
      ]) {
        expect(output.includes(trace), trace).toBe(false);
      }
      // "User: " is too common a text to search for alone: look for it as the bar wrote it.
      expect(output).not.toMatch(/["'`]User: ["'`]/);
      expect(output).toContain('<link rel="icon" type="image/svg+xml" href="/favicon.svg" />');
      expect(output).toContain('favicon.svg<svg'); // the file itself is in the build
      const policy = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(output);
      const scripts = policy?.[1]?.split('; ').find((rule) => rule.startsWith('script-src'));
      expect(scripts).toBe("script-src 'self' 'wasm-unsafe-eval' https://maps.googleapis.com");
      // Vite must not add a script that the policy would block, nor one that comes before it.
      const page = output.slice(output.indexOf('<!doctype html>'), output.indexOf('</html>'));
      expect(page).not.toMatch(/<script(?![^>]*\ssrc=)/);
      expect(page.indexOf('http-equiv')).toBeLessThan(page.indexOf('<script'));
    },
    30_000,
  );
});
