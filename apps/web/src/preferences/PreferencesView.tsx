// The page of the saved preferences: see, change and delete each one. Mounted each time it is
// opened, so it always shows what the server has.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { PreferenceInput, type Preference } from '@wayfinder/shared';
import {
  deletePreference,
  listPreferences,
  replacePreference,
  savePreference,
  toApiError,
  type ApiError,
} from '../api';
import { ErrorNotice } from '../ErrorNotice';
import { notDone } from '../lib/copy';
import { Button } from '../ui/Button';
import { UsualDestinations, type UsualDestination } from './UsualDestinations';
import { KINDS, NEXT_PLAN, PRIVATE, STORED, STRENGTHS, inWords } from './copy';

export function PreferencesView() {
  const [saved, setSaved] = useState<Preference[] | null>(null);
  const [failed, setFailed] = useState<ApiError | null>(null);

  async function load(): Promise<void> {
    setFailed(null);
    try {
      setSaved((await listPreferences()).preferences);
    } catch (err) {
      setFailed(toApiError(err));
    }
  }
  useEffect(() => void load(), []);

  const put = (id: string | null | undefined, preference: Preference | null) =>
    setSaved((now) => [
      ...(now ?? []).filter((one) => one.id !== id),
      ...(preference ? [preference] : []),
    ]);
  const places = (saved ?? []).filter(
    (one): one is UsualDestination => one.key === 'usual_destination',
  );

  return (
    <section className="wf-preferences wf-planning-stage">
      <header className="wf-screen-head">
        <h2 className="wf-screen-title">Preferences</h2>
        <p className="wf-screen-sub">{NEXT_PLAN}</p>
      </header>
      {failed && <ErrorNotice error={failed} onRetry={() => void load()} />}
      {!saved && !failed && (
        <p role="status" className="wf-quiet-note">
          Loading…
        </p>
      )}
      {saved &&
        KINDS.map((kind) => (
          <PreferenceCard
            key={kind.key}
            kind={kind}
            saved={choices(saved).find(({ key }) => key === kind.key) ?? null}
            onChange={(preference) =>
              put(saved.find(({ key }) => key === kind.key)?.id, preference)
            }
          />
        ))}
      {saved && <UsualDestinations saved={places} onChange={put} />}
      <p className="wf-quiet-note">{STORED}</p>
      <p className="wf-quiet-note">{PRIVATE}</p>
    </section>
  );
}

type Choice = Exclude<Preference, UsualDestination>;
const choices = (all: readonly Preference[]) =>
  all.flatMap((one): Choice[] => (one.key === 'usual_destination' ? [] : [one]));

function PreferenceCard(props: {
  kind: (typeof KINDS)[number];
  saved: Choice | null;
  onChange: (preference: Preference | null) => void;
}) {
  const { kind, saved } = props;
  const [only, ...others] = kind.values;
  /** With one value there is nothing to choose, and no strength either. */
  const fixed = only && others.length === 0 ? only[0] : undefined;
  const [value, setValue] = useState<PreferenceInput['value'] | ''>(saved?.value ?? fixed ?? '');
  const [strength, setStrength] = useState(saved?.strength ?? 'prefer');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const input = PreferenceInput.safeParse({ key: kind.key, value, strength });
  const isSame = saved?.value === value && saved.strength === strength;

  async function run(
    what: 'saved' | 'deleted',
    work: () => Promise<Preference | null>,
  ): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const now = await work();
      props.onChange(now);
      if (!now) {
        setValue(fixed ?? '');
        setStrength('prefer');
        heading.current?.focus(); // the button that was pressed is gone
      }
    } catch (err) {
      setError(notDone(what, toApiError(err)));
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent): void {
    event.preventDefault();
    if (!input.success || isSame || busy) return;
    const { data } = input;
    void run('saved', () => (saved ? replacePreference(saved.id, data) : savePreference(data)));
  }

  return (
    <form className="wf-card wf-preference" onSubmit={submit}>
      <h3 ref={heading} tabIndex={-1} className="wf-card-title">
        {kind.title}
      </h3>
      <p role="status">{saved ? `Saved: ${inWords(saved)}` : 'Not saved'}</p>
      <p className="wf-quiet-note">{kind.used}</p>
      {fixed === undefined && (
        <>
          <label>
            {kind.field}
            <select
              value={String(value)}
              onChange={(event) =>
                setValue(kind.values.find(([option]) => option === event.target.value)?.[0] ?? '')
              }
            >
              {!saved && <option value="">Choose…</option>}
              {kind.values.map(([option, label]) => (
                <option key={String(option)} value={String(option)}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <fieldset>
            <legend className="wf-sr-only">How strict</legend>
            {STRENGTHS.map(([option, label, meaning]) => (
              <label key={option}>
                <input
                  type="radio"
                  name={`${kind.key}-strength`}
                  value={option}
                  checked={strength === option}
                  onChange={() => setStrength(option)}
                />
                <span>
                  {label}
                  <small>{meaning}</small>
                </span>
              </label>
            ))}
          </fieldset>
        </>
      )}
      <div className="wf-trip-actions">
        {!(saved && fixed !== undefined) && (
          <Button type="submit" variant="primary" disabled={!input.success || isSame || busy}>
            {saved ? 'Save change' : 'Save'}
          </Button>
        )}
        {saved && (
          <Button
            variant="destructive"
            disabled={busy}
            onClick={() => void run('deleted', () => deletePreference(saved.id).then(() => null))}
          >
            Delete
          </Button>
        )}
      </div>
      {error && <ErrorNotice error={{ message: error }} />}
    </form>
  );
}
