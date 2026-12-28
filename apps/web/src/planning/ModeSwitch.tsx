export type PlanningMode = 'describe' | 'manual';

const MODES: ReadonlyArray<[PlanningMode, string]> = [
  ['describe', 'Describe your trip'],
  ['manual', 'Pick stops yourself'],
];

/** Two equal ways to plan: in your own words, or by picking places. */
export function ModeSwitch(props: { mode: PlanningMode; onChange: (mode: PlanningMode) => void }) {
  return (
    <div className="wf-mode-switch" role="group" aria-label="How to plan">
      {MODES.map(([mode, label]) => (
        <button
          key={mode}
          type="button"
          aria-pressed={props.mode === mode}
          className={props.mode === mode ? 'wf-mode wf-mode--on' : 'wf-mode'}
          onClick={() => props.onChange(mode)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
