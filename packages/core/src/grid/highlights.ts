export interface HighlightStore {
  add(rowIds: readonly string[], className: string): void;
  /** One class, or all. */
  clear(className?: string): void;
  /** The classes by row id: the same object until a class is added or removed. */
  snapshot(): ReadonlyMap<string, ReadonlySet<string>>;
}

export const createHighlightStore = (): HighlightStore => {
  let rows: ReadonlyMap<string, ReadonlySet<string>> = new Map();

  return {
    add(rowIds, className) {
      const added = rowIds.filter((id) => !rows.get(id)?.has(className));
      if (added.length === 0) return;
      rows = new Map([
        ...rows,
        ...added.map((id) => [id, new Set(rows.get(id)).add(className)] as const),
      ]);
    },
    clear(className) {
      const left = [...rows].flatMap(([id, classes]) => {
        const others = [...classes].filter((name) => className !== undefined && name !== className);
        return others.length === classes.size
          ? [[id, classes] as const]
          : others.length > 0
            ? [[id, new Set(others)] as const]
            : [];
      });
      if (left.length < rows.size || left.some(([id, classes]) => rows.get(id) !== classes)) {
        rows = new Map(left);
      }
    },
    snapshot: () => rows,
  };
};
