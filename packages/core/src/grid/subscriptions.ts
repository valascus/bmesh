export interface SubscriptionsStore<TSnapshot> {
  getSnapshot(): TSnapshot;
  subscribe(listener: () => void): () => void;
  subscribeCell(rowId: string, columnId: string, listener: () => void): () => void;
  /** Fires on any patch affecting `rowId` — `cell-update`, `row-update`, or structural patch. */
  subscribeRow(rowId: string, listener: () => void): () => void;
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
  notifyRow(rowId: string): void;
  notifyViewport(): void;
  /** Fires every subscribed cell listener once. Used by the i18n format-epoch fan-out. */
  notifyAllCells(): void;
  /** Fires every subscribed row listener once. Used by the i18n format-epoch fan-out. */
  notifyAllRows(): void;
  destroy(): void;
}

export const createSubscriptionsStore = <TSnapshot>(
  initial: TSnapshot,
): SubscriptionsStore<TSnapshot> => {
  let snapshot = initial;
  let destroyed = false;
  const gridListeners = new Set<() => void>();
  const cellListeners = new Map<string, Set<() => void>>(); // key = `${rowId}|${columnId}`
  const rowListeners = new Map<string, Set<() => void>>();
  const viewportListeners = new Set<() => void>();

  const cellKey = (rowId: string, columnId: string): string => `${rowId}|${columnId}`;

  const notifySet = (listeners: ReadonlySet<() => void>): void => {
    const snapshot = Array.from(listeners);
    for (const l of snapshot) l();
  };

  return {
    getSnapshot() {
      return snapshot;
    },
    subscribe(listener) {
      if (destroyed) return () => {};
      gridListeners.add(listener);
      return () => {
        gridListeners.delete(listener);
      };
    },
    subscribeCell(rowId, columnId, listener) {
      if (destroyed) return () => {};
      const key = cellKey(rowId, columnId);
      let set = cellListeners.get(key);
      if (!set) {
        set = new Set();
        cellListeners.set(key, set);
      }
      set.add(listener);
      return () => {
        const s = cellListeners.get(key);
        if (!s) return;
        s.delete(listener);
        if (s.size === 0) cellListeners.delete(key);
      };
    },
    subscribeRow(rowId, listener) {
      if (destroyed) return () => {};
      let set = rowListeners.get(rowId);
      if (!set) {
        set = new Set();
        rowListeners.set(rowId, set);
      }
      set.add(listener);
      return () => {
        const s = rowListeners.get(rowId);
        if (!s) return;
        s.delete(listener);
        if (s.size === 0) rowListeners.delete(rowId);
      };
    },
    subscribeViewport(listener) {
      if (destroyed) return () => {};
      viewportListeners.add(listener);
      return () => {
        viewportListeners.delete(listener);
      };
    },
    update(updater) {
      if (destroyed) return;
      const next = updater(snapshot);
      if (next === snapshot) return; // identity-stable: no notification
      snapshot = next;
      notifySet(gridListeners);
    },
    mutate(mutator) {
      if (destroyed) return;
      // Identity-preserving in-place mutation: no grid-listener notification, no useSyncExternalStore tear.
      mutator(snapshot);
    },
    notifyCell(rowId, columnId) {
      if (destroyed) return;
      const set = cellListeners.get(cellKey(rowId, columnId));
      if (set) notifySet(set);
    },
    notifyRow(rowId) {
      if (destroyed) return;
      const set = rowListeners.get(rowId);
      if (set) notifySet(set);
    },
    notifyViewport() {
      if (destroyed) return;
      notifySet(viewportListeners);
    },
    notifyAllCells() {
      if (destroyed) return;
      for (const set of cellListeners.values()) notifySet(set);
    },
    notifyAllRows() {
      if (destroyed) return;
      for (const set of rowListeners.values()) notifySet(set);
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
