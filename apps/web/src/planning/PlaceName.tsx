/**
 * Place names are untrusted text from Google, so each one is shown once, as text, with its label.
 * The label is read by screen readers and hidden on screen.
 */
export function PlaceName({ name }: { name: string }) {
  return (
    <>
      <small className="wf-sr-only">Place name from Google:</small>{' '}
      <q className="place-name">{name}</q>
    </>
  );
}
