// Development only. Loaded by simulator.ts, in the place of the device's GPS. A small window at the
// bottom left of the map, which folds to the words "Simulated GPS". They are always in view.
import './styles/simulator.css';
import { useEffect, useId, useRef, useState } from 'react';
import { z } from 'zod';
import { decodePolyline } from '@wayfinder/shared';
import type { LatLngPoint, NavigationRoute, NavigationView, RoadClosure } from '@wayfinder/shared';
import { ClosureSimulator } from './ClosureSimulator';
import { GpsSimulator, STEP_MS, type FindRoads, type Turn } from './gpsSimulator';
import type { Fix, MeasuredFix } from './locationSource';
import type { Drive } from './trip/useGlide';
import { Icon } from './ui/Icon';

export interface SimulatorProps {
  route: NavigationRoute | null;
  /** Where the plan begins. Null after a reload, and for a trip from History. */
  start: LatLngPoint | null;
  /** The last position that the trip knows of. */
  position: LatLngPoint | null;
  /** At the next stop, by GPS or because the user said so. */
  arrived: boolean;
  onFix: (fix: MeasuredFix) => void;
  /** How long a new position would wait before it is sent, in milliseconds. */
  wait: () => number;
  /** The car, for the map to draw, and whether it is under way. */
  onDrive: (drive: Drive) => void;
  tripId: string;
  closure: RoadClosure | null;
  /** The trip after a simulated closure was placed or taken away. */
  onView: (view: NavigationView) => void;
}

const ROAD_WITHIN_MS = 3_000;
const Answer = z.object({
  roads: z.array(z.array(z.object({ lat: z.number(), lng: z.number() }))),
});

/** Asks the development server for real roads. Fails when that takes too long. */
const findRoads: FindRoads = (question) =>
  new Promise((resolve, reject) => {
    const stop = new AbortController();
    const timer = window.setTimeout(() => {
      stop.abort();
      reject(new Error('no answer in time'));
    }, ROAD_WITHIN_MS);
    fetch('/dev/wrong-turn', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(question),
      signal: stop.signal,
    })
      .then(async (res) => resolve(Answer.parse(await res.json()).roads))
      .catch(reject)
      .finally(() => window.clearTimeout(timer));
  });

const TURN_LABELS: Record<Turn, string> = {
  none: 'Wrong turn (simulated)',
  looking: 'Looking for a side road…',
  coming: 'Wrong turn coming… (simulated)',
  taken: 'On the wrong road (simulated)',
};
const NO_ROAD = 'No side road here. Try again further on.';
const NO_ROAD_FOR_MS = 5_000;

const SPEEDS = [1, 3, 5, 10];
const SLOWER = 'Slower during the wrong turn';

/** For this tab: whether the window is folded, and the speed. */
const [FOLDED, SPEED] = ['wayfinder.simulator', 'wayfinder.simulator.speed'];
/** Storage can be blocked. Then a reload begins with the open window and 1x. */
function kept(key: string): string | null {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}
function keep(key: string, value: string | null): void {
  try {
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, value);
  } catch {
    // Nothing is kept.
  }
}
const keptSpeed = () => SPEEDS.find((speed) => String(speed) === kept(SPEED)) ?? 1;

/** Where the drive begins. Null: nothing of the trip says it. */
function beginning({ start, position, route }: SimulatorProps): LatLngPoint | null {
  return start ?? position ?? (route && decodePolyline(route.encodedPolyline)[0]) ?? null;
}

