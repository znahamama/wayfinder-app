// The system prompt lives in a versioned Markdown file. To change it, add the next version and
// bump the constant, so every trace says which prompt produced it.
import { readFileSync } from 'node:fs';
import path from 'node:path';

export const PROMPT_VERSION = 'planner.v3.3';

export const PLANNER_PROMPT = readFileSync(
  path.join(import.meta.dirname, `${PROMPT_VERSION}.md`),
  'utf8',
);
