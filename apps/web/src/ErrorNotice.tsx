import type { ApiError } from './api';
import { Icon } from './ui/Icon';

/** What went wrong, in red with its icon, and the way to try again where that can help. */
export function ErrorNotice(props: { error: Pick<ApiError, 'message'>; onRetry?: () => void }) {
  return (
    <div role="alert" className="notice notice-error">
      <span className="wf-notice-text">
        <Icon name="warning" size={16} />
        {props.error.message}
      </span>
      {props.onRetry && (
        <>
          {' '}
          <button type="button" onClick={props.onRetry}>
            Retry
          </button>
        </>
      )}
    </div>
  );
}
