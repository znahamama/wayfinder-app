// The planning panel: chooses the stage from the existing state. Start (both modes), Planning,
// Clarify, then the solved stages. Start stays mounted, hidden, so what was typed and picked is
// still there when the user comes back; the manual panels stay mounted in the same way.
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { LiveMap } from '../map/planningMap';
import { usePublishMap } from '../map/PlanningMapContext';
import { useMapInsets } from '../map/useMapFrame';
import { DestinationPanel } from '../DestinationPanel';
import { ManualPanels } from '../ManualPanels';
import { OriginPanel } from '../OriginPanel';
import { DriveBetween, RouteSummary } from '../RouteSummary';
import { StopPicker } from '../StopPicker';
import { START_WORDS, YOUR_LOCATION, resultsFromGoogle, startLabel } from '../lib/copy';
import { PreferenceActionsContext, type PreferenceActions } from '../preferences/PreferenceActions';
import type { Ask } from '../useAsk';
import { toApiOrigin, type Journey } from '../useJourney';
import { useStart } from '../useStart';
import { ActionSlot, ActionSlotContext } from '../ui/ActionSlot';
import { Button } from '../ui/Button';
import { Icon, type IconName } from '../ui/Icon';
import { AnswerPanel } from './AnswerPanel';
import { ClarifyView } from './ClarifyView';
import { COMPOSER_FORM, ComposerCard, Examples, type ComposerHandle } from './ComposerCard';
import { ModeSwitch, type PlanningMode } from './ModeSwitch';
import { PlanFrame } from './PlanFrame';
import { PlanningProgress, Seconds, Understood } from './PlanningProgress';
import { RunningTrip } from './RunningTrip';
import { SolvedFlow } from './SolvedFlow';
import { useSoftMove } from './useSoftMove';
import { useStartRoom } from './useStartRoom';

/** Each is true of the app today, and has to stay true. */
const FACTS: ReadonlyArray<[IconName, string]> = [
  ['map-pin', 'Real places from Google'],
  ['clock', 'Routes checked before you confirm'],
  ['check', 'A trip is saved only when you confirm'],
];

/** What "Plan trip" needs, in the order in which it is asked for. */
const MISSING = {
  request: 'Say where you want to go.',
  start: 'Add where you are starting from.',
} as const;

export type PlanningStage = 'start' | 'planning' | 'clarify' | 'solved';

