// Development only: shows which outage is simulated, and turns it on and off (docs/DEMO_SCRIPT.md).
import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import type { PlanTurnResponse } from '@wayfinder/shared';

const NAMES = [
  'model_timeout',
  'model_error',
  'places_down',
  'routes_down',
  'routes_down_nav',
  'maps_fail_once',
] as const;
const State = z.object({ fault: z.enum(NAMES).nullable() });
type Fault = z.infer<typeof State>['fault'];
const labelOf = (name: string) => (name === 'maps_fail_once' ? 'maps fail once' : name);

export interface PlanningTurn {
  running: boolean;
  answer: PlanTurnResponse | null;
}

/** What `maps_fail_once` led to, from the trace of the turn it was used up in. */
export function whatHappened(answer: PlanTurnResponse | null): string {
  const calls = answer?.trace.toolCalls ?? [];
  const failed = calls.findIndex(({ errorCode }) => errorCode === 'provider_unavailable');
  const triedAgain = calls.filter(({ name }, i) => i > failed && name === calls[failed]?.name);
  if (failed >= 0 && answer?.kind !== 'fallback' && triedAgain.some(({ ok }) => ok)) {
    return 'Google failed once. The assistant tried again and recovered.';
  }
  return 'Google failed once. The assistant did not recover.';
}

async function call(init?: RequestInit): Promise<Fault> {
  const res = await fetch('/dev/fault', init);
  return State.parse(await res.json()).fault;
}

export default function FaultSwitch({ turn }: { turn: PlanningTurn }) {
  /** Undefined until the server has answered. A server without the switch never does. */
  const [fault, setFault] = useState<Fault>();
  const [outcome, setOutcome] = useState<string | null>(null);

  useEffect(() => {
    call().then(setFault, () => undefined);
  }, []);

  /** The turn that is running, or ran last, began with `maps_fail_once` on. */
  const armed = useRef(false);
  useEffect(() => {
    if (turn.running) {
      armed.current = fault === 'maps_fail_once';
      setOutcome(null);
      return;
    }
    if (!armed.current) return;
    armed.current = false;
    // Still on when the turn asked Google nothing: then there is nothing to tell yet.
    call().then(
      (now) => {
        setFault(now);
        if (now === null) setOutcome(whatHappened(turn.answer));
      },
      () => undefined,
    );
  }, [turn.running]);

  function change(next: Fault): void {
    setOutcome(null);
    const headers = { 'Content-Type': 'application/json' };
    const body = JSON.stringify({ fault: next });
    call({ method: 'POST', headers, body }).then(setFault, () => undefined);
  }

  if (fault === undefined) return null;
  return (
    <span data-testid="fault">
      {fault && (
        <strong className="badge badge-simulated">Simulated fault: {labelOf(fault)}</strong>
      )}{' '}
      {outcome && <span data-testid="fault-outcome">{outcome} </span>}
      <label>
        Fault{' '}
        <select
          value={fault ?? ''}
          onChange={({ target }) => change(NAMES.find((name) => name === target.value) ?? null)}
        >
          <option value="">none</option>
          {NAMES.map((name) => (
            <option key={name} value={name}>
              {labelOf(name)}
            </option>
          ))}
        </select>
      </label>
    </span>
  );
}
