import { useEffect, useRef, useState } from 'react';
import { CATEGORIES, Category, type Candidate } from '@wayfinder/shared';
import { CandidateList } from './CandidateList';
import { ErrorNotice } from './ErrorNotice';
import { STOP_WORDS } from './lib/copy';
import { streetOf } from './lib/street';
import { useMapInsets } from './map/useMapFrame';
import { PlaceName } from './planning/PlaceName';
import { PlaceSearch } from './PlaceSearch';
import { categoryIcon, Icon } from './ui/Icon';
import { toApiOrigin, type Journey } from './useJourney';
import { useSearch } from './useSearch';

/**
 * The row between "From" and "To": one stop, found along the current route. A link until it is used,
 * then a search for a place by its name and the kinds of stop, and once one is chosen a row as for
 * the start. A place found by its name has no kind, and none is made up for it.
 */
export function StopPicker({ journey }: { journey: Journey }) {
  const { picks, preview, epoch } = journey;
  const { origin, stop, destination } = picks;
  const routeRef = preview.route?.routeRef;
  /** There is a route to search along. It may be out of date for the moment. */
  const possible = routeRef !== undefined && origin !== null && destination !== null;
  const ready = possible && !preview.stale && !preview.loading;
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<Category | null>(null);
  /** Goes up with each kind that is picked: the words in the field are not what is searched for. */
  const [kindsPicked, setKindsPicked] = useState(0);
  const { band } = useMapInsets();
  // Candidates belong to the route they were found along.
  const search = useSearch(`${epoch}:${routeRef ?? ''}`, journey.expire);
  useEffect(() => {
    if (!possible) setOpen(false);
  }, [possible]);

  // What was pressed has gone, so the focus goes to what stands in its place.
  const opener = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const focus = useRef<'field' | 'opener' | null>(null);
  useEffect(() => {
    if (focus.current === 'field') field.current?.focus();
    if (focus.current === 'opener') opener.current?.focus();
    focus.current = null;
  });

  function show(): void {
    focus.current = 'field';
    setOpen(true);
  }

  function close(): void {
    focus.current = 'opener';
    search.clear();
    setOpen(false);
  }

  function find(category: Category): void {
    if (!ready || !routeRef || !origin) return;
    if (search.loading && category === kind) return;
    setKind(category);
    setKindsPicked((n) => n + 1);
    search.run({ category, near: toApiOrigin(origin), alongRouteRef: routeRef });
  }
  const again = () => kind && find(kind);
  function choose(place: Candidate): void {
    close();
    journey.pick({ stop: place });
  }
  const street = stop && streetOf(stop);
  const current = search.loading || search.candidates || search.error ? kind : null;

  if (!possible && !stop) return null;
  return (
    <section className="wf-trip-row wf-stop" aria-label="Stop">
      <div className="wf-stop-line">
        {(stop || open) && (
          <span className="wf-origin-from" aria-hidden="true">
            <Icon name={stop ? categoryIcon(stop.category) : 'plus'} size={16} />
            Stop
          </span>
        )}
        {/* There before any choice is, and empty: a screen reader says each choice once. */}
        <div className="wf-origin-chosen">
          <p role="status" className="wf-row-summary" title={stop?.name}>
            {stop && (
              <>
                <span className="wf-origin-verb">Stop: </span>
                <PlaceName name={stop.name} />
              </>
            )}
          </p>
          {/* Outside the live region: only the stop itself is announced. */}
          {street && <span className="wf-origin-accuracy">{street}</span>}
        </div>
        {!open && !stop && (
          <button ref={opener} type="button" className="wf-text-button wf-stop-add" onClick={show}>
            <Icon name="plus" size={16} />
            Add a stop on the way
          </button>
        )}
        {!open && stop && possible && (
          <button
            ref={opener}
            type="button"
            className="wf-text-button wf-origin-change"
            aria-label="Change stop"
            onClick={show}
          >
            Change
          </button>
        )}
        {!open && stop && (
          <button
            type="button"
            className="wf-text-button wf-origin-change"
            aria-label="Remove stop"
            onClick={() => {
              focus.current = 'opener';
              journey.pick({ stop: null });
            }}
          >
            Remove
          </button>
        )}
      </div>
      {open && (
        <div className="wf-stop-picker">
          <PlaceSearch
            key={kindsPicked}
            label="Search for a stop"
            placeholder={STOP_WORDS.search}
            field={field}
            floats={band !== 'phone'}
            near={origin ? toApiOrigin(origin) : undefined}
            alongRouteRef={routeRef}
            waits={!ready}
            epoch={epoch}
            onSearch={search.clear}
            onPick={choose}
            onExpired={journey.expire}
            onFound={journey.found}
          />
          <p className="wf-stop-or">{STOP_WORDS.orKind}</p>
          <div role="group" aria-label="Kind of stop" className="wf-stop-kinds">
            {Category.options.map((option) => (
              <button
                key={option}
                type="button"
                className="wf-stop-kind"
                aria-pressed={current === option}
                // Not "disabled", which would take the focus away while a route is calculated.
                aria-disabled={!ready || undefined}
                aria-busy={(search.loading && current === option) || undefined}
                onClick={() => find(option)}
              >
                {CATEGORIES[option].label}
              </button>
            ))}
            <button type="button" className="wf-text-button wf-origin-change" onClick={close}>
              Cancel
            </button>
          </div>
          {preview.stale && !preview.loading && (
            <p className="hint">Recalculate the route first. Stops are searched along it.</p>
          )}
          {search.loading && (
            <p role="status" className="hint">
              Searching…
            </p>
          )}
          {search.error && <ErrorNotice error={search.error} onRetry={again} />}
          {search.candidates && (
            <CandidateList candidates={search.candidates} onRetry={again} onPick={choose} />
          )}
        </div>
      )}
    </section>
  );
}