export default function SimulatorPanel(props: SimulatorProps) {
  const { route, arrived, onFix } = props;
  const [folded, setFolded] = useState(() => kept(FOLDED) === 'folded');
  const body = useId();
  const simulator = useRef<GpsSimulator | null>(null);
  const [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(keptSpeed);
  const [poor, setPoor] = useState(false);
  const [problem, setProblem] = useState(false);
  const [turn, setTurn] = useState<Turn>('none');
  const [noRoad, setNoRoad] = useState(false);
  const [slower, setSlower] = useState(false);
  const showTurn = () => {
    setTurn(simulator.current?.turn ?? 'none');
    setSlower(simulator.current?.slower ?? false);
  };
  /** No position before this time: 3 s after the last one went out. */
  const nextAt = useRef(0);
  const send = useRef((_: Fix) => {});
  send.current = (fix) => {
    nextAt.current = Date.now() + props.wait() + STEP_MS;
    onFix({ ...fix, measuredAt: Date.now() });
  };

  const from = beginning(props);
  const known = from !== null;
  const begin = (at: LatLngPoint) => {
    if (simulator.current) return;
    simulator.current = new GpsSimulator({ lat: at.lat, lng: at.lng });
    simulator.current.onTurn = showTurn;
    simulator.current.onNoRoad = () => setNoRoad(true);
    setProblem(false);
    setReady(true);
    props.onDrive({ car: simulator.current, playing: false });
    send.current(simulator.current.current());
  };
  useEffect(() => {
    if (from) return begin(from);
    // The device says it, unless the route comes first.
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => begin({ lat: coords.latitude, lng: coords.longitude }),
      () => setProblem(simulator.current === null),
    );
  }, [known]);

  useEffect(() => {
    const car = simulator.current;
    if (!route || !car) return;
    car.at(performance.now()); // where it is now, on the old route
    car.follow(route);
    showTurn();
  }, [route, ready]);

  useEffect(() => {
    if (!noRoad) return;
    const timer = window.setTimeout(() => setNoRoad(false), NO_ROAD_FOR_MS);
    return () => window.clearTimeout(timer);
  }, [noRoad]);

  /** Ends a search for a road. An answer that is still on its way is not used any more. */
  const dropQuestion = () => {
    simulator.current?.dropQuestion();
    showTurn();
  };
  useEffect(() => {
    if (arrived) dropQuestion();
  }, [arrived]);
  useEffect(() => () => simulator.current?.dropQuestion(), []); // the end of the trip

  useEffect(() => {
    if (!simulator.current) return;
    simulator.current.at(performance.now()); // so far at the old speed
    simulator.current.speed = speed;
    simulator.current.poorAccuracy = poor;
    showTurn();
  }, [speed, poor, ready]);

  useEffect(() => {
    if (!playing) return;
    let timer: number;
    const next = () => {
      const car = simulator.current;
      if (!car) return;
      const leftMs = Math.max(nextAt.current - Date.now(), props.wait());
      if (leftMs <= 0) {
        // The car drives by itself. This says only where it is now, also when no map is there to look.
        car.at(performance.now());
        send.current(car.sample());
      }
      timer = window.setTimeout(next, leftMs <= 0 ? STEP_MS : leftMs);
    };
    next();
    return () => window.clearTimeout(timer);
  }, [playing]);

  return (
    <section className={folded ? 'wf-sim wf-sim--folded' : 'wf-sim'} aria-label="GPS simulator">
      <button
        type="button"
        className="wf-sim-fold"
        aria-expanded={!folded}
        aria-controls={body}
        onClick={() => {
          setFolded(!folded);
          keep(FOLDED, folded ? null : 'folded');
        }}
      >
        Simulated GPS
        <Icon name="chevron" size={16} />
      </button>
      {/* Hidden, not removed: a drive goes on while it is folded. */}
      <div id={body} className="wf-sim-body" hidden={folded}>
        <p className="wf-sim-title">These positions are made up.</p>
        {problem && (
          <p role="alert">Plan a route first: the simulated drive begins at its start.</p>
        )}
        <div className="wf-sim-controls">
          <button
            type="button"
            className="wf-button"
            disabled={!ready}
            onClick={() => {
              const car = simulator.current;
              if (!car) return;
              if (playing) {
                dropQuestion();
                car.pause(performance.now());
              } else car.play(performance.now());
              setPlaying(!playing);
              props.onDrive({ car, playing: !playing });
            }}
          >
            {playing ? 'Pause' : 'Play'}
          </button>
          <button
            type="button"
            className="wf-button"
            disabled={!ready || !route}
            aria-disabled={turn === 'coming' || turn === 'taken'}
            onClick={() => {
              if (turn === 'looking') return dropQuestion();
              setNoRoad(false);
              simulator.current?.at(performance.now());
              void simulator.current?.askWrongTurn(findRoads);
              showTurn();
            }}
          >
            {turn === 'none' && noRoad ? NO_ROAD : TURN_LABELS[turn]}
          </button>
          <label className="wf-sim-field">
            Speed{' '}
            <select
              value={speed}
              aria-describedby={`${body}-slower`}
              onChange={({ target }) => {
                setSpeed(Number(target.value));
                keep(SPEED, target.value);
              }}
            >
              {SPEEDS.map((factor) => (
                <option key={factor} value={factor}>
                  {factor}x
                </option>
              ))}
            </select>
          </label>
          <label className="wf-sim-field">
            <input
              type="checkbox"
              checked={poor}
              onChange={(event) => setPoor(event.target.checked)}
            />{' '}
            Poor accuracy (120 m)
          </label>
        </div>
        {/* Always here, so that nothing moves when it says something. */}
        <p id={`${body}-slower`} className="wf-sim-slower">
          {playing && slower && SLOWER}
        </p>
        <ClosureSimulator
          tripId={props.tripId}
          closure={props.closure}
          ready={route !== null && !arrived}
          onView={props.onView}
        />
      </div>
    </section>
  );
}
