import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type Ref,
} from 'react';
import type { Candidate, Origin } from '@wayfinder/shared';
import { CandidateList } from './CandidateList';
import { ErrorNotice } from './ErrorNotice';
import { SuggestionList, optionId } from './SuggestionList';
import { useSearch } from './useSearch';
import { useSuggestions } from './useSuggestions';
import { buttonClass } from './ui/Button';
import { revealAll } from './ui/reveal';

const MAX_QUERY = 80;

/**
 * Free-text place search, with suggestions while typing. The typed text survives errors. A suggestion is only ever picked by the user, and then handled as a picked result.
 */
export function PlaceSearch(props: {
  label: string;
  placeholder?: string | undefined;
  /** Cut to the length a search accepts. */
  initialText?: string;
  near?: Origin;
  /** The suggestions lie over the page and move nothing. Without it they push down what follows. */
  floats?: boolean;
  field?: Ref<HTMLInputElement>;
  /** The id of a line that says that this is missing. */
  missing?: string | undefined;
  /**
   * Places to choose from before anything is typed, in the list of the suggestions. `asked` goes up
   * when the list has to open again.
   */
  choices?: { places: Candidate[]; asked: number } | null;
  /** The search runs along this route. Without it, near `near`. */
  alongRouteRef?: string | undefined;
  /** Nothing can be searched for right now. The words stay. */
  waits?: boolean;
  /** Every change of the words, for whoever wants to put them back. */
  onType?: (text: string) => void;
  /** The user searches for the words. */
  onSearch?: () => void;
  epoch: number;
  onPick: (candidate: Candidate) => void;
  onExpired: () => void;
  onFound: () => void;
}) {
  const [text, setText] = useState(props.initialText?.slice(0, MAX_QUERY) ?? '');
  // What was found along a route belongs to that route.
  const search = useSearch(
    `${props.epoch}:${props.alongRouteRef ?? ''}`,
    props.onExpired,
    props.onFound,
  );
  const suggestions = useSuggestions({
    near: props.near,
    onPicking: search.clear,
    onPicked: props.onPick,
    onFailed: search.fail,
  });
  const [choicesOpen, setChoicesOpen] = useState(false);
  const [choice, setChoice] = useState<number | null>(null);
  const places = props.choices?.places;
  const choices = choicesOpen && text.trim() === '' && !suggestions.items ? places : undefined;
  const items =
    choices?.map(({ ref, name, shortAddress }) => ({
      suggestionRef: ref,
      mainText: name,
      secondaryText: shortAddress ?? null,
    })) ?? suggestions.items;
  const active = choices ? choice : suggestions.active;
  function openChoices(): void {
    setChoicesOpen(places !== undefined);
    setChoice(null);
  }
  useEffect(openChoices, [places, props.choices?.asked]);
  const form = useRef<HTMLFormElement>(null);
  const results = useRef<HTMLUListElement>(null);
  const listId = useId();
  const activeId = items && active !== null ? optionId(listId, active) : undefined;
  const query = text.trim();

  const count = items?.length ?? 0;
  useEffect(() => {
    if (count > 0) revealAll(form.current);
  }, [count]);
  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView?.({ block: 'nearest' });
  }, [activeId]);

  // Not on blur: a phone's keyboard can be put away to see the list, and closing it on the press of
  // the mouse would move the Search button from under the pointer.
  useEffect(() => {
    const onClick = ({ target }: MouseEvent) => {
      if (!(target instanceof Node) || form.current?.contains(target)) return;
      // The press on "Change" that brought this field here, and took itself away, is still on its way.
      if (!target.isConnected) return;
      suggestions.close();
      setChoicesOpen(false);
    };
    // Whoever goes on writing elsewhere does not want a list over the page.
    const onInput = ({ target }: Event) => {
      if (target instanceof Node && !form.current?.contains(target)) setChoicesOpen(false);
    };
    document.addEventListener('click', onClick);
    document.addEventListener('input', onInput);
    return () => {
      document.removeEventListener('click', onClick);
      document.removeEventListener('input', onInput);
    };
  }, []);

  function submit(): void {
    if (!query || props.waits) return;
    suggestions.reset();
    props.onSearch?.();
    const { near, alongRouteRef } = props;
    search.run({ query, near, ...(alongRouteRef !== undefined && { alongRouteRef }) });
  }

  function pickChoice(index: number | null): boolean {
    const chosen = index === null ? undefined : choices?.[index];
    if (chosen) props.onPick(chosen);
    return chosen !== undefined;
  }

  /** As in the list of the suggestions. */
  function moveChoice(step: 1 | -1): boolean {
    if (!places || text.trim() !== '') return false;
    if (!choicesOpen && step === -1) return false;
    const from = (choicesOpen ? choice : null) ?? (step === 1 ? -1 : places.length);
    setChoicesOpen(true);
    setChoice((from + step + places.length) % places.length);
    return true;
  }

  /** From the field down into what the search has found. */
  function enterResults(): boolean {
    const first = results.current?.querySelector('button');
    first?.focus();
    return first != null;
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.nativeEvent.isComposing) return;
    let handled = false;
    if (event.key === 'ArrowDown') {
      handled = moveChoice(1) || suggestions.move(1) || enterResults();
    } else if (event.key === 'ArrowUp') handled = moveChoice(-1) || suggestions.move(-1);
    // Without a highlight, or once it has expired, Enter submits the form: today's search.
    else if (event.key === 'Enter') {
      handled = active !== null && (pickChoice(active) || suggestions.pick(active));
    } else if (event.key === 'Escape' || event.key === 'Tab') {
      suggestions.close();
      setChoicesOpen(false);
    }
    if (handled) event.preventDefault();
  }

  return (
    <div className="wf-place-search">
      <form
        ref={form}
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          submit();
        }}
      >
        <label>
          <span className="wf-field-name">{props.label}</span>
          <input
            ref={props.field}
            value={text}
            enterKeyHint="search"
            aria-invalid={props.missing ? true : undefined}
            aria-describedby={props.missing}
            placeholder={props.placeholder}
            maxLength={MAX_QUERY}
            autoComplete="off"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={items !== null}
            aria-controls={items ? listId : undefined}
            aria-activedescendant={activeId}
            onChange={(event) => {
              setText(event.target.value);
              props.onType?.(event.target.value);
              suggestions.typed(event.target.value);
            }}
            onKeyDown={onKeyDown}
            onFocus={openChoices}
          />
        </label>
        {items && (
          <SuggestionList
            id={listId}
            label={props.label}
            items={items}
            active={active}
            floats={props.floats}
            onPick={(index) => pickChoice(index) || suggestions.pick(index)}
          />
        )}
        <button
          type="submit"
          className={buttonClass()}
          disabled={!query || search.loading || props.waits}
          aria-busy={search.loading || undefined}
        >
          {search.loading ? 'Searching…' : 'Search'}
        </button>
      </form>
      <p className="wf-sr-only" aria-live="polite">
        {suggestions.announcement}
      </p>
      {search.error && <ErrorNotice error={search.error} onRetry={submit} />}
      {search.candidates && (
        <CandidateList
          ref={results}
          candidates={search.candidates}
          onLeave={() => form.current?.querySelector('input')?.focus()}
          onPick={(candidate) => {
            suggestions.reset();
            search.clear();
            props.onPick(candidate);
          }}
        />
      )}
    </div>
  );
}
