// Places the user goes to often, each under a word of their own. The place is always one that was
// found by search and picked; the server keeps only its ID and the word.
import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  UsualName,
  type Candidate,
  type Preference,
  type ReplacePreferenceRequest,
} from '@wayfinder/shared';
import { deletePreference, replacePreference, savePreference, toApiError } from '../api';
import { ErrorNotice } from '../ErrorNotice';
import { notDone } from '../lib/copy';
import { PlaceSearch } from '../PlaceSearch';
import { Button } from '../ui/Button';
import { PLACES } from './copy';

export type UsualDestination = Extract<Preference, { key: 'usual_destination' }>;
interface Shown {
  name: string;
  shortAddress?: string | undefined;
}

export function UsualDestinations(props: {
  saved: readonly UsualDestination[];
  /** With null as the new one, `id` is gone. */
  onChange: (id: string | null, now: Preference | null) => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  /** The id of the one whose form is open, or "new". */
  const [open, setOpen] = useState<string | null>(null);
  const done = (id: string | null, now: Preference | null) => {
    setOpen(null);
    props.onChange(id, now);
    heading.current?.focus(); // the button that was pressed is gone
  };
  return (
    <section className="wf-card wf-preference wf-usual">
      <h3 ref={heading} tabIndex={-1} className="wf-card-title">
        {PLACES.title}
      </h3>
      <p className="wf-quiet-note">{PLACES.used}</p>
      {props.saved.length > 0 && (
        <ul className="wf-usual-list">
          {props.saved.map((one) => (
            <li key={one.id}>
              {open === one.id ? (
                <UsualForm
                  saved={one}
                  onDone={(now) => done(one.id, now)}
                  onCancel={() => setOpen(null)}
                />
              ) : (
                <UsualRow
                  saved={one}
                  onEdit={() => setOpen(one.id)}
                  onDeleted={() => done(one.id, null)}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {open === 'new' ? (
        <UsualForm onDone={(now) => done(null, now)} onCancel={() => setOpen(null)} />
      ) : (
        <Button onClick={() => setOpen('new')}>Add a place</Button>
      )}
    </section>
  );
}

const PlaceLine = ({ place }: { place: Shown | null }) => (
  <p className="wf-quiet-note">
    {place
      ? [place.name, place.shortAddress].filter(Boolean).join(', ')
      : 'Its name could not be loaded. The place is still saved.'}
  </p>
);

function UsualRow(props: { saved: UsualDestination; onEdit: () => void; onDeleted: () => void }) {
  const { saved } = props;
  const { busy, error, run } = useRequest();
  return (
    <>
      <p>
        <strong>{saved.name}</strong>
      </p>
      <PlaceLine place={saved.place} />
      <div className="wf-trip-actions">
        <Button aria-label={`Change ${saved.name}`} disabled={busy} onClick={props.onEdit}>
          Change
        </Button>
        <Button
          variant="destructive"
          aria-label={`Delete ${saved.name}`}
          disabled={busy}
          onClick={() => run('deleted', () => deletePreference(saved.id), props.onDeleted)}
        >
          Delete
        </Button>
      </div>
      {error}
    </>
  );
}

function UsualForm(props: {
  saved?: UsualDestination;
  onDone: (now: Preference) => void;
  onCancel: () => void;
}) {
  const { saved } = props;
  const [name, setName] = useState(saved?.name ?? '');
  const [picked, setPicked] = useState<Candidate | null>(null);
  /** A place from before the server forgot it: search again. */
  const [epoch, setEpoch] = useState(0);
  const { busy, error, run } = useRequest();
  const word = UsualName.safeParse(name);
  const isSame = saved !== undefined && !picked && saved.name === name.trim();
  const canSave = word.success && (saved ?? picked) !== null && !isSame && !busy;

  function submit(event: FormEvent): void {
    event.preventDefault();
    if (!word.success || !canSave) return;
    const key = 'usual_destination' as const;
    const change: ReplacePreferenceRequest = {
      key,
      name: word.data,
      ...(picked && { placeRef: picked.ref }),
    };
    run(
      'saved',
      () =>
        saved
          ? replacePreference(saved.id, change)
          : savePreference({ key, name: word.data, placeRef: picked?.ref ?? '' }),
      props.onDone,
      () => {
        setPicked(null);
        setEpoch(epoch + 1);
      },
    );
  }

  return (
    <div className="wf-usual-form">
      <PlaceSearch
        label="Search for the place"
        epoch={epoch}
        onPick={setPicked}
        onExpired={() => setEpoch(epoch + 1)}
        onFound={() => undefined}
      />
      {(picked ?? saved?.place) && <PlaceLine place={picked ?? saved?.place ?? null} />}
      <form onSubmit={submit}>
        <label>
          Your word for it
          <input
            value={name}
            maxLength={30}
            autoComplete="off"
            placeholder="home"
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        {name.trim() !== '' && !word.success && (
          <p className="wf-quiet-note">Use letters, numbers and spaces only.</p>
        )}
        <div className="wf-trip-actions">
          <Button type="submit" variant="primary" disabled={!canSave}>
            {saved ? 'Save change' : 'Save place'}
          </Button>
          <Button disabled={busy} onClick={props.onCancel}>
            Cancel
          </Button>
        </div>
      </form>
      {error}
    </div>
  );
}

function useRequest() {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  function run<T>(
    what: 'saved' | 'deleted',
    work: () => Promise<T>,
    done: (result: T) => void,
    onExpired?: () => void,
  ): void {
    setBusy(true);
    setFailed(null);
    work().then(done, (err: unknown) => {
      const error = toApiError(err);
      setBusy(false);
      const expired = error.code === 'ref_not_found';
      setFailed(expired ? PLACES.expired : notDone(what, error));
      if (expired) onExpired?.();
    });
  }
  const error: ReactNode = failed && <ErrorNotice error={{ message: failed }} />;
  return { busy, error, run };
}
