// Nothing that was checked fits. First what is wrong, in one headline, then the one fact that matters,
// then the ways out: each option was computed again with a real route, and can be opened and confirmed
// on its own. The words for each cause are in lib/copy.ts. How it was checked, and everything the
// server says about it, is in "How we chose", word for word.
import { useId, type ReactNode, type Ref } from 'react';
import type { PlanOption } from '@wayfinder/shared';
import {
  ALL_REQUIREMENTS,
  CHANGE_REQUEST,
  SAVED_DID,
  WAYS_OUT,
  WHAT_STOOD_IN_THE_WAY,
  optionKeeps,
} from '../lib/copy';
import { formatDistance } from '../lib/format';
import { asksAgain, noPlanReason, optionTitle, savedDid, stopsOf } from '../lib/noPlan';
import { riskOf } from '../lib/planTags';
import { openLines } from '../lib/requirements';
import { tripTime } from '../lib/tripTime';
import { FromPreferences } from '../preferences/FromPreferences';
import { usePreferenceActions } from '../preferences/PreferenceActions';
import { ActionSlot } from '../ui/ActionSlot';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { HowWeChose } from './HowWeChose';
import { PlanNotices } from './PlanNotices';
import { RequirementList, STRENGTH } from './RequirementLines';
import { StatusLine } from './StatusLine';
import type { NoPlanAnswer } from './types';

/** What the user has to know before choosing this option, and the page does not say. */
function optionWarnings(option: PlanOption, notes: readonly string[]) {
  const elsewhere = new Set([...(option.checkBeforeConfirm ?? []), ...notes]);
  const { left } = stopsOf(option);
  // A stop that is left out is in the title.
  const constraints = option.constraintSummary.filter(({ kind }) => kind !== 'stop');
  const leftOut = option.constraintSummary
    .filter(({ kind, status }) => kind === 'stop' && status === 'not_satisfied')
    .map(({ label }) => `Preference not met: ${label}.`);
  const warnings = option.warnings.filter(
    (warning) =>
      !elsewhere.has(warning) &&
      !(left.length > 0 && leftOut.some((start) => warning.startsWith(start))),
  );
  return [
    ...warnings.map((text) => ({ text, tone: 'problem' as const })),
    // What the whole request cannot have is said once, for all options.
    ...openLines(constraints, option.warnings).filter(({ tone }) => tone !== 'note'),
  ];
}

/** A box like that of a plan. All of it can be pressed: the button reaches over the row. */
export function OptionRow(props: {
  option: PlanOption;
  timeZone: string;
  /** What the page says for all of them. */
  notes: readonly string[];
  onOpen: () => void;
}) {
  const { option } = props;
  const { timing, route, change } = option;
  const { kept, left } = stopsOf(option);
  // Who arrives later has chosen it with open eyes. The plan itself says that no time is left.
  const risk = change === 'relax_deadline' ? null : riskOf(option);
  const title = useId();
  return (
    <li className="wf-option">
      <h3 id={title} className="wf-option-title">
        {optionTitle(option, props.timeZone)}
      </h3>
      <p className="wf-option-line">
        {tripTime(timing)} · {formatDistance(route.distanceMeters)}.
        {kept.length + left.length > 0 && ` ${optionKeeps(kept)}`}
      </p>
      {risk && (
        <span className="wf-plan-tag wf-plan-tag--risk">
          <Icon name="warning" size={16} />
          {risk}
        </span>
      )}
      {optionWarnings(option, props.notes).map(({ text, tone }) => (
        <StatusLine key={text} tone={tone}>
          {text}
        </StatusLine>
      ))}
      <button
        type="button"
        className="wf-text-button wf-option-open"
        aria-describedby={title}
        onClick={props.onOpen}
      >
        See this plan
        <Icon name="arrow" size={16} />
      </button>
    </li>
  );
}

