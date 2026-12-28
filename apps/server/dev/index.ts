// The entry point of `npm run dev`: the normal server, plus simulated outages.
import { createDeps, readConfig, serve } from '../src/server.js';
import { createDevApp } from './app.js';
import { FaultName } from './faults.js';

const config = readConfig();
if (config.FAULT_INJECT && !FaultName.safeParse(config.FAULT_INJECT).success) {
  console.error(`FAULT_INJECT must be one of: ${FaultName.options.join(', ')}`);
  process.exit(1);
}
const deps = createDeps(config);
// `deps` holds the real model, so the warm-up works whatever the fault is.
serve(createDevApp(deps), deps);
