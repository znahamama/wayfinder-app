import { useEffect, useState } from 'react';
import { prefersReducedMotion } from '../ui/reveal';

export type Lingering<T> = T & { leaving: boolean };

/**
 * The items, and for `ms` also those that have just gone, so that they can fade. An item that comes
 * back meanwhile is the same one again. With less motion they go at once.
 */
export function useLingering<T extends { key: string }>(
  items: readonly T[],
  ms: number,
): Lingering<T>[] {
  const [seen, setSeen] = useState<{ items: readonly T[]; gone: readonly T[] }>({
    items,
    gone: [],
  });
  let { gone } = seen;
  const keysOf = (list: readonly T[]) => list.map(({ key }) => key).join('\n');
  if (keysOf(seen.items) !== keysOf(items)) {
    const here = new Set(items.map(({ key }) => key));
    gone = prefersReducedMotion()
      ? []
      : [...seen.gone, ...seen.items].filter(({ key }) => !here.has(key));
    // While rendering: an effect would come too late, after the item was taken off the map.
    setSeen({ items, gone });
  }
  const leaving = keysOf(gone);
  useEffect(() => {
    if (leaving === '') return;
    const timer = window.setTimeout(() => setSeen((now) => ({ ...now, gone: [] })), ms);
    return () => window.clearTimeout(timer);
  }, [leaving, ms]);
  return [
    ...items.map((item) => ({ ...item, leaving: false })),
    ...gone.map((item) => ({ ...item, leaving: true })),
  ];
}
