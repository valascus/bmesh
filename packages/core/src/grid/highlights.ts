export interface HighlightStore {
  add(rowIds: readonly string[], className: string): void;
  /** One class, or all; with `rowIds` only from those rows. */
  clear(className?: string, rowIds?: readonly string[]): void;
  snapshot(): ReadonlyMap<string, ReadonlySet<string>>;
  onChange(listener: () => void): () => void;
}

export const createHighlightStore = (): HighlightStore => {
  // Forward: rowId -> set of classNames
  let forward = new Map<string, Set<string>>();
  // Inverse: className -> set of rowIds
  let inverse = new Map<string, Set<string>>();
  let snapshotRef: ReadonlyMap<string, ReadonlySet<string>> = forward;
  const listeners = new Set<() => void>();

  const notify = () => {
    snapshotRef = new Map(forward);
    for (const l of listeners) l();
  };

  return {
    add(rowIds, className) {
      let changed = false;
      let invForClass = inverse.get(className);
      if (!invForClass) {
        invForClass = new Set();
        inverse.set(className, invForClass);
      }
      for (const id of rowIds) {
        let classes = forward.get(id);
        if (!classes) {
          classes = new Set();
          forward.set(id, classes);
        }
        if (!classes.has(className)) {
          classes.add(className);
          invForClass.add(id);
          changed = true;
        }
      }
      if (changed) notify();
    },
    clear(className, rowIds) {
      if (className === undefined) {
        if (forward.size === 0) return;
        forward = new Map();
        inverse = new Map();
        notify();
        return;
      }
      const ids = inverse.get(className);
      if (!ids || ids.size === 0) return;
      for (const id of rowIds ?? ids) {
        const classes = forward.get(id);
        ids.delete(id);
        if (classes) {
          classes.delete(className);
          if (classes.size === 0) forward.delete(id);
        }
      }
      notify();
    },
    snapshot() {
      return snapshotRef;
    },
    onChange(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};
