import { useOpenTrip } from '../openTrip';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { pulseOnce } from '../ui/pulse';

export function ConfirmedView() {
  return (
    <div className="wf-planning-stage" role="status">
      <header className="wf-screen-head">
        <span
          className="wf-done-icon wf-done-icon--ok wf-saved-icon wf-pulse"
          aria-hidden="true"
          {...pulseOnce}
        >
          <Icon name="check" size={24} />
        </span>
        <h2 className="wf-screen-title">Trip saved</h2>
        <p className="wf-screen-sub">It is in your history. Start it when you are ready to go.</p>
      </header>
    </div>
  );
}

export function ConfirmedAction(props: {
  tripId: string;
  onOpenHistory: () => void;
  onHome: () => void;
}) {
  const openTrip = useOpenTrip();
  return (
    <>
      <Button variant="primary" className="wf-saved-start" onClick={() => openTrip(props.tripId)}>
        Start trip
      </Button>
      <Button onClick={props.onHome}>Plan another trip</Button>
      <Button onClick={props.onOpenHistory}>Open history</Button>
    </>
  );
}
