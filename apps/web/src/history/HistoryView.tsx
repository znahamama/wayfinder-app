import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { type TripDetail, type TripSummary, type TripsResponse } from '@wayfinder/shared';
import { deleteAllTrips, deleteMe, deleteTrip, getTrip, listTrips, toApiError } from '../api';
import { ConfirmDialog } from '../ConfirmDialog';
import { ErrorNotice } from '../ErrorNotice';
import { notDone } from '../lib/copy';
import { useOpenTrip } from '../openTrip';
import { forgetRequest } from '../thisTab';
import { useTripsOver } from '../tripsOver';
import { GoogleMapsLogo } from '../photos/GoogleMapsLogo';
import { TripView } from '../TripView';
import { Button } from '../ui/Button';
import { toTop } from '../ui/reveal';
import { TripRow } from './TripRow';

type Deletion =
  { what: 'trip'; trip: Pick<TripSummary, 'id' | 'status'> } | { what: 'history' | 'data' };

const DIALOGS = {
  trip: {
    title: 'Delete this trip?',
    removes: 'This removes the trip, its stops and the plan it was saved from.',
  },
  history: {
    title: 'Delete all history?',
    removes:
      'This removes every saved trip with its stops, and every plan, including one you have not confirmed yet.',
  },
  data: {
    title: 'Delete all my data?',
    removes:
      'This removes your trips, plans, preferences and session, and the words you typed for a trip in this tab. The page then starts again with a new anonymous user.',
  },
} as const;

export const RETENTION =
  'Trips are deleted after 90 days, or 30 days after your last visit. No GPS history is stored.';

