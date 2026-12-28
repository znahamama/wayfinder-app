import { Component } from 'react';
import * as mapLibrary from '@vis.gl/react-google-maps';
import { MAP_RETRY_TIMEOUT_MS, resetMapLibrary } from './mapRetry';
import type { PlanningMapModel } from './map/planningMap';
import { HAS_MAP_KEY, MapView } from './MapView';
import type { NavigationMapData } from './NavigationOverlay';
import { Icon } from './ui/Icon';

declare global {
  interface Window {
    /** Called by the Maps JavaScript API when the key is rejected. */
    gm_authFailure?: () => void;
  }
}

interface Props {
  /** What a planning stage draws: the plans, or the manual route. */
  planning: PlanningMapModel | null;
  /** While a trip is under way, instead of `planning`. */
  navigation?: NavigationMapData | null;
  /** Whether a map is on screen, and not one of the messages that replace it. */
  onShown?: (shown: boolean) => void;
}

/**
 * Keeps a map failure away from the rest of the page. A refused key, a script that did not load and
 * an error thrown while drawing all remove the map. It comes back only when the user asks.
 */
export class MapPanel extends Component<Props, { failed: boolean }> {
  override state = { failed: false };
  private retryTimer: number | undefined;

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidMount(): void {
    window.gm_authFailure = this.fail;
    this.reportShown();
  }

  override componentDidUpdate(_: Props, before: { failed: boolean }): void {
    if (before.failed !== this.state.failed) this.reportShown();
  }

  override componentWillUnmount(): void {
    delete window.gm_authFailure;
    this.stopWaiting();
  }

  private readonly reportShown = (): void =>
    this.props.onShown?.(HAS_MAP_KEY && !this.state.failed);

  private readonly stopWaiting = (): void => window.clearTimeout(this.retryTimer);

  private readonly fail = (): void => {
    this.stopWaiting();
    this.setState({ failed: true });
  };

  private readonly retry = (): void => {
    // Safe here, because nothing of the library is mounted while the message is shown.
    const reload = () => window.location.reload();
    if (!resetMapLibrary(mapLibrary.__resetModuleState, reload)) return;
    this.setState({ failed: false });
    this.stopWaiting();
    this.retryTimer = window.setTimeout(this.fail, MAP_RETRY_TIMEOUT_MS);
  };

  override render() {
    if (!this.state.failed) {
      return (
        <MapView
          planning={this.props.planning}
          navigation={this.props.navigation ?? null}
          onUnavailable={this.fail}
          onDrawn={this.stopWaiting}
        />
      );
    }
    return (
      <aside className="map-unavailable">
        <p role="alert">
          <span className="wf-notice-text">
            <Icon name="warning" size={16} />
            The map could not be loaded. Your route details are still shown.
          </span>
        </p>
        <button type="button" onClick={this.retry}>
          Try map again
        </button>
      </aside>
    );
  }
}
