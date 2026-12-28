import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { LatLngPoint } from '@wayfinder/shared';
import { ErrorNotice } from './ErrorNotice';
import { HistoryView } from './history/HistoryView';
import { MapPanel } from './MapPanel';
import { MapShownContext, PlanningMapContext } from './map/PlanningMapContext';
import { manualRoute, type PlanningMapModel } from './map/planningMap';
import type { NavigationMapData } from './NavigationOverlay';
import { OpenTripContext } from './openTrip';
import { PhotoCacheProvider } from './photos/PhotoCacheProvider';
import { PlanningScreen, type PlanningStage } from './planning/PlanningScreen';
import { PreferencesView } from './preferences/PreferencesView';
import { ProductionHealth } from './ProductionHealth';
import { keepTrip, keptTrip } from './thisTab';
import { forgetRoad } from './trip/drivenRoad';
import { TripPanel } from './trip/TripPanel';
import { TripsOverContext } from './tripsOver';
import { ActionSlotContext } from './ui/ActionSlot';
import { AppShell } from './ui/AppShell';
import { BackSlotContext } from './ui/BackSlot';
import { watchInputMode } from './ui/inputMode';
import { PanelHeader } from './ui/PanelHeader';
import { toTop } from './ui/reveal';
import { useAsk, type Ask } from './useAsk';
import { useJourney } from './useJourney';
import { usePageEntry, type Page } from './usePageEntry';

/** A production build replaces `DEV` with false, so the status bar is left out of the bundle. */
const DevStatusBar = import.meta.env.DEV ? lazy(() => import('./DevStatusBar')) : null;