/** Mounted each time History is opened, so it always shows the current list. */
export function HistoryView(props: {
  /** Called once the server has deleted it. */
  onDeleted?: (what: 'trip' | 'history', tripIds: readonly string[]) => void;
}) {
  const [list, setList] = useState<TripsResponse | null>(null);
  const [detail, setDetail] = useState<TripDetail | null>(null);
  const [asking, setAsking] = useState<Deletion | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState<{ message: string; retry: () => void } | null>(null);
  /** The deletion on its way. One at a time. */
  const [deleting, setDeleting] = useState<Deletion['what'] | null>(null);
  const latest = useRef(0);
  const tripsOver = useTripsOver();
  const openTrip = useOpenTrip();

  /** One request at a time: an answer that is no longer wanted is dropped. */
  async function run<T>(
    request: () => Promise<T>,
    done: (result: T) => void,
    isDeletion = false,
  ): Promise<void> {
    const id = ++latest.current;
    setLoading(true);
    setFailed(null);
    try {
      const result = await request();
      if (id === latest.current) done(result);
    } catch (err) {
      if (id !== latest.current) return;
      const error = toApiError(err);
      setFailed({
        message: isDeletion ? notDone('deleted', error) : error.message,
        retry: () => void run(request, done, isDeletion),
      });
    } finally {
      if (id === latest.current) setLoading(false);
    }
  }

  function showList(): void {
    setDetail(null);
    void run(() => listTrips(), setList);
  }

  function showMore(cursor: string): void {
    void run(
      () => listTrips(cursor),
      (next) => setList((shown) => ({ ...next, trips: [...(shown?.trips ?? []), ...next.trips] })),
    );
  }

  function remove(deletion: Deletion): void {
    setAsking(null);
    const { what } = deletion;
    /** Also for Retry, which sends the same request again. */
    const busy =
      (request: () => Promise<unknown>, tripIds: readonly string[], underWay?: boolean) =>
      async () => {
        setDeleting(what);
        try {
          await request();
          if (what !== 'data') props.onDeleted?.(what, tripIds);
          tripsOver.add(tripIds, underWay);
        } finally {
          setDeleting(null);
        }
      };
    switch (what) {
      case 'trip':
        return void run(
          busy(
            () => deleteTrip(deletion.trip.id),
            [deletion.trip.id],
            deletion.trip.status === 'active',
          ),
          showList,
          true,
        );
      case 'history':
        return void run(
          busy(deleteAllTrips, list?.trips.map(({ id }) => id) ?? []),
          showList,
          true,
        );
      case 'data':
        // Every ref and answer in this page belonged to the deleted user.
        return void run(
          busy(deleteMe, []),
          () => {
            forgetRequest();
            window.location.reload();
          },
          true,
        );
    }
  }

  useEffect(() => {
    const ended = list?.trips.filter(
      ({ status }) => status === 'completed' || status === 'cancelled',
    );
    if (ended?.length) tripsOver.add(ended.map(({ id }) => id));
  }, [list]);

  useEffect(() => {
    void run(() => listTrips(), setList);
  }, []);
  // The list and a trip of it take each other's place.
  useLayoutEffect(toTop, [detail]);

  return (
    <section className="wf-history wf-planning-stage">
      <header className="wf-screen-head">
        <h2 className="wf-screen-title">Trips</h2>
      </header>
      {loading && (
        <p role="status" className="wf-quiet-note">
          Loading…
        </p>
      )}
      {failed && <ErrorNotice error={failed} onRetry={failed.retry} />}
      {detail ? (
        <div className="wf-history-detail">
          <TripView trip={detail} />
          <div className="wf-trip-actions">
            {(detail.status === 'confirmed' || detail.status === 'active') && (
              <Button variant="primary" onClick={() => openTrip(detail.id)}>
                {detail.status === 'active' ? 'Open navigation' : 'Start trip'}
              </Button>
            )}
            <Button onClick={showList}>Back to the list</Button>
            <Button
              variant="destructive"
              disabled={deleting !== null}
              aria-busy={deleting === 'trip' || undefined}
              onClick={() => setAsking({ what: 'trip', trip: detail })}
            >
              Delete trip
            </Button>
          </div>
        </div>
      ) : (
        list && (
          <div className="wf-history-list">
            <TripList list={list} onOpen={(id) => void run(() => getTrip(id), setDetail)} />
            {list.nextCursor && (
              <Button onClick={() => showMore(list.nextCursor ?? '')}>Show more</Button>
            )}
          </div>
        )
      )}
      {(detail || list?.trips.some(({ destinationName }) => destinationName !== null)) && (
        // Place names from Google are shown here without a Google map beside them.
        <GoogleMapsLogo height={16} />
      )}
      <section className="wf-card wf-your-data" aria-labelledby="wf-your-data">
        <h2 id="wf-your-data" className="wf-card-title">
          Your data
        </h2>
        <p className="wf-quiet-note">{RETENTION}</p>
        <div className="wf-trip-actions">
          <Button
            variant="destructive"
            disabled={deleting !== null}
            aria-busy={deleting === 'history' || undefined}
            onClick={() => setAsking({ what: 'history' })}
          >
            Delete all history
          </Button>
          <Button
            variant="destructive"
            disabled={deleting !== null}
            aria-busy={deleting === 'data' || undefined}
            onClick={() => setAsking({ what: 'data' })}
          >
            Delete all my data
          </Button>
        </div>
      </section>
      {asking && (
        <ConfirmDialog
          title={DIALOGS[asking.what].title}
          confirmLabel="Delete"
          confirmTone="destructive"
          {...(asking.what === 'trip' && { cancelLabel: 'Keep this trip' })}
          onCancel={() => setAsking(null)}
          onConfirm={() => remove(asking)}
        >
          <p>
            {DIALOGS[asking.what].removes}
            {/* Only where it is so. */}
            {asking.what === 'trip' &&
              asking.trip.status === 'active' &&
              ' Its navigation ends.'}{' '}
            This cannot be undone.
          </p>
        </ConfirmDialog>
      )}
    </section>
  );
}

export function TripList(props: { list: TripsResponse; onOpen: (id: string) => void }) {
  const { trips, timeZone } = props.list;
  if (trips.length === 0) return <p className="wf-quiet-note">No saved trips.</p>;
  return (
    <ul className="wf-trip-rows">
      {trips.map((trip) => (
        <li key={trip.id}>
          <TripRow trip={trip} timeZone={timeZone} onOpen={() => props.onOpen(trip.id)} />
        </li>
      ))}
    </ul>
  );
}
