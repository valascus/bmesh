/**
 * What is selected, for the soak: a plain model of the gestures, written from §8.4 of the master plan
 * and sharing nothing with `sel.ts` or the store. It compares a grid at rest with the server's rows.
 */
import type { Item, Server } from "../fetch/soak.harness";
import type { GridApi } from "../grid/grid-api";
import { decodePathKey, encodePathKey } from "../group-tree/path-key";
import { createRowStateChannel } from "../store/row-state";
import {
  Sel,
  type SelectionPolicy,
  type SelectionQueryMode,
  type SerializedSelection,
} from "./sel";
import { peekSelectionHost } from "./selection-host";

type Path = readonly (string | null)[];
const covers = (group: Path, path: Path): boolean =>
  group.length <= path.length && group.every((key, i) => key === path[i]);

/** The model at the time of a `getState()`. */
export interface SavedModel {
  readonly base: boolean;
  readonly groups: readonly { path: Path; on: boolean }[];
  readonly ids: readonly (readonly [string, boolean])[];
}

/** Selections that no grid saves, made from one that it did. (`null` in a patch clears, like `undefined`.) */
export const malformed = (saved: SerializedSelection): readonly unknown[] => {
  const all = { ...saved, base: "all", scope: {} };
  const rule = (path: string) => ({ path, mode: "all", count: 1, dataVersion: 0 });
  const field = encodePathKey([{ field: "v", value: 1 }]);
  return [
    "all",
    7,
    [],
    { kind: "none", scope: {}, excludedRowIds: [] },
    { kind: "explicit" },
    { kind: "explicit", rowIds: ["r1", 2] },
    { kind: "all-matching", excludedRowIds: [] },
    { kind: "all-matching", scope: {} },
    { ...all, version: 2 },
    { ...all, scope: undefined },
    { ...all, scope: { filter: { kind: "perhaps" } } },
    { ...all, base: "most" },
    { ...all, include: undefined },
    { ...all, exclude: [["r1"]] },
    { ...all, include: [["r1", null]], exclude: [["r1", null]] },
    { ...all, groupBy: undefined },
    { ...all, rules: {} },
    { ...all, rules: [rule("")] },
    { ...all, rules: [rule(field)] },
    { ...all, rules: [rule("region")] },
    { ...all, groupBy: ["v"], rules: [{ ...rule(field), mode: "some" }] },
    { ...all, groupBy: ["v"], rules: [{ ...rule(field), count: "3" }] },
    { ...all, groupBy: ["v"], rules: [rule(field), rule(field)] },
  ];
};

export class SelectionOracle {
  base = false;
  groups: { path: Path; on: boolean }[] = [];
  /** `path`: the group the row was in; undefined when the grid cannot know it. */
  ids = new Map<string, { on: boolean; path: Path | undefined }>();

  /** The last Shift-range under `replace-layer`: what its rows were before it. */
  layer:
    | { anchor: string; prior: Map<string, { on: boolean; path: Path | undefined } | undefined> }
    | undefined;

  constructor(readonly policy: SelectionPolicy) {}

  /** §8.4.4: under `replace-layer` the last range from the same anchor is undone first. */
  range(anchor: string, rows: readonly (readonly [string, Path | undefined])[], on: boolean): void {
    if (this.policy.rangeMode === "toggle-to-target") {
      for (const [id, path] of rows) this.row(id, on, path);
      return;
    }
    if (this.layer && this.layer.anchor === anchor) {
      for (const [id, own] of this.layer.prior) {
        if (own) this.ids.set(id, own);
        else this.ids.delete(id);
      }
    }
    const prior = new Map(rows.map(([id]) => [id, this.ids.get(id)]));
    for (const [id, path] of rows) this.row(id, on, path);
    this.layer = { anchor, prior };
  }

