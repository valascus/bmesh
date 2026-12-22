/**
 * happy-dom 20 holds the callback of a MutationObserver only through a WeakRef, so a garbage collection
 * silences the observer. Browsers keep it as long as its target lives. The grid watches its rows with
 * one (tab stops, focus), and on a busy machine such tests failed now and then.
 */
globalThis.WeakRef = class<T extends WeakKey> {
  readonly #target: T;
  constructor(target: T) {
    this.#target = target;
  }
  deref(): T {
    return this.#target;
  }
} as unknown as WeakRefConstructor;
