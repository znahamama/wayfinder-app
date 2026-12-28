import './styles/devStatus.css';
import { Suspense, lazy, useEffect, useState } from 'react';
import { HealthResponse } from '@wayfinder/shared';
import { getJson } from './api';
import type { PlanningTurn } from './FaultSwitch';

/** A production build replaces `DEV` with false, so the import is left out of the bundle. */
const FaultSwitch = import.meta.env.DEV ? lazy(() => import('./FaultSwitch')) : null;

type Status<T> =
  { state: 'loading' } | { state: 'ok'; data: T } | { state: 'error'; message: string };

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : 'Unknown error';
}

/** Development only: the API's health and the fault switch, on one slim quiet line. */
export default function DevStatusBar({ turn }: { turn: PlanningTurn }) {
  const [health, setHealth] = useState<Status<HealthResponse>>({ state: 'loading' });

  useEffect(() => {
    getJson('/api/v1/health', HealthResponse)
      .then((data) => setHealth({ state: 'ok', data }))
      .catch((err: unknown) => setHealth({ state: 'error', message: describeError(err) }));
  }, []);

  return (
    <header className="wf-dev-status" aria-live="polite">
      <span>Development</span>
      <span data-testid="health">
        API:{' '}
        {health.state === 'loading'
          ? 'checking…'
          : health.state === 'ok'
            ? `ok (db ${health.data.db})`
            : `error: ${health.message}`}
      </span>
      {FaultSwitch && (
        <Suspense>
          <FaultSwitch turn={turn} />
        </Suspense>
      )}
    </header>
  );
}
