export interface SubscriptionsStore<TSnapshot> {
  getSnapshot(): TSnapshot;
  subscribe(listener: () => void): () => void;
  subscribeCell(rowId: string, columnId: string, listener: () => void): () => void;
  /** Fires on any patch affecting `rowId` — `cell-update`, `row-update`, or structural patch. */
  subscribeRow(rowId: string, listener: () => void): () => void;
  subscribeViewport(listener: () => void): () => void;
  update(updater: (prev: TSnapshot) => TSnapshot): void;
  notifyCell(rowId: string, columnId: string): void;
  notifyRow(rowId: string): void;
  notifyViewport(): void;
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
    destroy() {
      destroyed = true;
      gridListeners.clear();
      cellListeners.clear();
      rowListeners.clear();
      viewportListeners.clear();
    },
  };
};
