import type { AnimationEvent } from 'react';

/**
 * A pulse that plays once. A screen that is hidden and shown again would restart its animations, so
 * the class goes away when the pulse has ended. React leaves it away: the className never changes.
 */
export const pulseOnce = {
  onAnimationEnd: (event: AnimationEvent<HTMLElement>) =>
    event.currentTarget.classList.remove('wf-pulse'),
};

/**
 * The ring of a new start, in the same way. Google hides a marker that is dragged off the map, and
 * showing it again restarts its animation: a second start is no new start, and ends the ring.
 */
export const ringOnce = {
  onAnimationStart: ({ currentTarget: pill }: AnimationEvent<HTMLElement>) => {
    if (pill.dataset.rung) pill.classList.remove('wf-start-ring');
    pill.dataset.rung = 'true';
  },
  onAnimationEnd: (event: AnimationEvent<HTMLElement>) =>
    event.currentTarget.classList.remove('wf-start-ring'),
};
