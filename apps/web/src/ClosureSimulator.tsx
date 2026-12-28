// Development only, a part of the simulator panel: closes a stretch of the road ahead. The server
// measures from the car, so a demo is the same every time when it is used before "Play".
import { useState } from 'react';
import { NavigationView, type RoadClosure } from '@wayfinder/shared';

const CHOICES_M = [600, 1_000, 1_400] as const;
const metres = (m: number) => `${m.toLocaleString('en-CA')} m`;

/** Fails with the server's own sentence. */
async function send(tripId: string, method: 'POST' | 'DELETE', body?: object) {
  const res = await fetch(`/api/v1/trips/${encodeURIComponent(tripId)}/simulated-closure`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(body && { body: JSON.stringify(body) }),
  });
  const answer: unknown = await res.json();
  if (res.ok) return NavigationView.parse(answer);
  const { error } = answer as { error?: { message?: string } };
  throw new Error(error?.message ?? 'The closure could not be changed.');
}

export function ClosureSimulator(props: {
  tripId: string;
  closure: RoadClosure | null;
  /** There is a route, and the user is not at a stop. */
  ready: boolean;
  onView: (view: NavigationView) => void;
}) {
  const { closure } = props;
  const [aheadM, setAheadM] = useState<number>(1_400);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function change(method: 'POST' | 'DELETE'): Promise<void> {
    setBusy(true);
    setProblem(null);
    const words = notice.trim();
    const body = method === 'POST' ? { aheadM, ...(words && { notice: words }) } : undefined;
    try {
      props.onView(await send(props.tripId, method, body));
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'The closure could not be changed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="wf-sim-controls">
        <button
          type="button"
          className="wf-button"
          disabled={!props.ready || busy}
          onClick={() => void change('POST')}
        >
          Close the road (simulated)
        </button>
        <label className="wf-sim-field">
          Begins{' '}
          <select value={aheadM} onChange={(event) => setAheadM(Number(event.target.value))}>
            {CHOICES_M.map((m) => (
              <option key={m} value={m}>
                {metres(m)} ahead
              </option>
            ))}
          </select>
        </label>
        {closure && (
          <button
            type="button"
            className="wf-button"
            disabled={busy}
            onClick={() => void change('DELETE')}
          >
            Open the road again
          </button>
        )}
      </div>
      <label>
        Notice of the closure (optional)
        <input
          type="text"
          maxLength={200}
          value={notice}
          onChange={(event) => setNotice(event.target.value)}
        />
      </label>
      <p className="wf-sim-title">
        {closure
          ? whereIs(closure)
          : `It will begin ${metres(aheadM)} ahead of the car and be 200 m long. For the same place every time, use it before Play.`}
      </p>
      {problem && <p role="alert">{problem}</p>}
    </>
  );
}

function whereIs({ place, aheadM, state, tooLate, offer }: RoadClosure): string {
  if (place === 'behind') return 'The simulated closure is behind the car.';
  if (place === 'off_route') return 'The simulated closure is not on the current route.';
  if (place === 'unknown' || aheadM === null) return 'The server has no route to compare it with.';
  if (aheadM === 0) return 'The car is on the closed part. It is too late to turn off.';
  const where = `The simulated closure begins ${metres(aheadM)} ahead.`;
  if (state === 'none' && tooLate) return `${where} It may be too late to turn off.`;
  const turnOff = offer?.turnOffInM ?? null;
  if (turnOff !== null) return `${where} The way round turns off in ${metres(turnOff)}.`;
  return where;
}
