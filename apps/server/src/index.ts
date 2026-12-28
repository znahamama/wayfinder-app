// The entry point of the built server. `npm run dev` starts dev/index.ts instead.
import { createApp } from './app.js';
import { createDeps, readConfig, serve } from './server.js';

const config = readConfig();
if (config.FAULT_INJECT) {
  // This build has no code for it. Starting anyway would look like a fault that does not work.
  console.error('FAULT_INJECT works with the development server only (npm run dev)');
  process.exit(1);
}
const deps = createDeps(config);
serve(createApp(deps), deps);
