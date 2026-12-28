// Writes one run to a JSON file, the Markdown report and the eval tables. Every run is kept,
// failures included.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createDb } from '../src/db.js';
import { isTripChange, markdown, summarize, type RunInfo } from './figures.js';
import type { CaseResult } from './harness.js';

const DIR = import.meta.dirname;
const REPORT = path.join(DIR, 'report.md');
const INTRO = `# Eval report

Appended by \`npm run eval:fake -- --record\` and \`npm run eval:live\`. Fake and live runs are never combined.
Fake runs use a scripted model, so they prove the server's behaviour, not the model's.
Latency is per turn. With few samples, p95 is simply the slowest turn.
`;

export async function writeReport(
  info: RunInfo,
  results: readonly CaseResult[],
  databaseUrl: string,
): Promise<void> {
  // Apart, so that the figures of planning can be compared with those of earlier runs.
  const planning = results.filter((result) => !isTripChange(result));
  const changes = results.filter(isTripChange);
  const summary = planning.length > 0 ? summarize(planning) : [];
  const tripChanges = {
    promptVersion: info.changePromptVersion,
    notRun: info.changesNotRun ?? 0,
    cases: changes.length > 0 ? summarize(changes) : [],
  };
  const sha = gitSha();

  const name = `${info.mode}-${info.startedAt.toISOString().replaceAll(':', '-')}.json`;
  mkdirSync(path.join(DIR, 'results'), { recursive: true });
  writeFileSync(
    path.join(DIR, 'results', name),
    `${JSON.stringify({ ...info, gitSha: sha, summary, tripChanges, results }, null, 2)}\n`,
  );

  const table = markdown(info, results, sha);
  if (!existsSync(REPORT)) writeFileSync(REPORT, INTRO);
  appendFileSync(REPORT, table);
  console.log(table);
  console.log(`Saved eval/results/${name}`);

  const db = createDb(databaseUrl);
  try {
    await db.evalRun.create({
      data: {
        gitSha: sha,
        mode: info.mode,
        n: info.n,
        startedAt: info.startedAt,
        summary: {
          model: info.model,
          promptVersion: info.promptVersion,
          cases: summary.map((s) => ({ ...s })),
          tripChanges: { ...tripChanges, cases: tripChanges.cases.map((s) => ({ ...s })) },
        },
        results: {
          create: results.map(({ caseId, pass, reason, ...metrics }) => ({
            caseId,
            pass,
            reason,
            metrics,
          })),
        },
      },
    });
  } finally {
    await db.$disconnect();
  }
}

/** The commit, marked when the working tree has changes the commit does not describe. */
function gitSha(): string {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: DIR }).toString().trim();
  return git('rev-parse', '--short', 'HEAD') + (git('status', '--porcelain') ? '-dirty' : '');
}
