import type { ReactNode, Ref } from 'react';

/**
 * How long a title can be in the large size, the middle one and the small one, so that it takes at
 * most three lines of the narrowest floating panel. Nothing is ever cut off: a longer one gets more.
 */
const LARGE = 36;
const MIDDLE = 52;

/** The title of a stage. `text` is its length in words: the title itself may have elements in it. */
export function ScreenTitle(props: {
  text: string;
  ref?: Ref<HTMLHeadingElement>;
  tabIndex?: number;
  role?: string;
  children?: ReactNode;
}) {
  const { text, children, ...rest } = props;
  const size =
    text.length <= LARGE ? '' : ` wf-screen-title--${text.length <= MIDDLE ? 'long' : 'longest'}`;
  return (
    <h2 {...rest} className={`wf-screen-title${size}`}>
      {children ?? text}
    </h2>
  );
}
