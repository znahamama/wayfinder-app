// One trip over the map. Under way: one card at the top with what matters now, the messages under it,
// and a slim bar at the bottom with what always matters. Before that and after it: one calm card in
// the middle.
import { Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { LatLngPoint, NavigationStop, NavigationView, TripDetail } from '@wayfinder/shared';
import { endTrip, getTrip, toApiError, type ApiError } from '../api';
import { ConfirmDialog } from '../ConfirmDialog';
import { keyFor } from '../confirmation';
import { ErrorNotice } from '../ErrorNotice';
import { watchLocation, type LocationProblem } from '../locationSource';
import { deadlineChange, stopName } from '../navigationBanners';
import type { NavigationMapData } from '../NavigationOverlay';
import { Simulator } from '../simulator';
import { Banner } from '../ui/Banner';
import { Button } from '../ui/Button';
import { useTripsOver } from '../tripsOver';
import { toTop } from '../ui/reveal';
import { useNavigation } from '../useNavigation';
import { AddStop } from './AddStop';
import { ArrivalView } from './ArrivalView';
import { ClosureCard } from './ClosureCard';
import { insertName, useNames } from './confirmedNames';
import { currentCard } from './currentCard';
import { DoneView, endedText } from './DoneView';
import { FreeMap } from './FreeMap';
import { LocationNotice, RouteNotices } from './RouteNotices';
import { TripActions } from './TripActions';
import { TripBar } from './TripBar';
import { TripCard } from './TripCard';
import { MessageLine, TripMessagesProvider } from './TripMessages';
import { mayHaveArrived, menuNotes } from './tripTimes';
import type { Drive } from './useGlide';

const FRESH_MS = 10_000;

type Question = 'cancel' | 'complete' | 'arrive';

/** One trip under way. It starts a confirmed trip with the first position. Give it `key={tripId}`. */
export function TripPanel(props: {
  tripId: string;
  plannedStart: LatLngPoint | null;
  onMap: (map: NavigationMapData | null) => void;
  onOpenTrip: (tripId: string) => void;
  onClose: (then: 'planning' | 'history') => void;
  /** "Plan another trip": to "Where to?", without the answer this trip came from. */
  onHome: () => void;
  /** The page's polite live region: the arrival and the end of the trip, each said once. */
  announce: (text: string) => void;
}) {
  const navigation = useNavigation(props.tripId);
  const { view, route, error, failed, gone, busy } = navigation;
  /** The same element in every state below, so it keeps the focus when the state changes. */
  const section = useRef<HTMLElement>(null);
  // The button that opened the trip is gone. Once for each trip: the panel has `key={tripId}`.
  useEffect(() => {
    if (document.querySelector('dialog[open], [role=menu]')) return;
    section.current?.focus({ preventScroll: true });
  }, []);
  const [asking, setAsking] = useState<Question | null>(null);
  /** The stop that "Mark as arrived" asks about. The next one can change while the user reads. */
  const [marking, setMarking] = useState<NavigationStop | null>(null);
  /** The control that was used last. Only that one looks busy. */
  const [used, setUsed] = useState<'arrive' | 'onward' | 'menu' | null>(null);
  const waiting = busy ? used : null;
  /** The place of "Add a stop" among the buttons of the bar. */
  const [addPlace, setAddPlace] = useState<HTMLElement | null>(null);
  const [problem, setProblem] = useState<LocationProblem | null>(null);
  const [attempt, setAttempt] = useState(0);
  const fresh = useFresh(route?.revision);
  const open = view?.status === 'confirmed' || view?.status === 'active';
  const names = useNames(props.tripId, view && view.stopCount);
  const finishedAt = useFinishedAt(view, failed?.error ?? null);
  const announcement = announcementOf(view, open);
  const deadlineStatus = (open && view?.deadline?.status) || null;
  const { announce } = props;
  /** What was said last. A new minute of the arrival is no news: only another status is. */
  const said = useRef({ announcement: '', deadlineStatus });
  useEffect(() => {
    const before = said.current;
    said.current = { announcement, deadlineStatus: deadlineStatus ?? before.deadlineStatus };
    const news = announcement !== before.announcement && announcement ? [announcement] : [];
    const changed = before.deadlineStatus !== null && deadlineStatus !== before.deadlineStatus;
    if (changed && view?.deadline && deadlineStatus) news.push(deadlineChange(view.deadline));
    if (news.length > 0) announce(news.join('. '));
  }, [announcement, deadlineStatus]);

  const tripsOver = useTripsOver();
  const over = gone || (view !== null && !open);
  useEffect(() => {
    if (over) tripsOver.add([props.tripId]);
  }, [over]);

  // The trip, the arrival and the end of it each open at the top.
  useLayoutEffect(toTop, [view?.arrived, over]);

  const { onMap } = props;
  /** Of the simulator only. */
  const [drive, setDrive] = useState<Drive>();
  const position = view?.position ?? null;
  const destinationName = names?.at(-1)?.name;
  const nextSeq = view?.nextStop?.seq ?? null;
  const arrived = view?.arrived ?? false;
  const offRoute = view !== null && (view.offRoute || view.rerouting);
  const closedLine = view?.closure?.encodedPolyline ?? null;
  const detourLine = view?.closure?.offer?.detour.encodedPolyline ?? null;
  useEffect(() => {
    const trip = { id: props.tripId, nextSeq, arrived, offRoute, over };
    const closure = closedLine === null ? null : { closed: closedLine, detour: detourLine };
    onMap({ route, position, trip, closure, drive, ...(destinationName && { destinationName }) });
  }, [
    ...[onMap, route, position, destinationName, nextSeq, arrived, offRoute, over],
    ...[closedLine, detourLine, drive],
  ]);

  const watching = open && !gone;
  useEffect(() => {
    if (!watching || Simulator) return;
    setProblem(null);
    return watchLocation(navigation.move, setProblem);
  }, [watching, attempt]);

  /** The section is the same element in every state. */
  const calm = (content: ReactNode) => (
    <section ref={section} tabIndex={-1} aria-label="Trip" className="wf-trip wf-trip--calm">
      <div className="wf-trip-calm">{content}</div>
    </section>
  );
  if (gone) {
    return calm(
      <>
        <Banner tone="error">This trip no longer exists.</Banner>
        <Leave onClose={props.onClose} />
      </>,
    );
  }
  if (error?.code === 'another_trip_active' && error.tripId) {
    return calm(
      <OtherTrip
        tripId={error.tripId}
        onOpen={props.onOpenTrip}
        onEnded={navigation.retry}
        onClose={props.onClose}
      />,
    );
  }
  if (!view) {
    return calm(
      <>
        <h2 className="wf-trip-calm-title">Navigation</h2>
        {error ? (
          <ErrorNotice error={error} onRetry={navigation.retry} />
        ) : (
          <p role="status">Loading…</p>
        )}
        <Leave onClose={props.onClose} />
      </>,
    );
  }
  if (!open) {
    return calm(
      <DoneView
        view={view}
        names={names}
        finishedAt={finishedAt.time}
        onClose={(then) => (then === 'planning' ? props.onHome() : props.onClose(then))}
      />,
    );
  }

  const { nextStop } = view;
  const active = view.status === 'active';
  const atDestination = arrived && nextStop?.kind === 'destination';
  const answer = (question: Question) => {
    setAsking(null);
    setUsed(question === 'arrive' ? 'arrive' : 'menu');
    if (question === 'arrive') {
      if (marking) void navigation.arrive(marking);
      return;
    }
    if (question === 'complete') finishedAt.expect();
    void navigation.end(question);
  };
  const tryAgain = () => {
    if (failed?.action === 'complete') finishedAt.expect();
    failed?.again();
  };
  const finish = () => {
    setUsed('onward');
    finishedAt.expect();
    void navigation.end('complete');
  };

  const location = problem && (
    <LocationNotice problem={problem} onTryAgain={() => setAttempt(attempt + 1)} />
  );
  const trouble = failed ? (
    <ErrorNotice error={failed.error} onRetry={tryAgain} />
  ) : (
    error && <ErrorNotice error={error} onRetry={navigation.retry} />
  );
  const card = currentCard(view);

  return (
    <section
      ref={section}
      tabIndex={-1}
      aria-label="Trip"
      className={active ? 'wf-trip' : 'wf-trip wf-trip--calm'}
    >
      {active ? (
        <TripMessagesProvider>
          {(messages) => (
            <>
              <div className="wf-trip-top">
                {card === 'arrived' && (
                  <ArrivalView
                    view={view}
                    names={names}
                    busy={busy}
                    waiting={waiting === 'onward'}
                    onContinue={(seq) => {
                      setUsed('onward');
                      void navigation.next(seq);
                    }}
                    onFinish={finish}
                  />
                )}
                {/* Always here: it goes on looking and telling, also while another card is up. */}
                <ClosureCard
                  tripId={props.tripId}
                  view={view}
                  navigation={navigation}
                  announce={announce}
                  onDecided={() => section.current?.focus({ preventScroll: true })}
                />
                {card === 'next' && <TripCard view={view} />}
                {messages}
              </div>
              {location}
              <RouteNotices view={view} fresh={fresh} />
              {trouble && <MessageLine tone="error">{trouble}</MessageLine>}
              <FreeMap />
              {nextStop && (
                <AddStop
                  tripId={props.tripId}
                  arrived={arrived}
                  atDestination={atDestination}
                  stopCount={view.stopCount}
                  revision={view.revision}
                  place={addPlace}
                  onAdded={({ seq, name, category }) => {
                    insertName(props.tripId, seq, { name, category });
                    announce('Stop added');
                    navigation.refresh();
                  }}
                />
              )}
              <TripBar view={view} names={names}>
                <TripActions
                  notes={menuNotes(view)}
                  canMarkArrived={nextStop !== null && !arrived}
                  arrivalLikely={mayHaveArrived(view, problem !== null)}
                  atDestination={atDestination}
                  busy={busy}
                  waiting={waiting === 'onward' ? null : waiting}
                  onChoose={(choice) => {
                    if (choice === 'arrive') setMarking(nextStop);
                    setAsking(choice);
                  }}
                >
                  <span ref={setAddPlace} className="wf-add-stop-place" />
                </TripActions>
              </TripBar>
            </>
          )}
        </TripMessagesProvider>
      ) : (
        <div className="wf-trip-calm">
          <h2 className="wf-trip-calm-title">Starting your trip</h2>
          {location}
          {!problem && !error && <p role="status">Starting from your current location…</p>}
          {trouble}
          <Leave onClose={props.onClose} />
        </div>
      )}
      {/* Development only. */}
      {Simulator && (
        <Suspense fallback={null}>
          <Simulator
            route={route}
            start={props.plannedStart}
            position={position}
            arrived={arrived}
            onFix={navigation.move}
            wait={navigation.wait}
            onDrive={setDrive}
            tripId={props.tripId}
            closure={active ? (view.closure ?? null) : null}
            onView={navigation.show}
          />
        </Suspense>
      )}
      {asking === 'arrive' && nextStop && marking && (
        <ConfirmDialog
          title={`Mark ${stopName(marking)} as arrived?`}
          confirmLabel="Mark as arrived"
          confirmTone="primary"
          onCancel={() => setAsking(null)}
          onConfirm={() => answer('arrive')}
        >
          <p>Use this when you are there and the app has not noticed.</p>
        </ConfirmDialog>
      )}
      {asking === 'cancel' && (
        <ConfirmDialog
          title="Cancel this trip?"
          confirmLabel="Yes, cancel trip"
          confirmTone="destructive"
          cancelLabel="Keep driving"
          onCancel={() => setAsking(null)}
          onConfirm={() => answer('cancel')}
        >
          <p>Navigation ends. The trip stays in your history as cancelled.</p>
        </ConfirmDialog>
      )}
      {asking === 'complete' && (
        <ConfirmDialog
          title="Complete this trip now?"
          confirmLabel="Yes, complete trip"
          confirmTone="primary"
          cancelLabel="Keep driving"
          onCancel={() => setAsking(null)}
          onConfirm={() => answer('complete')}
        >
          <p>The app has not seen you arrive at the destination yet. Navigation ends.</p>
        </ConfirmDialog>
      )}
    </section>
  );
}

/** The arrival, or the end of the trip, for the polite live region. */
function announcementOf(view: NavigationView | null, open: boolean): string {
  if (!view) return '';
  if (!open) return endedText(view);
  if (view.status === 'active' && view.arrived && view.nextStop) {
    return `Arrived at ${stopName(view.nextStop)}`;
  }
  return '';
}

/**
 * The device time at which this session's complete or finish succeeded. `expect()` is called when
 * the user asks; the time is taken when the trip is then seen completed. Never a server time.
 */
function useFinishedAt(view: NavigationView | null, error: ApiError | null) {
  const expecting = useRef(false);
  const [time, setTime] = useState<string | null>(null);
  const status = view?.status;
  // A request that failed is not a finish.
  if (error) expecting.current = false;
  useEffect(() => {
    if (status === 'completed' && expecting.current && time === null) {
      expecting.current = false;
      setTime(new Date().toISOString());
    }
  }, [status]);
  return {
    time,
    expect: () => {
      expecting.current = true;
    },
  };
}

function Leave({ onClose }: { onClose: (then: 'planning' | 'history') => void }) {
  return (
    <p className="wf-trip-leave">
      <button type="button" className="wf-text-button" onClick={() => onClose('planning')}>
        Back to planning
      </button>
      <button type="button" className="wf-text-button" onClick={() => onClose('history')}>
        History
      </button>
    </p>
  );
}

/** Only one trip can be active. This is the one in the way. */
function OtherTrip(props: {
  tripId: string;
  onOpen: (tripId: string) => void;
  onEnded: () => void;
  onClose: (then: 'planning' | 'history') => void;
}) {
  const { tripId } = props;
  const [trip, setTrip] = useState<TripDetail | null>(null);
  const [asking, setAsking] = useState(false);
  const [ending, setEnding] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const tripsOver = useTripsOver();

  useEffect(() => {
    getTrip(tripId).then(setTrip, () => undefined); // its name is a help, not a need
  }, [tripId]);

  async function end(): Promise<void> {
    setAsking(false);
    setError(null);
    setEnding(true);
    try {
      await endTrip(tripId, 'cancel', keyFor(`${tripId}:cancel`));
      tripsOver.add([tripId], true);
      props.onEnded();
    } catch (err) {
      setError(toApiError(err));
    } finally {
      setEnding(false);
    }
  }

  const destination = trip?.stops.at(-1);
  return (
    <>
      <h2 className="wf-trip-calm-title">Another trip is active</h2>
      <p className="wf-trip-calm-line">
        {destination ? (
          <>
            To <strong>{destination.name ?? destination.label}</strong>
          </>
        ) : (
          'Your active trip'
        )}
      </p>
      <div className="wf-trip-actions">
        <Button variant="primary" onClick={() => props.onOpen(tripId)}>
          Open
        </Button>
        <Button
          variant="destructive"
          disabled={ending}
          aria-busy={ending || undefined}
          onClick={() => setAsking(true)}
        >
          End trip
        </Button>
      </div>
      {error && <ErrorNotice error={error} onRetry={() => void end()} />}
      <Leave onClose={props.onClose} />
      {asking && (
        <ConfirmDialog
          title="End the active trip?"
          confirmLabel="Yes, end trip"
          confirmTone="destructive"
          cancelLabel="Keep the active trip"
          onCancel={() => setAsking(false)}
          onConfirm={() => void end()}
        >
          <p>It stays in your history as cancelled. Then the trip you chose starts.</p>
        </ConfirmDialog>
      )}
    </>
  );
}

/** True for a moment after `revision` changed. */
function useFresh(revision: number | undefined): boolean {
  const [seen, setSeen] = useState(revision);
  useEffect(() => {
    const timer = window.setTimeout(() => setSeen(revision), FRESH_MS);
    return () => window.clearTimeout(timer);
  }, [revision]);
  return revision !== undefined && revision !== seen;
}
