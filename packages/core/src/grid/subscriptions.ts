export interface SubscriptionsStore<TSnapshot> {
  getSnapshot(): TSnapshot;
  subscribe(listener: () => void): () => void;
  subscribeCell(rowId: string, columnId: string, listener: () => void): () => void;
  /**
   * Fires on any patch affecting `rowId` — `cell-update`, `row-update`, or structural patch. With a
   * `field` nothing else of the row is new.
   */
  subscribeRow(rowId: string, listener: (field?: string) => void): () => void;
  subscribeViewport(listener: () => void): () => void;
  update(updater: (prev: TSnapshot) => TSnapshot): void;
  /**
   * Mutates the current snapshot in place WITHOUT firing grid listeners. Used by the i18n
   * setters (ADR-0012): locale/messages changes update the snapshot so newly-mounted cells and
   * `getSnapshot()` readers see the new value, while mounted cells re-format via the imperative
   * cell/row channel fan-out — with no React re-render. Identity is preserved so a concurrent
   * `useSyncExternalStore` read does not tear.
   */
  mutate(mutator: (snapshot: TSnapshot) => void): void;
  notifyCell(rowId: string, columnId: string): void;
  notifyRow(rowId: string, field?: string): void;
  notifyViewport(): void;
  /** Fires every subscribed cell listener once. Used by the i18n format-epoch fan-out. */
  notifyAllCells(): void;
  /** Fires every subscribed row listener once. Used by the i18n format-epoch fan-out. */
  notifyAllRows(): void;
  destroy(): void;
}

/** A set of listeners; `add` returns the removal. */
export const createListeners = () => {
  const set = new Set<(field?: string) => void>();
  return {
    add(listener: (field?: string) => void): () => void {
      set.add(listener);
      return () => {
        set.delete(listener);
      };
    },
    // A copy, so callbacks can safely add and remove.
    notify(field?: string): void {
      for (const listener of Array.from(set)) listener(field);
    },
    isEmpty: () => set.size === 0,
    clear: () => set.clear(),
  };
};

/** Listener sets by key; a set goes with its last listener. */
const createKeyedListeners = () => {
  const sets = new Map<string, ReturnType<typeof createListeners>>();
  return {
    add(key: string, listener: (field?: string) => void): () => void {
      let set = sets.get(key);
      if (!set) sets.set(key, (set = createListeners()));
      const remove = set.add(listener);
      return () => {
        remove();
        if (set.isEmpty() && sets.get(key) === set) sets.delete(key);
      };
    },
    notify(key: string, field?: string): void {
      sets.get(key)?.notify(field);
    },
    notifyAll(): void {
      for (const set of sets.values()) set.notify();
    },
    clear: () => sets.clear(),
  };
};

export const createSubscriptionsStore = <TSnapshot>(
  initial: TSnapshot,
): SubscriptionsStore<TSnapshot> => {
  let snapshot = initial;
  let destroyed = false;
  const gridListeners = createListeners();
  const cellListeners = createKeyedListeners();
  const rowListeners = createKeyedListeners();
  const viewportListeners = createListeners();

  const cellKey = (rowId: string, columnId: string): string => `${rowId}|${columnId}`;

  return {
    getSnapshot() {
      return snapshot;
    },
    subscribe(listener) {
      if (destroyed) return () => {};
      return gridListeners.add(listener);
    },
    subscribeCell(rowId, columnId, listener) {
      if (destroyed) return () => {};
      return cellListeners.add(cellKey(rowId, columnId), listener);
    },
    subscribeRow(rowId, listener) {
      if (destroyed) return () => {};
      return rowListeners.add(rowId, listener);
    },
    subscribeViewport(listener) {
      if (destroyed) return () => {};
      return viewportListeners.add(listener);
    },
    update(updater) {
      if (destroyed) return;
      const next = updater(snapshot);
      if (next === snapshot) return; // identity-stable: no notification
      snapshot = next;
      gridListeners.notify();
    },
    mutate(mutator) {
      if (destroyed) return;
      // Identity-preserving in-place mutation: no grid-listener notification, no useSyncExternalStore tear.
      mutator(snapshot);
    },
    notifyCell(rowId, columnId) {
      if (destroyed) return;
      cellListeners.notify(cellKey(rowId, columnId));
    },
    notifyRow(rowId, field) {
      if (destroyed) return;
      rowListeners.notify(rowId, field);
    },
    notifyViewport() {
      if (destroyed) return;
      viewportListeners.notify();
    },
    notifyAllCells() {
      if (destroyed) return;
      cellListeners.notifyAll();
    },
    notifyAllRows() {
      if (destroyed) return;
      rowListeners.notifyAll();
    },
    destroy() {
      destroyed = true;
      gridListeners.clear();
      cellListeners.clear();
      rowListeners.clear();
      viewportListeners.clear();
    },
  };
};
