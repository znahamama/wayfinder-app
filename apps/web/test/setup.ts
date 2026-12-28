// Shared by every web test. jsdom has no IntersectionObserver: this one reports every observed
// element as on screen at once, unless a test sets `intersection.visible` to false first.
export const intersection = { visible: true, observed: 0 };

if (typeof window !== 'undefined') {
  class FakeIntersectionObserver {
    constructor(private readonly callback: IntersectionObserverCallback) {}
    observe(target: Element): void {
      intersection.observed += 1;
      if (!intersection.visible) return;
      const entry = { isIntersecting: true, target } as IntersectionObserverEntry;
      queueMicrotask(() => this.callback([entry], this as unknown as IntersectionObserver));
    }
    unobserve(): void {}
    disconnect(): void {}
    takeRecords(): IntersectionObserverEntry[] {
      return [];
    }
  }
  Object.assign(window, { IntersectionObserver: FakeIntersectionObserver });
}
