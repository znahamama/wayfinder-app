// npx tsx eval/table.ts eval/results/<file>.json   (in apps/server)
// Prints the table of a run that was kept. It runs no case and writes nothing. A figure that the file
// has no data for is "not recorded".
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { markdown, type Recorded } from './figures.js';

const KeptRun = z.object({
  mode: z.enum(['fake', 'live']),
  n: z.number(),
  startedAt: z.coerce.date(),
  model: z.string(),
  promptVersion: z.string(),
  changePromptVersion: z.string().optional(),
  changesNotRun: z.number().optional(),
  gitSha: z.string(),
  results: z.array(z.custom<Recorded>()),
});

const [file] = process.argv.slice(2);
if (!file) throw new Error('Name a file in eval/results');
const { gitSha, results, ...info } = KeptRun.parse(JSON.parse(readFileSync(file, 'utf8')));
console.log(markdown(info, results, gitSha));
