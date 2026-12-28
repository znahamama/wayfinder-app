// The line above the plans: what there is to choose, and at its right the order of the plans. Another
// order ranks the same plans again. The assistant is not asked again.
import type { Ref } from 'react';
import { Objective } from '@wayfinder/shared';
import { OUTCOME_UNKNOWN } from '../askState';
import { ORDER_LABELS, ORDER_OF_WAYS, PLAN_AGAIN, RANKING_AGAIN } from '../lib/copy';
import type { Ask } from '../useAsk';
import { Banner } from '../ui/Banner';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';

export type Ranking = Pick<
  Ask,
  'rerank' | 'reranking' | 'rerankProblem' | 'retryRerank' | 'rerankStale'
> &
  Partial<Pick<Ask, 'rerankDetails'>>;

export function OptimizeMenu(props: {
  /** "Choose one of 3 ways". Without it, the line says only what the menu is for. */
  title?: string | undefined;
  solveId: string;
  objective: Objective;
  ranking: Ranking;
  ref?: Ref<HTMLSelectElement>;
}) {
  const { ranking } = props;
  return (
    <div className="wf-optimize">
      <div className="wf-optimize-line">
        {props.title && <h3 className="wf-section-title">{props.title}</h3>}
        <label className="wf-optimize-choice">
          <span className={props.title && 'wf-sr-only'}>{ORDER_OF_WAYS}</span>
          <select
            ref={props.ref}
            value={props.objective}
            // Not disabled while it works: that would take the focus from the keyboard.
            aria-busy={ranking.reranking || undefined}
            onChange={(event) => {
              if (ranking.reranking) return;
              ranking.rerank(props.solveId, Objective.parse(event.target.value));
            }}
          >
            {Objective.options.map((objective) => (
              <option key={objective} value={objective}>
                {ORDER_LABELS[objective]}
              </option>
            ))}
          </select>
          <Icon name="chevron" size={16} />
        </label>
      </div>
      {ranking.reranking && <p role="status">{RANKING_AGAIN}</p>}
    </div>
  );
}

/** What went wrong with ranking again. The plans shown stay, and can still be confirmed. */
export function RankingNotice(props: { ranking: Ranking; onPlanAgain: () => void }) {
  const { ranking } = props;
  if (!ranking.rerankProblem) return null;
  let action = null;
  if (ranking.retryRerank) action = <Button onClick={ranking.retryRerank}>Retry</Button>;
  else if (ranking.rerankStale) action = <Button onClick={props.onPlanAgain}>{PLAN_AGAIN}</Button>;
  return (
    // Amber only where it is not known what the server did. Otherwise the plans are as they were.
    <Banner tone={ranking.rerankProblem === OUTCOME_UNKNOWN ? 'warning' : 'info'} action={action}>
      {ranking.rerankProblem}
    </Banner>
  );
}
