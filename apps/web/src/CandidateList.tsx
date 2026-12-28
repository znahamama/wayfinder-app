import type { KeyboardEvent, Ref } from 'react';
import { formatDistance, type Candidate } from '@wayfinder/shared';

function openLabel(openNow: boolean | null): string {
  if (openNow === null) return 'Hours unknown';
  return openNow ? 'Open now' : 'Closed now';
}

export function CandidateList(props: {
  candidates: Candidate[];
  onPick: (candidate: Candidate) => void;
  /** Where there is no other button to search again. */
  onRetry?: () => void;
  /** Escape, and Up on the first one: back to where the user came from. */
  onLeave?: () => void;
  ref?: Ref<HTMLUListElement>;
}) {
  /** Enter picks, as on any button. */
  function onKeyDown(event: KeyboardEvent<HTMLUListElement>): void {
    const buttons = [...event.currentTarget.querySelectorAll('button')];
    const at = buttons.findIndex((button) => button === event.target);
    if (event.key === 'ArrowDown') buttons[at + 1]?.focus();
    else if (event.key === 'ArrowUp' && at > 0) buttons[at - 1]?.focus();
    else if (event.key === 'ArrowUp' || event.key === 'Escape') props.onLeave?.();
    else return;
    // The arrows would scroll the page.
    event.preventDefault();
  }
  if (props.candidates.length === 0) {
    return (
      <div className="wf-no-places">
        <p role="status">No verified places found.</p>
        {props.onRetry && (
          <button type="button" className="wf-text-button wf-origin-change" onClick={props.onRetry}>
            Retry
          </button>
        )}
      </div>
    );
  }
  return (
    <ul ref={props.ref} className="candidates" onKeyDown={onKeyDown}>
      {props.candidates.map((c) => (
        <li key={c.ref}>
          <button type="button" onClick={() => props.onPick(c)}>
            <strong>{c.name}</strong>
            <span>{c.shortAddress ?? 'Address unknown'}</span>
            <span>
              {openLabel(c.openNow)}
              {c.distanceFromOriginM !== undefined &&
                ` · ${formatDistance(c.distanceFromOriginM)} from start in a straight line`}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