export function App() {
  useEffect(watchInputMode, []);
  const journey = useJourney(() => ask.clear());
  const ask: Ask = useAsk(journey.expire);
  const { preview } = journey;
  /** The page that is open over planning. */
  const [page, setPage] = useState<Page | null>(null);
  const openHistory = () => showPage('history');
  /** Counts the visits to Preferences: "home" may have been saved there. */
  const [savedVersion, setSavedVersion] = useState(0);
  useEffect(() => {
    if (page === 'preferences') setSavedVersion((n) => n + 1);
  }, [page]);
  const plan = ask.response?.kind === 'plan' ? ask.response : null;
  const planned = plan?.route ?? preview.route;
  const [mapShown, setMapShown] = useState(true);
  /** What a planning stage asked the map to draw; without one, the manual route. */
  const [published, setPublished] = useState<PlanningMapModel | null>(null);
  const manual = preview.route;
  const destinationName = journey.picks.destination?.name;
  const planningMap = useMemo<PlanningMapModel | null>(() => {
    if (published) return published;
    if (!manual) return null;
    const route = manualRoute(manual, destinationName);
    return { routes: [route], selected: 0, timeZone: manual.timeZone };
  }, [published, manual, destinationName]);
  // Every time the route made by hand is offered again after a request in words.
  const setAside = ask.unmet || plan !== null;
  const wasSetAside = useRef(setAside);
  useEffect(() => {
    if (wasSetAside.current && !setAside) journey.renew();
    wasSetAside.current = setAside;
  }, [setAside]);
  /** The trip that is being navigated, or started, and where the plan it was opened from begins. */
  const [trip, setTrip] = useState<{ id: string; plannedStart: LatLngPoint | null } | null>(() => {
    // The tab was loaded again during a trip: it goes on.
    const id = keptTrip();
    return id === null ? null : { id, plannedStart: null };
  });
  const tripId = trip?.id ?? null;
  /** Trips opened in this page that are not over yet: the user may be driving one of them. */
  const opened = useRef(new Set(tripId === null ? [] : [tripId]));
  /** The trip that the open page was opened from. The browser's "back" goes to it again. */
  const tripBefore = useRef<typeof trip>(null);
  const setEntry = usePageEntry((to) => {
    const before = tripBefore.current;
    if (to === null) setTrip((now) => now ?? before);
    else leaveTrip();
    tripBefore.current = to === null ? null : trip;
    setPage(to);
  });
  function showPage(to: Page | null): void {
    tripBefore.current = to === null ? null : trip;
    setPage(to);
    setEntry(to);
  }
  function openTrip(id: string): void {
    // The page stays under the trip, but "back" would have nothing to close.
    tripBefore.current = null;
    setEntry(null);
    opened.current.add(id);
    setAnnouncement('');
    setTrip({ id, plannedStart: planned?.waypoints[0] ?? null });
  }
  const [navigationMap, setNavigationMap] = useState<NavigationMapData | null>(null);
  /** The shell's action slot, where the planning stage puts its primary action. */
  const [actionSlot, setActionSlot] = useState<HTMLElement | null>(null);
  /** The place of the wordmark, where a planning stage can put its way back. */
  const [backSlot, setBackSlot] = useState<HTMLElement | null>(null);
  /** The page's one polite live region for planning: selection, ranking, clarification, no plan. */
  const [announcement, setAnnouncement] = useState('');
  // What was said about an answer goes with it. A trip has news of its own, and clears it itself.
  useEffect(() => {
    if (ask.response === null && tripId === null) setAnnouncement('');
  }, [ask.response]);
  const planning = page === null && tripId === null;
  const [stage, setStage] = useState<PlanningStage>('start');
  // They all scroll in the same panel: each would open where the one before it was left. An answer
  // that comes under History or a trip is not on screen yet.
  useLayoutEffect(toTop, [page, tripId, planning && stage]);
  const [saving, setSaving] = useState(false);
  /** Counts the ways home: each one moves the focus to "Where to?". */
  const [homeward, setHomeward] = useState(0);
  const [over, setOver] = useState<ReadonlySet<string>>(new Set());
  /** A plan or a route from where the device was goes with that start. A typed one keeps both. */
  const forgetDeviceStart = useCallback(() => {
    if (journey.forgetDeviceStart()) ask.clear();
  }, []);
  const addOver = useCallback((ids: readonly string[], underWay?: boolean) => {
    ids.forEach(forgetRoad);
    if (underWay ?? ids.some((id) => opened.current.has(id))) forgetDeviceStart();
    ids.forEach((id) => opened.current.delete(id));
    setOver((now) => (ids.every((id) => now.has(id)) ? now : new Set([...now, ...ids])));
  }, []);
  const tripsOver = useMemo(() => ({ ids: over, add: addOver }), [over, addOver]);
  const running = tripId !== null && !over.has(tripId) ? tripId : null;
  useEffect(() => keepTrip(running), [running]);

  /** Something is on screen, or on its way, that was planned and can still be used. */
  const planOpen = useRef(false);
  useEffect(() => {
    planOpen.current = ask.loading || ask.response !== null || preview.route !== null;
  });
  function onDeleted(what: 'trip' | 'history', tripIds: readonly string[]): void {
    const before = tripBefore.current;
    if (before && (what === 'history' || tripIds.includes(before.id))) tripBefore.current = null;
    if (what === 'history') {
      // Every plan is gone on the server, so none here could be confirmed.
      journey.clearRoute();
      forgetDeviceStart();
      ask.clear();
    } else if (!planOpen.current) forgetDeviceStart();
  }

  function leaveTrip(): void {
    setTrip(null);
    setNavigationMap(null);
    setAnnouncement('');
  }
  function closeNavigation(then: 'planning' | Page): void {
    leaveTrip();
    showPage(then === 'planning' ? null : then);
  }

  /** To "Where to?", as Edit does it: the answer goes, the request text and the start stay. */
  function goHome(): void {
    closeNavigation('planning');
    if (stage !== 'start') ask.clear();
    setHomeward(homeward + 1);
  }
  // Never away from a trip that is not over, nor from one that is being saved.
  const canGoHome = !saving && (tripId ? over.has(tripId) : page !== null || stage !== 'start');

  return (
    <TripsOverContext value={tripsOver}>
      <OpenTripContext value={openTrip}>
        <PlanningMapContext value={setPublished}>
          <PhotoCacheProvider>
            <ActionSlotContext value={planning ? actionSlot : null}>
              <AppShell
                // One frame from the first step of planning to the saved trip (PlanFrame.tsx).
                previewing={planning && published?.flying === true}
                status={
                  <p id="wf-announce" className="wf-sr-only" role="status" aria-live="polite">
                    {announcement}
                  </p>
                }
                layout={
                  tripId !== null
                    ? 'trip'
                    : page
                      ? 'floating'
                      : stage === 'start'
                        ? 'start'
                        : 'planning'
                }
                header={
                  DevStatusBar ? (
                    <Suspense fallback={null}>
                      <DevStatusBar turn={{ running: ask.loading, answer: ask.response }} />
                    </Suspense>
                  ) : undefined
                }
                panel={
                  <div className="panel">
                    <PanelHeader
                      backSlot={setBackSlot}
                      onHome={canGoHome ? goHome : null}
                      link={
                        <div className="wf-panel-links">
                          {(page && !tripId
                            ? ([['planning', 'Back to planning']] as const)
                            : ([
                                ['preferences', 'Preferences'],
                                ['history', 'History'],
                              ] as const)
                          ).map(([to, label]) => (
                            <button
                              key={to}
                              type="button"
                              className="wf-text-button"
                              onClick={() =>
                                tripId
                                  ? closeNavigation(to)
                                  : showPage(to === 'planning' ? null : to)
                              }
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                      }
                    />
                    {!import.meta.env.DEV && <ProductionHealth />}
                    {trip && tripId && (
                      <TripPanel
                        key={tripId}
                        tripId={tripId}
                        plannedStart={trip.plannedStart}
                        onMap={setNavigationMap}
                        onOpenTrip={openTrip}
                        onClose={closeNavigation}
                        onHome={goHome}
                        announce={setAnnouncement}
                      />
                    )}
                    {page === 'history' && !tripId && <HistoryView onDeleted={onDeleted} />}
                    {page === 'preferences' && !tripId && <PreferencesView />}
                    {/* Hidden, not removed, so that everything typed and picked is still there. */}
                    <div hidden={!planning} className="wf-planning-page">
                      {journey.expired && !plan && (
                        <ErrorNotice
                          error={{ message: 'Search results expired, please search again.' }}
                        />
                      )}
                      <MapShownContext value={mapShown}>
                        <BackSlotContext value={planning ? backSlot : null}>
                          <PlanningScreen
                            ask={ask}
                            journey={journey}
                            active={planning}
                            onOpenHistory={openHistory}
                            onHome={goHome}
                            announce={setAnnouncement}
                            homeward={homeward}
                            savedVersion={savedVersion}
                            onStage={setStage}
                            onSaving={setSaving}
                            onTripOver={forgetDeviceStart}
                          />
                        </BackSlotContext>
                      </MapShownContext>
                    </div>
                  </div>
                }
                action={planning ? <div ref={setActionSlot} className="wf-action-target" /> : null}
                map={
                  <MapPanel
                    // History has no route of its trips, and the one behind it is of another trip.
                    planning={page === 'history' ? null : planningMap}
                    navigation={navigationMap}
                    onShown={setMapShown}
                  />
                }
              />
            </ActionSlotContext>
          </PhotoCacheProvider>
        </PlanningMapContext>
      </OpenTripContext>
    </TripsOverContext>
  );
}
