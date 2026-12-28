// npm run eval:selftest   tests the eval harness itself: every mutant must fail, for its reason,
// and the same case without the mutation must pass. No network, writes no files. Only the faults of
// the trip change cases need a database, the test database. Without it they are left out, and the run
// says so. In CI that is a failure.
import { loadRootDotenv } from '../src/loadDotenv.js';
import { CASES, type EvalCase } from './cases.js';
import { catchClosureFaults } from './closures.js';
import { runCase } from './harness.js';
import { MUTANTS, type Mutant } from './mutants.js';
import { notRun } from './figures.js';
import { isCi, openTestDatabase } from './testDatabase.js';
import { CHANGE_FAULTS, catchChangeFaults } from './tripChangeFaults.js';
import { CHANGE_CASES } from './tripChanges.js';

globalThis.fetch = () => Promise.reject(new Error('network access is blocked in evals'));

loadRootDotenv();
const opened = await openTestDatabase(process.env);
const leftOut = `${notRun(CHANGE_CASES.length)}. Their ${CHANGE_FAULTS.length} planted faults were not tried`;
if ('missing' in opened) console.log(`${leftOut}. ${opened.missing}\n`);

function mutate(testCase: EvalCase, { step }: Mutant): EvalCase {
  if (!step) return testCase;
  const steps = testCase.steps.map((original, i) =>
    i === step.index ? { ...original, ...step.change } : original,
  );
  return { ...testCase, steps };
}

let escaped = 0;
for (const mutant of MUTANTS) {
  const testCase = CASES.find(({ id }) => id === mutant.caseId);
  if (!testCase) throw new Error(`no such case: ${mutant.caseId}`);
  const control = await runCase(testCase, null, () => []);
  const result = await runCase(mutate(testCase, mutant), null, () => [], mutant.tamper);
  const caught = control.pass && !result.pass && mutant.caughtBy.test(result.reason);
  if (!caught) escaped += 1;
  console.log(`${caught ? 'CAUGHT ' : 'ESCAPED'} ${mutant.caseId}: ${mutant.behaviour}`);
  console.log(
    `        ${control.pass ? result.reason : `unmutated case fails: ${control.reason}`}`,
  );
}
const closures = await catchClosureFaults();
const changes = 'db' in opened ? await catchChangeFaults(opened) : { caught: 0, of: 0 };
if ('db' in opened) await opened.db.$disconnect();
const all = MUTANTS.length + closures.of + changes.of;
const caught = MUTANTS.length - escaped + closures.caught + changes.caught;
console.log(`${caught}/${all} mutants caught`);
if ('missing' in opened) console.log(leftOut);
const isComplete = 'db' in opened || !isCi(process.env);
if (!isComplete) console.log('This is a failure in CI.');
process.exitCode = caught === all && isComplete ? 0 : 1;
