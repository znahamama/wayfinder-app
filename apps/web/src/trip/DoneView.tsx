import type { NavigationView } from '@wayfinder/shared';
import { formatTime } from '../lib/format';
import { PlaceName } from '../planning/PlaceName';
import { statusText } from '../TripView';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { pulseOnce } from '../ui/pulse';
import type { ConfirmedStop } from './confirmedNames';

/** The sentence the trip view has always shown when a trip ended. */
export const endedText = (view: Pick<NavigationView, 'status' | 'endMessage'>) =>
  view.endMessage ? `${statusText(view)}.` : `Trip ${view.status}.`;

/**
 * The end of a trip. `finishedAt` is the device time captured when this session's complete or
 * finish succeeded; no field of the server carries an end time, so without it there is no line.
 */
export function DoneView(props: {
  view: NavigationView;
  names: readonly ConfirmedStop[] | null;
  finishedAt: string | null;
  onClose: (then: 'planning' | 'history') => void;
}) {
  const { view, names } = props;
  const completed = view.status === 'completed';
  const destination = names?.at(-1)?.name;
  const stops = names?.slice(0, -1) ?? [];
  return (
    <div className="wf-done">
      {completed ? (
        <>
          <span
            className="wf-done-icon wf-done-icon--ok wf-pulse"
            aria-hidden="true"
            {...pulseOnce}
          >
            <Icon name="check" size={24} />
          </span>
          <h2 className="wf-done-title">
            {destination ? (
              <>
                You made it to <PlaceName name={destination} />
              </>
            ) : (
              'You made it to your destination'
            )}
          </h2>
          {names && stops.length > 0 && (
            <ul className="wf-done-stops" aria-label="Stops on the way">
              {stops.map((stop, i) => (
                <li key={i}>
                  <PlaceName name={stop.name} />
                </li>
              ))}
            </ul>
          )}
          {props.finishedAt && (
            <p className="wf-done-meta">
              Finished at {formatTime(props.finishedAt, view.timeZone)}
            </p>
          )}
        </>
      ) : (
        <>
          <span className="wf-done-icon" aria-hidden="true">
            <Icon name="info" size={24} />
          </span>
          <h2 className="wf-done-title">{endedText(view)}</h2>
          {destination && (
            <p className="wf-done-meta">
              It was your trip to <PlaceName name={destination} />
            </p>
          )}
        </>
      )}
      <div className="wf-done-actions">
        <Button variant="primary" onClick={() => props.onClose('planning')}>
          Plan another trip
        </Button>
        <Button onClick={() => props.onClose('history')}>See your trips</Button>
      </div>
    </div>
  );
}
