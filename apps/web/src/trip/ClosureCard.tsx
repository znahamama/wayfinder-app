// A closed road ahead: what is closed, who says so, and the way round when there is one. The card
// comes by itself, so it never takes the focus. The route changes only with "Take the way round".
// First where, then what the way round costs, then the decision. The rest is under "Details".
// It has the place at the top while there is something to decide. After that only a line stays.
import { useEffect, useRef } from 'react';
import { formatClock, type NavigationView, type RoadClosure } from '@wayfinder/shared';
import { ErrorNotice } from '../ErrorNotice';
import { difference, formatArrivalTime, formatDistance } from '../lib/format';
import { WAY_ROUND_TAKEN, deadlineText } from '../navigationBanners';
import { Banner } from '../ui/Banner';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { Chip } from '../ui/Chip';
import { Icon } from '../ui/Icon';
import type { Navigation } from '../useNavigation';
import { currentCard } from './currentCard';
import { CostLine, Details, NotWhileDriving } from './Decide';
import { MessageLine } from './TripMessages';
import { roughDistance } from './tripTimes';
import { TRIP_CHIP, outcomeOf, uncheckedHours, wayRoundCosts } from './tripWords';
import { useClosure } from './useClosure';

export const THROUGH = 'Your route goes through a simulated closure';
/** Always in view: nothing on this card may look like a real report. */
const SIMULATED = 'Simulated for testing, not real';
const MADE_UP = 'This closure was made for testing. It is not real.';
const COLOURS = 'On the map: your route in green, the way round in blue, the closed part in brown.';

