// Tells the browser what is settled while a turn is still being planned. Only facts go out, and only
// for what is planned now. They go to the browser of this user alone: never to the model, the trace,
// the logs or the database. Nothing here can throw into the turn, delay it or change it.
import { PlanStep } from '@wayfinder/shared';
import type { Logger } from 'pino';
import type { LatLng } from '../maps/types.js';
import type { SolveProgress } from '../services/solve.js';
import { categoryOf } from '../solver/candidates.js';
import { isCategory } from './stopKind.js';

/** Called without waiting. What it throws is dropped. */
export type OnStep = (step: PlanStep) => void;
export type Understood = Omit<Extract<PlanStep, { kind: 'understood' }>, 'kind'>;

export interface FoundPlace {
  /** To tell whether a new search found the same. It is not sent. */
  placeId: string;
  name: string;
  location: LatLng;
}

const MAX_STOP_PLACES = 12;

export class PlanSteps {
  private request: PlanStep | undefined;
  /** The place IDs of what can be the destination now. */
  private destinationIds = '';
  private isDestinationShown = false;
  /** Rises when the request or its destination changes: work for an earlier one says no more. */
  private version = 0;
  /** What was sent about this version. The solver finds again what early work has already told. */
  private readonly told = new Map<PlanStep['kind'], string>();

  constructor(
    private readonly onStep: OnStep,
    private readonly logger: Logger,
    /** Aborted at the end of the turn, whatever ended it. */
    private readonly over: AbortSignal,
  ) {}

  understood(read: () => Understood): void {
    this.safely(() => {
      this.change('');
      this.request = { kind: 'understood', ...read() };
      this.send(this.request);
    });
  }

  /** After whatever can change the destination. The same places as before are no change. */
  destination(find: () => readonly FoundPlace[]): void {
    this.safely(() => {
      const found = find();
      const ids = found.map(({ placeId }) => placeId).join();
      if (ids === this.destinationIds) return;
      this.change(ids);
      const places = found.map(({ name, location }) => ({ name, location }));
      const isSent = this.send({ kind: 'destination', places });
      // Nothing can be the destination any more. Only the request itself still stands.
      if (!isSent && this.isDestinationShown && this.request) this.send(this.request);
      this.isDestinationShown = isSent;
    });
  }

  /** For work on what is planned now. It says nothing once that changes or `signal` aborts. */
  progress(signal: AbortSignal): SolveProgress {
    const { version } = this;
    const tell = (step: () => PlanStep) =>
      this.safely(() => {
        if (version === this.version && !signal.aborted) this.send(step());
      });
    return {
      directRoute: (encodedPolyline) => tell(() => ({ kind: 'direct_route', encodedPolyline })),
      // Those that will be compared come first, so that every kind of stop is among them.
      stopPlaces: (pools) =>
        tell(() => ({
          kind: 'stop_places',
          places: [...pools.flatMap(({ kept }) => kept), ...pools.flatMap(({ surplus }) => surplus)]
            .slice(0, MAX_STOP_PLACES)
            .map((candidate) => ({
              category: categoryOf(candidate),
              location: candidate.place.location,
              ...(!isCategory(candidate.category) && {
                stop: Number(candidate.category.replace('place ', '')),
              }),
            })),
        })),
      comparing: () => tell(() => ({ kind: 'comparing' })),
    };
  }

  private change(destinationIds: string): void {
    this.destinationIds = destinationIds;
    this.version += 1;
    this.told.clear();
  }

  /** False when it is no valid step, such as a list without places. Then nothing is sent. */
  private send(step: PlanStep): boolean {
    const valid = PlanStep.safeParse(step);
    if (!valid.success) return false;
    const text = JSON.stringify(valid.data);
    if (this.over.aborted || this.told.get(step.kind) === text) return true;
    this.told.set(step.kind, text);
    this.safely(() => {
      const sent: unknown = this.onStep(valid.data);
      if (sent instanceof Promise) sent.catch((err: unknown) => this.failed(err));
    });
    return true;
  }

  private safely(work: () => void): void {
    try {
      work();
    } catch (err) {
      this.failed(err);
    }
  }

  /** The type and the place of the error only (see logger.ts): its message can quote the user. */
  private failed(err: unknown): void {
    this.logger.warn({ err }, 'a planning step was not sent');
  }
}
