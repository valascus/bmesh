/** A grid with child rows over the soak's server, and what its tests ask of it. */
import { expect } from "vitest";
import { open, type Config, type Item } from "../fetch/soak.harness";
import type { CreateGridOptions } from "../grid/grid-api";
import { getChildRowId } from "../grid/render-row";
import { childRows } from "./child-rows";

export const parents = (count: number, lines = 2): Partial<Item>[] =>
  Array.from({ length: count }, () => ({ childCount: lines, lineValue: 1 }));

/** The row id of the n-th line of a parent; the server calls it `<parent>/<n>`. */
export const line = (parentId: string, n: number): string =>
  getChildRowId(parentId, `${parentId}/${n}`);

export const start = async (
  rows: readonly Partial<Item>[],
  config: Partial<Config> = {},
  options: Partial<CreateGridOptions<Item>> = {},
) => {
  const view = await open(rows, { lines: true, ...config }, { childRows: childRows(), ...options });
  const { grid, log, server } = view;
  return {
    ...view,
    toggle(id: string) {
      server.opened.add(id);
      expect(grid.toggleChildren(id).ok).toBe(true);
    },
    /** Requests for lines, as `parent` or `parent aborted`. */
    asked: (): string[] =>
      log
        .filter((r) => r.reason?.kind === "row-children")
        .map((r) => `${r.path.slice("children:".length)}${r.aborted ? " aborted" : ""}`),
    under: (id: string): string[] =>
      grid
        .getSnapshot()
        .rows.flatMap((r) => (r.kind === "child" && r.parentRowId === id ? [r.rowId] : [])),
    patch(id: string, change: Partial<Item>) {
      const row = server.rows.find((r) => r.id === id)!;
      const next = { ...row, ...change };
      server.rows[server.rows.indexOf(row)] = next;
      server.emit([{ kind: "row-update", rowId: id, row: next, previousRow: row }]);
    },
    kinds: () => grid.getSnapshot().rows.map((r) => `${r.kind}:${r.rowId}`),
  };
};