export function PlanningScreen(props: {
  ask: Ask;
  journey: Journey;
  /** False while History or a trip is open over it: then focus is left alone. */
  active: boolean;
  onOpenHistory: () => void;
  onHome: () => void;
  /** Says what changed to screen-reader users, through the page's one polite live region. */
  announce: (message: string) => void;
  /** Goes up each time the user comes back from Preferences, where they may have saved a place. */
  savedVersion: number;
  /** Goes up each time the user is sent back to "Where to?". */
  homeward: number;
  onStage: (stage: PlanningStage) => void;
  onSaving: (saving: boolean) => void;
  /** The trip saved from the plan or the route on screen has ended or was deleted. */
  onTripOver: () => void;
}) {
  const { ask, journey, announce } = props;
  const { picks } = journey;
  const { response } = ask;
  const [mode, setMode] = useState<PlanningMode>('describe');
  const { band, composer: composerBox } = useMapInsets();
  const actionSlot = useContext(ActionSlotContext);
  const composer = useRef<ComposerHandle>(null);
  const solved =
    response?.kind === 'plan' || response?.kind === 'no_feasible_plan' ? response : null;
  const plan = response?.kind === 'plan' ? response : null;

  const planWithout = useRef(ask.planWithout);
  planWithout.current = ask.planWithout;
  const preferences = useMemo<PreferenceActions>(
    () => ({
      planWithout: (keys) => planWithout.current(keys),
      blockedBy: (solved?.kind === 'no_feasible_plan' && solved.blockedBy) || [],
      canRemember: (solved?.kind === 'plan' && solved.canRemember) || [],
    }),
    [solved],
  );

  // Once the request is edited, "Try AI again" would send words that are no longer on screen.
  const unplanned =
    response?.kind === 'cannot_plan' || (response?.kind === 'fallback' && !ask.edited)
      ? response
      : null;
  const answerPanel = useRef<HTMLDivElement>(null);
  const manualStart = useRef<HTMLHeadingElement>(null);
  const toManualStart = useRef(false);

  let stage: PlanningStage = 'start';
  if (mode === 'describe') {
    if (ask.loading) stage = 'planning';
    else if (response?.kind === 'clarification') stage = 'clarify';
    else if (solved) stage = 'solved';
  }

  const { onStage, homeward } = props;
  // Before the screen is painted: the stage decides where the panel is.
  useLayoutEffect(() => onStage(stage), [stage]);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (homeward > 0) title.current?.focus();
  }, [homeward]);

  // The assistant could not plan: the same request goes on by hand, with the text kept.
  useEffect(() => {
    if (response?.kind === 'fallback') setMode('manual');
    if (response?.kind === 'clarification') {
      announce(`${response.question} ${resultsFromGoogle(response.options.length)}`);
    }
    // Only for a new answer: coming back from History or a trip moves no focus to an old one.
    if (props.active) answerPanel.current?.focus();
  }, [response]);

  // The button that was pressed is hidden now. The heading, not the field: no keyboard opens.
  useEffect(() => {
    if (mode === 'manual' && toManualStart.current) manualStart.current?.focus();
    toManualStart.current = false;
  }, [mode]);

  // Before a plan the map shows the start, when its position is known, and while planning what the
  // server has told so far. The position is for the map alone: requests send the ref of a place.
  // ClarifyView adds the results. On the Start stage a route made by hand is drawn instead, with its
  // own markers.
  const publish = usePublishMap();
  const origin =
    picks.origin?.kind === 'gps' ? picks.origin : (picks.origin?.place.location ?? null);
  const startOnly =
    stage === 'planning' ||
    (stage === 'start' && origin !== null && journey.preview.route === null);
  const startName = picks.origin?.kind === 'place' ? picks.origin.place.name : YOUR_LOCATION;
  const { facts } = ask;
  const live = useMemo<LiveMap | null>(
    () =>
      stage === 'planning'
        ? {
            startLabel: startLabel(startName),
            places: (facts.places ?? []).map(({ name, location }) => ({
              name,
              position: location,
            })),
            road: facts.road,
            stops: (facts.stops ?? []).map(({ category, location }) => ({
              category,
              position: location,
            })),
            comparing: facts.comparing,
          }
        : null,
    [stage, startName, facts],
  );
  useEffect(() => {
    if (!startOnly) return;
    publish({
      routes: [],
      selected: 0,
      timeZone: '',
      origin: origin && { lat: origin.lat, lng: origin.lng },
      ...(live && { live }),
    });
    return () => publish(null);
  }, [startOnly, origin?.lat, origin?.lng, live]);

  /** The page was loaded again, and there was no start since. */
  const [startLost, setStartLost] = useState(ask.restored);
  useEffect(() => {
    if (picks.origin) setStartLost(false);
  }, [picks.origin]);

  // What the request says about the start. Read only while its field is on screen.
  const startField = useRef<HTMLInputElement>(null);
  const useWords = useRef<HTMLButtonElement>(null);
  const describing = props.active && stage === 'start' && mode === 'describe';
  const start = useStart({
    journey,
    text: ask.text,
    // A saved start is asked about again wherever it is shown.
    active:
      describing ||
      (props.active &&
        stage === 'start' &&
        picks.origin?.kind === 'place' &&
        !!picks.origin.isSaved),
    savedVersion: props.savedVersion,
    field: startField,
  });

  const lacking = ask.text.trim() === '' ? 'request' : picks.origin === null ? 'start' : null;
  /** One plan is under review, or saved. */
  const [reviewing, setReviewing] = useState(false);
  /** "Plan trip" was pressed without this. The line about it goes once it is there. */
  const [asked, setAsked] = useState<keyof typeof MISSING | null>(null);
  /** How often it was pressed while the words left the start open, and the line was pointed to. */
  const [pointed, setPointed] = useState(0);
  useEffect(() => {
    setAsked(null);
    setPointed(0);
  }, [lacking, mode]);
  const isOpen = start.toDevice || start.conflict !== null || start.question !== null;
  useEffect(() => {
    if (!isOpen) setPointed(0);
  }, [isOpen]);
  const missing = asked !== null && asked === lacking ? asked : null;
  /** The focus goes to what is missing. Its line describes it, so it is read out there, once. */
  function askForMissing(): void {
    setAsked(lacking);
    if (lacking === 'request') composer.current?.focus();
    else startField.current?.focus();
  }

  /** "Plan trip" was pressed before it was known where the words start. It goes on by itself. */
  const [waiting, setWaiting] = useState(false);
  /** `goesOn`: not a press, but the end of the wait. Then a failure is not asked about again. */
  function planTrip(goesOn = false): void {
    if (ask.loading) return;
    setWaiting(false);
    if (lacking === 'request') return askForMissing();
    if (!start.settled || (!goesOn && start.canAskAgain())) {
      composer.current?.endVoice();
      start.settle();
      return setWaiting(true);
    }
    // The assistant would refuse a request that names another start than the one that is set.
    if (isOpen) {
      setPointed((n) => n + 1);
      if (start.toDevice) composer.current?.focus();
      else (start.conflict !== null ? useWords : startField).current?.focus();
      return;
    }
    if (start.later) {
      composer.current?.endVoice();
      start.locateFromWords();
      return setWaiting(true);
    }
    if (!start.toPlanWith) return askForMissing();
    composer.current?.endVoice();
    ask.ask(toApiOrigin(start.toPlanWith), picks.destination?.ref);
  }
  useEffect(() => {
    if (waiting && start.settled) planTrip(true);
  });
  // Whoever writes on, or goes elsewhere, has not asked for this plan.
  useEffect(() => setWaiting(false), [ask.text, describing]);

  const [stageBox, card, inCard, tripBox, foot] = [
    useRef<HTMLDivElement>(null),
    useRef<HTMLDivElement>(null),
    useRef<HTMLDivElement>(null),
    useRef<HTMLDivElement>(null),
    useRef<HTMLDivElement>(null),
  ];
  const routed = journey.preview.route !== null;
  useStartRoom(stageBox, card, [inCard, tripBox, foot], mode);
  useSoftMove(card, routed && band === 'desktop');
  /** The bottom of the card, which stays in view: "Confirm trip" of a route made by hand. */
  const [footSlot, setFootSlot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setFootSlot(foot.current), []);

  /** "Change your request" was pressed: the cursor goes into the words once they are on screen. */
  const toWords = useRef(false);
  useEffect(() => {
    if (stage === 'start' && toWords.current) composer.current?.edit();
    toWords.current = false;
  }, [stage]);

  function switchMode(next: PlanningMode): void {
    // Leaving the request in words: an answer still on its way is dropped.
    if (next === 'manual' && ask.loading) ask.clear();
    setMode(next);
  }

  return (
    <div className="wf-planning">
      <div
        ref={stageBox}
        hidden={stage !== 'start'}
        // The second class makes the map shorter on a phone (base.css), only while Start is on screen.
        // The third leaves room on the map for a route made by hand (planning.css): from 1024 px the
        // card stands at the left then, whatever the way to plan.
        className={[
          'wf-planning-stage',
          stage === 'start' && props.active && 'wf-start-stage',
          routed && 'wf-start-stage--route',
        ]
          .filter(Boolean)
          .join(' ')}
      >
        <div ref={composerBox} className="wf-hero">
          <div ref={tripBox} className="wf-start-trip">
            <RunningTrip active={props.active && stage === 'start'} />
          </div>
          <header className="wf-screen-head">
            <h2 ref={title} tabIndex={-1} className="wf-screen-title">
              Where to?
            </h2>
            <p className="wf-screen-sub">
              Say it the way you would to a friend. Wayfinder finds real places and checks each
              plan&apos;s timing before you go.
            </p>
          </header>
          {/* The one card. From 768 px it is over the map, and the only part of Start that scrolls. */}
          <div ref={card} className="wf-start-column">
            <div ref={inCard}>
              <ModeSwitch mode={mode} onChange={switchMode} />
              {unplanned && (
                <AnswerPanel
                  ref={answerPanel}
                  answer={unplanned}
                  mode={mode}
                  onRetry={() => {
                    // Progress, a clarification and the plans show only in this mode.
                    setMode('describe');
                    ask.retry();
                  }}
                  onManual={() => {
                    toManualStart.current = true;
                    switchMode('manual');
                  }}
                />
              )}
              <div
                className={
                  // A dotted line goes on from the start to the rows below it.
                  mode === 'manual' && plan === null
                    ? 'wf-start-card wf-start-card--trip'
                    : 'wf-start-card'
                }
              >
                <div hidden={mode !== 'describe'} className="wf-start-request">
                  <ComposerCard
                    ref={composer}
                    ask={ask}
                    active={describing}
                    onPlan={() => planTrip()}
                    missing={missing === 'request' ? MISSING.request : null}
                    note={
                      start.toDevice ? { text: START_WORDS.toDevice, asked: pointed > 0 } : null
                    }
                    announce={announce}
                  />
                  {startLost && !start.later && !isOpen && start.note === null && (
                    <p role="status" className="hint">
                      Your words are back. Set the start again: a reload does not keep it.
                    </p>
                  )}
                </div>
                <OriginPanel
                  journey={journey}
                  start={start}
                  field={startField}
                  asked={pointed}
                  useWords={useWords}
                  missing={missing === 'start' ? MISSING.start : null}
                />
                {stage === 'start' && mode === 'describe' && (
                  // From 768 px in the card, beside the start. On a phone in the bar at the bottom.
                  <ActionSlotContext value={band === 'phone' ? actionSlot : null}>
                    <ActionSlot>
                      {/* Never off: pressed too early, it says what is missing. */}
                      <Button
                        variant="primary"
                        type="submit"
                        form={COMPOSER_FORM}
                        aria-busy={waiting || undefined}
                      >
                        {waiting ? START_WORDS.finding : 'Plan trip'}
                        {!waiting && <Icon name="arrow" size={20} />}
                      </Button>
                    </ActionSlot>
                  </ActionSlotContext>
                )}
              </div>
              <div hidden={mode !== 'manual'} className="wf-manual">
                <ManualPanels planShown={plan !== null} onEdit={journey.recalculate}>
                  <DriveBetween journey={journey} to="stop" />
                  <StopPicker journey={journey} />
                  <DriveBetween journey={journey} to="destination" />
                  <DestinationPanel journey={journey} prefill={ask.prefill} heading={manualStart} />
                  {/* On a phone "Confirm trip" is in the bar at the bottom, as "Plan trip" is. */}
                  <ActionSlotContext
                    value={band === 'phone' && mode === 'manual' ? actionSlot : footSlot}
                  >
                    <RouteSummary
                      journey={journey}
                      unmet={ask.unmet}
                      onUseAnyway={ask.clear}
                      onTripOver={props.onTripOver}
                      onOpenHistory={props.onOpenHistory}
                    />
                  </ActionSlotContext>
                </ManualPanels>
              </div>
            </div>
            <div ref={foot} hidden={mode !== 'manual'} className="wf-start-foot" />
          </div>
          {mode === 'describe' && (
            <Examples
              onPick={(text) => {
                composer.current?.write(text);
                start.chooseText(text);
              }}
            />
          )}
        </div>
        {mode === 'describe' && (
          <ul className="wf-start-facts">
            {FACTS.map(([icon, fact]) => (
              <li key={fact}>
                <Icon name={icon} size={16} />
                <span>{fact}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {stage !== 'start' && (
        <PlanFrame
          text={ask.text}
          bar={!reviewing}
          onEdit={stage === 'planning' ? undefined : ask.clear}
          working={stage === 'planning' && <Seconds />}
          understood={stage === 'planning' && <Understood facts={facts} />}
        >
          {stage === 'planning' && (
            <PlanningProgress
              facts={facts}
              announce={announce}
              onManual={() => {
                ask.clear();
                setMode('manual');
              }}
            />
          )}

          {stage === 'clarify' && response?.kind === 'clarification' && (
            <ClarifyView
              // A second question starts over, with its own highlight.
              key={response.offerId}
              clarification={response}
              origin={origin}
              onPick={({ ref }) =>
                ask.choose({ offerId: response.offerId, slot: response.slot, ref })
              }
            />
          )}

          {stage === 'solved' && solved && (
            <PreferenceActionsContext value={preferences}>
              <SolvedFlow
                // A new answer starts over; a saved trip belongs to the old one.
                key={`${solved.solveId}:${solved.kind === 'plan' ? solved.proposalId : 'none'}`}
                answer={solved}
                ranking={ask}
                active={props.active}
                onEdit={ask.clear}
                onChangeRequest={() => {
                  toWords.current = true;
                  ask.clear();
                }}
                onTripOver={() => {
                  props.onTripOver();
                  ask.clear();
                }}
                onPlanAgain={ask.retry}
                onLeavePlans={ask.abandonRerank}
                onOpenHistory={props.onOpenHistory}
                onHome={props.onHome}
                announce={announce}
                onSaving={props.onSaving}
                onReviewing={setReviewing}
              />
            </PreferenceActionsContext>
          )}
        </PlanFrame>
      )}
    </div>
  );
}