export function ClosureCard(props: {
  tripId: string;
  view: NavigationView;
  navigation: Pick<Navigation, 'show' | 'refresh'>;
  announce: (text: string) => void;
  /** The button that was pressed is gone. */
  onDecided: () => void;
}) {
  const { view } = props;
  const closure = view.closure?.place === 'ahead' ? view.closure : null;
  const deciding = useClosure(props.tripId, closure, props.navigation, (how) => {
    if (how === 'taken') props.announce(WAY_ROUND_TAKEN);
    props.onDecided();
  });
  const news = closure ? newsOf(closure) : '';
  const said = useRef('');
  useEffect(() => {
    if (news && news !== said.current) props.announce(news);
    said.current = news;
  }, [news]);

  const { busy, failed, notTaken } = deciding;
  const trouble = (
    <>
      {notTaken && !closure?.offer?.changed && (
        <MessageLine tone="warning">
          <Banner tone="warning">{notTaken}</Banner>
        </MessageLine>
      )}
      {failed && (
        <MessageLine tone="error">
          <ErrorNotice error={failed.error} onRetry={failed.again} />
        </MessageLine>
      )}
    </>
  );
  if (!closure) return trouble;
  const ahead = roughDistance(closure.aheadM ?? 0);
  const look = (label: string) =>
    closure.canSearch && (
      <Button disabled={busy !== false} onClick={() => void deciding.look()}>
        {label}
      </Button>
    );
  // At a stop there is nothing to decide yet, and after a decision only the fact stays.
  if (currentCard(view) !== 'closed') {
    return (
      <>
        <MessageLine tone="warning">
          <Banner tone="warning" action={look('Look for a way round')}>
            {`${THROUGH}, ${ahead} ahead.`}
          </Banner>
        </MessageLine>
        {trouble}
      </>
    );
  }
  const { offer, message } = closure;
  const { timeZone } = view;
  const again = !offer && look(closure.state === 'failed' ? 'Try again' : 'Look again');
  return (
    <>
      <Card className="wf-trip-now wf-closure-card">
        <header className="wf-closure-head">
          <span className="wf-trip-mark wf-trip-mark--closed" aria-hidden="true">
            <Icon name="barrier" size={24} />
          </span>
          <div className="wf-trip-now-text">
            <h2 className="wf-trip-name">
              {ahead === '0 m' ? 'Road closed just ahead' : `Road closed in ${ahead}`}
            </h2>
            <p className="wf-trip-meta">{SIMULATED}</p>
          </div>
        </header>
        <div className="wf-trip-scroll">
          {offer ? (
            <>
              <CostLine
                outcome={outcomeOf(
                  wayRoundCosts(offer.detour.extraMinutes),
                  offer.detour,
                  timeZone,
                )}
                changed={offer.changed && 'Not taken yet: this has changed.'}
                alert={offer.changed !== undefined}
              />
              {uncheckedHours(offer.detour.notes).map((line) => (
                <p key={line} className="wf-add-stop-line">
                  {line}
                </p>
              ))}
              <NotWhileDriving />
            </>
          ) : (
            <p role="status" className="wf-trip-sentence">
              {message
                ? shortOf(closure, message)
                : 'Looking for a way round. Your trip goes on meanwhile.'}
            </p>
          )}
        </div>
        {offer && (
          <div className="wf-trip-decide">
            <Button
              variant="primary"
              disabled={busy !== false}
              aria-busy={busy === 'taking' || undefined}
              onClick={() => void deciding.take(offer.proposal)}
            >
              Take the way round
            </Button>
            <Button disabled={busy !== false} onClick={() => void deciding.keep(offer.proposal)}>
              Keep my route
            </Button>
          </div>
        )}
        {again && <div className="wf-trip-decide">{again}</div>}
        <Details>
          {offer && <Offer offer={offer} timeZone={timeZone} />}
          {!offer && message && shortOf(closure, message) !== message && <p>{message}</p>}
          {closure.notice && <p>Its notice says: “{closure.notice}”</p>}
          <p>
            {MADE_UP} Simulated report of {formatClock(closure.reportedIso, timeZone)}.
          </p>
          {offer && (
            <ul className="wf-add-stop-notes">
              {[...offer.detour.notes, COLOURS].map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          )}
        </Details>
      </Card>
      {trouble}
    </>
  );
}

/** What the server says about a search, in one line. A reason that is not known here stays as it is. */
function shortOf({ state, tooLate }: RoadClosure, message: string): string {
  if (state === 'failed') return 'The search for a way round failed. Your route has not changed.';
  if (!message.startsWith('No way round was found.')) return message;
  return tooLate
    ? 'No way round was found. It may be too late to turn off.'
    : 'No way round was found. Your route has not changed.';
}

/** Everything the digest covers is on the card: in its one sentence, here, or on the map. */
function Offer(props: { offer: NonNullable<RoadClosure['offer']>; timeZone: string }) {
  const { offer, timeZone } = props;
  const { detour } = offer;
  const time = (iso: string) => formatArrivalTime(iso, detour.asOfIso, timeZone);
  return (
    <>
      {offer.changed && <p>{offer.changed}</p>}
      <dl className="wf-add-stop-figures">
        <div>
          <dt>Difference</dt>
          <dd>
            {difference(detour.extraMinutes)}, {moreRoad(detour.extraMeters)}
          </dd>
        </div>
        <div>
          <dt>If the road were open</dt>
          <dd>{time(detour.arrivalIfOpenIso)}</dd>
        </div>
        <div>
          <dt>With the way round</dt>
          <dd>{time(detour.arrivalIso)}</dd>
        </div>
      </dl>
      {detour.deadline && (
        <p className="wf-add-stop-chips">
          <Chip status={TRIP_CHIP[detour.deadline.status]}>
            {deadlineText({ deadline: detour.deadline })}
          </Chip>
        </p>
      )}
      <p>Figures of {formatClock(detour.asOfIso, timeZone)}.</p>
    </>
  );
}

function moreRoad(meters: number): string {
  if (Math.abs(meters) < 50) return 'about the same distance';
  return `${formatDistance(Math.abs(meters))} ${meters > 0 ? 'more' : 'less'}`;
}

/** Said once for each state. Without the distance, which changes with every position. */
function newsOf({ state, offer, message }: RoadClosure): string {
  if (offer) {
    const cost = difference(offer.detour.extraMinutes);
    return `Road closed ahead, simulated. A way round was found: ${cost}`;
  }
  if (message) return `Road closed ahead, simulated. ${message}`;
  return state === 'kept' || state === 'taken' ? THROUGH : '';
}
