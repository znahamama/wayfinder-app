/** The stages of a flow, in order, with the current one marked. */
export function Breadcrumb(props: { stages: readonly string[]; current: number; label?: string }) {
  return (
    <nav aria-label={props.label ?? 'Progress'}>
      <ol className="wf-breadcrumb">
        {props.stages.map((stage, i) => (
          <li key={stage} aria-current={i === props.current ? 'step' : undefined}>
            {stage}
          </li>
        ))}
      </ol>
    </nav>
  );
}
