export interface Listeners<TArgs extends readonly unknown[]> {
  /** Calls those that were there when it began: one may go, or bring another, meanwhile. */
  tell(...args: TArgs): void;
  add(listener: (...args: TArgs) => void): () => void;
}

export const createListeners = <TArgs extends readonly unknown[] = []>(): Listeners<TArgs> => {
  const listeners = new Set<(...args: TArgs) => void>();
  return {
    tell(...args) {
      for (const listener of Array.from(listeners)) listener(...args);
    },
    add(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
};