/** Everything the server says about it, as it says it. */
function InFull({ answer }: { answer: NoPlanAnswer }) {
  const { binding, options, timeZone } = answer;
  return (
    <div className="wf-in-full">
      <p>{answer.message}</p>
      {binding.length > 0 && (
        <>
          <p>{WHAT_STOOD_IN_THE_WAY}</p>
          <ul>
            {binding.map((requirement) => (
              <li key={requirement}>{requirement}</li>
            ))}
          </ul>
        </>
      )}
      {options.map((option) => (
        <p key={option.proposalId}>
          {optionTitle(option, timeZone)}: {option.summary}
        </p>
      ))}
      {answer.hint && <p>{answer.hint}</p>}
      <RequirementList constraints={answer.constraintSummary} label={ALL_REQUIREMENTS} />
    </div>
  );
}

/** What was saved and counts here, each in a few words. It can be left out with one press. */
function SavedOnes({ answer }: { answer: NoPlanAnswer }) {
  const saved = answer.constraintSummary.filter(({ preference }) => preference);
  const { blockedBy = [] } = answer;
  const did = savedDid(answer);
  const words = did && SAVED_DID[did === 'reason' && blockedBy.length > 1 ? 'reasons' : did];
  return (
    <FromPreferences items={saved} isMain={did === 'reason'}>
      {saved.map(({ label, strength, preference }) => (
        <p key={label} className="wf-saved-one">
          {label}, {STRENGTH[strength]}
          {preference && blockedBy.includes(preference) && `. ${words}`}
        </p>
      ))}
    </FromPreferences>
  );
}

export function NoPlanView(props: {
  answer: NoPlanAnswer;
  titleRef?: Ref<HTMLHeadingElement>;
  onOpen: (index: number) => void;
  /** Back to the words of the request, with the cursor in them. */
  onChangeRequest?: () => void;
  optimize?: ReactNode;
  rankingNotice?: ReactNode;
  /** The server's own words on a ranking for which nothing fits. */
  rankingDetails?: string | null | undefined;
}) {
  const { answer } = props;
  const { constraintSummary, options } = answer;
  const { headline, sentence, lines, change } = noPlanReason(answer);
  // What the app cannot do at all is worth knowing before any choice. Nothing else was judged.
  const unsupported = constraintSummary.filter(({ strength }) => strength === 'unsupported');
  const hasOptions = options.length > 0;
  // Other words would not help against a saved preference. Planning without it does.
  const isSaved = usePreferenceActions() !== null && savedDid(answer) === 'reason';
  return (
    <div className="wf-plans wf-plans--none">
      <section className="wf-no-plan" aria-label="Why no plan fits">
        <h2 ref={props.titleRef} tabIndex={-1} className="wf-no-plan-title">
          {headline}
        </h2>
        {sentence && <p>{sentence}</p>}
        {lines.length > 0 && (
          <ul>
            {lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        )}
        {!hasOptions && !isSaved && <p>{asksAgain(answer.hint) ?? change}</p>}
      </section>
      {hasOptions && (
        <section aria-label={WAYS_OUT}>
          <ul className="wf-option-list">
            {options.map((option, i) => (
              <OptionRow
                key={option.proposalId}
                option={option}
                timeZone={answer.timeZone}
                notes={answer.notes}
                onOpen={() => props.onOpen(i)}
              />
            ))}
          </ul>
        </section>
      )}
      <SavedOnes answer={answer} />
      {answer.notes.length + unsupported.length > 0 && (
        <PlanNotices open={openLines(unsupported, [])} notes={answer.notes} />
      )}
      {props.optimize}
      {props.rankingNotice}
      <div className="wf-plan-end">
        <HowWeChose answer={answer} source={options[0]?.route.source}>
          <InFull answer={answer} />
          {props.rankingDetails && <p>{props.rankingDetails}</p>}
        </HowWeChose>
      </div>
      {!hasOptions && !isSaved && props.onChangeRequest && (
        <ActionSlot>
          <Button variant="primary" onClick={props.onChangeRequest}>
            {CHANGE_REQUEST}
          </Button>
        </ActionSlot>
      )}
    </div>
  );
}