  static pathOf(row: Item, groupBy: readonly string[]): Path {
    return groupBy.map((field) => row[field as "region"]);
  }
  private groupMode(path: Path): boolean {
    const deepest = this.groups
      .filter((g) => covers(g.path, path))
      .sort((a, b) => b.path.length - a.path.length)[0];
    return deepest?.on ?? this.base;
  }
  isSelected(row: Item, groupBy: readonly string[], inView: boolean): boolean {
    const own = this.ids.get(row.id);
    if (own) return own.on;
    return inView && this.groupMode(SelectionOracle.pathOf(row, groupBy));
  }
  reset(base = false): void {
    this.layer = undefined;
    this.base = base;
    this.groups = [];
    this.ids.clear();
  }
  row(id: string, on: boolean, path: Path | undefined): void {
    this.layer = undefined;
    this.ids.delete(id);
    const unknown = path === undefined && this.groups.length > 0;
    if (unknown || this.groupMode(path ?? []) !== on) this.ids.set(id, { on, path });
  }
  /** Ids that the grid could not vouch for are recorded, also when a select-all covers them. */
  recorded(grid: GridApi<Item>, ids: readonly string[], pathOf: (id: string) => Path | undefined) {
    const { include } = grid.getSelection();
    for (const id of ids)
      if (include.has(id) && !this.ids.has(id)) this.ids.set(id, { on: true, path: pathOf(id) });
  }
  group(path: Path, on: boolean): void {
    this.layer = undefined;
    this.groups = this.groups.filter((g) => !covers(path, g.path));
    for (const [id, own] of this.ids) if (own.path && covers(path, own.path)) this.ids.delete(id);
    if (this.groupMode(path) !== on) this.groups.push({ path, on });
  }
  /** A click on a group is about the rows that the grid has in it, also when a move is on its way. */
  believe(grid: GridApi<Item>): void {
    const { include, exclude } = grid.getSelection();
    for (const [id, own] of this.ids) {
      const path = include.get(id) ?? exclude.get(id);
      if (path != null) own.path = decodePathKey(path).map((part) => part.value as string | null);
    }
  }
  save(): SavedModel {
    const { base, groups, ids } = this;
    return { base, groups: [...groups], ids: [...ids].map(([id, { on }]) => [id, on]) };
  }
  /** `same`: the query is the one it was saved under; otherwise only the ticked rows are certain. */
  restore(saved: SavedModel, same: boolean, server: Server, groupBy: readonly string[]): void {
    this.layer = undefined;
    this.base = saved.base;
    this.groups = [...saved.groups];
    this.ids = new Map(saved.ids.map(([id, on]) => [id, { on, path: undefined }]));
    if (!same && (this.base || this.groups.length > 0)) this.narrow();
    this.repath(server, groupBy);
  }
  /** The query changed: the range stays as it is. */
  commit(): void {
    this.layer = undefined;
  }
  private repath(server: Server, groupBy: readonly string[]): void {
    const rows = new Map(server.rows.map((row) => [row.id, row]));
    for (const [id, own] of this.ids) {
      const row = rows.get(id);
      own.path = row && SelectionOracle.pathOf(row, groupBy);
    }
  }
  private narrow(): void {
    this.base = false;
    this.groups = [];
    for (const [id, { on }] of this.ids) if (!on) this.ids.delete(id);
  }
  private apply(mode: SelectionQueryMode): void {
    const described = this.base || this.groups.length > 0;
    if (mode === "clear" || (mode === "clear-if-described" && described)) this.reset();
    else if (mode === "narrow") this.narrow();
  }
  private modeOf(facet: "filter" | "groupBy"): SelectionQueryMode {
    const { onQueryChange } = this.policy;
    return typeof onQueryChange === "string" ? onQueryChange : (onQueryChange[facet] ?? "narrow");
  }
  filterChanged(): void {
    this.apply(this.modeOf("filter"));
  }
  groupByChanged(server: Server, groupBy: readonly string[]): void {
    if (this.modeOf("groupBy") === "clear") this.reset();
    else if (this.groups.length > 0) this.narrow();
    this.repath(server, groupBy);
  }

  /** The selected rows, by the algebra. */
  selected(server: Server, grid: GridApi<Item>, view: readonly Item[]): Item[] {
    const selection = grid.getSelection();
    const inView = new Set(view);
    return server.rows.filter(
      (row) =>
        selection.include.has(row.id) ||
        (inView.has(row) &&
          Sel.isSelected(
            selection,
            row.id,
            encodePathKey(
              selection.groupBy.map((field) => ({ field, value: row[field as "region"] })),
            ),
          )),
    );
  }

