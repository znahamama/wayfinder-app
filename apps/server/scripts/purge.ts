// One purge by hand: npm run purge. Safe next to a running server, which holds the same lock.
import { systemClock } from '../src/clock.js';
import { loadConfig } from '../src/config.js';
import { createDb } from '../src/db.js';
import { loadRootDotenv } from '../src/loadDotenv.js';
import { createLogger } from '../src/logger.js';
import { LiveTripStore } from '../src/refs/liveTripStore.js';
import { RetentionService } from '../src/services/retention.js';

loadRootDotenv();
const config = loadConfig(process.env);
const db = createDb(config.DATABASE_URL);
try {
  const retention = new RetentionService({
    db,
    live: new LiveTripStore(), // the server's own entries end 30 minutes after the last sample
    clock: systemClock,
    logger: createLogger(config.LOG_LEVEL),
    abandonAfterMin: config.ABANDON_AFTER_MIN,
  });
  await retention.runPurge();
} finally {
  await db.$disconnect();
}
