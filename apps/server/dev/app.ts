// The normal app with faulty providers, behind the switch for them. `POST /dev/fault` and
// `POST /dev/wrong-turn` are mounted here only. They store nothing and need no session, but they
// take the Origin of the web app only, so no other site can flip faults on a running development
// server or use up its maps quota.
import express, { type Express } from 'express';
import { z } from 'zod';
import { createApp, type AppDeps } from '../src/app.js';
import { errorHandler } from '../src/errors.js';
import { createHttpLogger } from '../src/logger.js';
import { csrfGuard } from '../src/middleware/csrfGuard.js';
import { generalRateLimit } from '../src/middleware/rateLimit.js';
import { requestId } from '../src/middleware/requestId.js';
import { validateBody } from '../src/validate.js';
import { FaultName, Faults } from './faults.js';
import { WrongTurnRequest, wrongTurn } from './wrongTurn.js';

const FaultSwitch = z.strictObject({ fault: FaultName.nullable() });
const FAULT_HEADER = 'x-fault-inject';

export function createDevApp(deps: AppDeps): Express {
  const { config, logger } = deps;
  if (config.NODE_ENV === 'production') throw new Error('dev/ must not run in production');
  const faults = new Faults(logger);
  if (config.FAULT_INJECT) faults.set(FaultName.parse(config.FAULT_INJECT));

  const app = express();
  app.disable('x-powered-by');
  app.use(
    ['/dev/fault', '/dev/wrong-turn'],
    requestId,
    createHttpLogger(logger),
    generalRateLimit(config.RATE_LIMIT_PER_MIN),
    csrfGuard(config.WEB_ORIGIN),
  );
  app.use('/dev/fault', express.json({ limit: '1kb' }));
  app.get('/dev/fault', (_req, res) => void res.json({ fault: faults.current }));
  app.post('/dev/fault', validateBody(FaultSwitch), (req, res) => {
    faults.set((req.body as z.infer<typeof FaultSwitch>).fault);
    res.json({ fault: faults.current });
  });
  app.post(
    '/dev/wrong-turn',
    express.json({ limit: '20kb' }),
    validateBody(WrongTurnRequest),
    // The real provider: a wrong turn also works while an outage of maps is simulated.
    wrongTurn(deps.maps, logger),
  );

  app.post('/api/v1/trips/:id/start', (_req, res, next) => {
    res.on('finish', () => {
      if (res.statusCode < 300) faults.onTripStarted();
    });
    next();
  });
  // One failed maps call in one turn, to show how a planning turn recovers.
  app.post('/api/v1/ai/plan-turn', (req, _res, next) => {
    const fault = req.get(FAULT_HEADER);
    if (fault === 'maps-fail-once' && config.FAULT_INJECTION_ENABLED) {
      logger.warn('injecting one maps failure into this turn');
      return faults.failFirstMapsCall(next);
    }
    if (fault !== undefined) logger.warn('fault injection header ignored');
    faults.planningTurn(next);
  });
  app.use(
    createApp({
      ...deps,
      maps: faults.maps(deps.maps),
      model: faults.model(deps.model),
      simulatedClosures: true,
    }),
  );
  app.use(errorHandler);
  return app;
}