  /** What is wrong with the selection of a grid at rest. */
  problems(server: Server, grid: GridApi<Item>, view: readonly Item[]): string[] {
    const out: string[] = [];
    const selection = grid.getSelection();
    const groupBy = (grid.getState().groupBy ?? []).map((g) => String(g.field));
    const inView = new Set(view);
    const pathKeyOf = (row: Item) =>
      encodePathKey(groupBy.map((field) => ({ field, value: row[field as "region"] })));
    const chosenRows = new Set(this.selected(server, grid, view));
    const algebra = (row: Item): boolean => chosenRows.has(row);

    // Every group is known, and is the one the row is in now.
    if (grid.getSnapshot().selectionResolving) out.push("still resolving");
    for (const row of server.rows) {
      const path = selection.include.get(row.id) ?? selection.exclude.get(row.id);
      if (groupBy.length > 0 && path !== undefined && path !== pathKeyOf(row))
        out.push(`${row.id}: recorded in ${path}, is in ${pathKeyOf(row)}`);
    }

    // The rows, by the model, by the algebra and by the filter a server would get (INV-6).
    const filter = Sel.toFilter(selection);
    const sent = new Set(
      filter.kind === "false" ? [] : server.view({ filter: filter.expr }).map((row) => row.id),
    );
    for (const row of server.rows) {
      const want = this.isSelected(row, groupBy, inView.has(row));
      const got = algebra(row);
      if (got !== sent.has(row.id)) out.push(`${row.id}: isSelected ${got}, toFilter ${!got}`);
      if (got !== want) out.push(`${row.id}: selected ${got}, model ${want}`);
    }
    if (selection.rules.size !== this.groups.length)
      out.push(`${selection.rules.size} rules, model ${this.groups.length}`);

    // What the rows on screen show.
    const states = createRowStateChannel(
      () => grid.getSnapshot(),
      () => ({ isSelected: grid.isRowSelected }),
    );
    for (const shown of grid.getSnapshot().rows) {
      if (shown.kind === "data") {
        const row = server.rows.find((r) => r.id === shown.rowId);
        if (row === undefined) continue;
        const want = algebra(row);
        if (grid.isRowSelected(row.id) !== want) out.push(`${row.id}: isRowSelected ${!want}`);
        if (states.getRowState(row.id).selected !== want) out.push(`${row.id}: painted ${!want}`);
      } else if (shown.kind === "child") {
        if (grid.isRowSelected(shown.rowId) || states.getRowState(shown.rowId).selected)
          out.push(`line ${shown.rowId} is selected`);
      } else if (shown.kind === "group") {
        const keys = shown.group.path.map((p) => p.key as string | null);
        const members = view.filter((r) => covers(keys, SelectionOracle.pathOf(r, groupBy)));
        const state = Sel.triState(
          selection,
          encodePathKey(shown.group.path.map((p) => ({ field: String(p.field), value: p.key }))),
        );
        const chosen = members.filter(algebra);
        if (state !== "partial" && chosen.length !== (state === "all" ? members.length : 0))
          out.push(`${shown.rowId}: shows ${state}, ${chosen.length} of ${members.length}`);
      }
    }

    // The count (INV-7). A list of ids counts its ids: one whose row was deleted unheard counts until
    // `materialiseSelection` prunes it (E-57).
    const { value, precision } = grid.getSelectionCount();
    const count = Sel.needsMaterialisation(selection) ? chosenRows.size : selection.include.size;
    if (precision === "exact" && value !== count)
      out.push(`count ${value} said to be exact, is ${count}`);

    // The rows kept for the ticked ids (INV-8).
    const { rows, missingIds } = grid.getSelectedRows();
    if (rows.length + missingIds.length !== selection.include.size) out.push("selected rows lost");
    for (const kept of rows) {
      const row = server.rows.find((r) => r.id === kept.id);
      // A copy that the grid itself calls uncertain is not summed; see `sums` in the soak.
      if (row === undefined || !peekSelectionHost(grid)!.isCertain(kept.id)) continue;
      if (kept.v !== row.v || kept.region !== row.region)
        out.push(`${kept.id}: kept v ${kept.v} ${kept.region}, server ${row.v} ${row.region}`);
    }
    return out;
  }
}
