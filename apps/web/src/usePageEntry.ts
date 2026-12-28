import { useEffect, useRef } from 'react';

export type Page = 'history' | 'preferences';

const pageOf = (state: unknown): Page | null => {
  const page = (state as { wfPage?: unknown } | null)?.wfPage;
  return page === 'history' || page === 'preferences' ? page : null;
};

/**
 * One entry in the browser's history while History or Preferences is open, so that its "back" closes
 * the page and does not leave the app. `onBrowser` hears of the browser's own buttons only.
 *
 * Call the result with the page that is open now, or null. Only from an event, never from an effect or
 * an updater: React runs those twice in development. `history.back()` answers later. Until then nothing
 * is added, and a page that is opened meanwhile gets its entry afterwards.
 */
export function usePageEntry(onBrowser: (page: Page | null) => void): (page: Page | null) => void {
  const latest = useRef(onBrowser);
  useEffect(() => {
    latest.current = onBrowser;
  });
  const leaving = useRef(false);
  const wanted = useRef<Page | null>(null);

  function show(page: Page | null): void {
    if (leaving.current) {
      wanted.current = page;
      return;
    }
    const hasEntry = pageOf(window.history.state) !== null;
    if (page !== null) {
      if (hasEntry) window.history.replaceState({ wfPage: page }, '');
      else window.history.pushState({ wfPage: page }, '');
    } else if (hasEntry) {
      leaving.current = true;
      window.history.back();
    }
  }

  useEffect(() => {
    const onPop = (event: PopStateEvent) => {
      if (!leaving.current) return latest.current(pageOf(event.state));
      leaving.current = false;
      const page = wanted.current;
      wanted.current = null;
      if (page !== null) show(page);
    };
    window.addEventListener('popstate', onPop);
    // Loaded again with a page open: the start page opens, so the entry of the page goes.
    show(null);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  return show;
}
