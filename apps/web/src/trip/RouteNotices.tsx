import type { NavigationView } from '@wayfinder/shared';
import { LOCATION_MESSAGES, type LocationProblem } from '../locationSource';
import { bannersOf, type Banner as Notice } from '../navigationBanners';
import { Banner, type BannerTone } from '../ui/Banner';
import { Button } from '../ui/Button';
import { Details } from './Decide';
import { MessageLine } from './TripMessages';

/** Error is an alert; a warning or good news is a polite status. Red only for errors. */
const TONE: Record<Notice['tone'], BannerTone> = {
  success: 'info',
  warning: 'warning',
  error: 'error',
};

/**
 * Every message about the route, with its existing words and trigger (bannersOf). The arrival
 * is left out here: the arrival view shows it as its heading, and the live region announces it.
 */
export function RouteNotices({ view, fresh }: { view: NavigationView; fresh: boolean }) {
  const notices = bannersOf(view, fresh).filter(
    (notice) => !(view.arrived && notice.text.startsWith('Arrived at ')),
  );
  return notices.map(({ text, tone }) => (
    <MessageLine key={text} tone={TONE[tone]}>
      <Banner tone={TONE[tone]}>{text}</Banner>
    </MessageLine>
  ));
}

/** What the device says about its location, with the same roles as before. */
export function LocationNotice(props: { problem: LocationProblem; onTryAgain: () => void }) {
  const { problem } = props;
  // The prompt is a question of the browser, not a failure: a polite status.
  const tone: BannerTone =
    problem === 'denied' ? 'error' : problem === 'prompt' ? 'info' : 'warning';
  const role = problem === 'prompt' ? 'status' : 'alert';
  const { text, more } = LOCATION_MESSAGES[problem];
  return (
    <MessageLine tone={tone}>
      <Banner
        tone={tone}
        role={role}
        action={
          <>
            {problem === 'denied' && <Button onClick={props.onTryAgain}>Try again</Button>}
            {more && (
              <Details>
                <p>{more}</p>
              </Details>
            )}
          </>
        }
      >
        {text}
      </Banner>
    </MessageLine>
  );
}
