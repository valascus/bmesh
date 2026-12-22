/**
 * What is selected, for the soak: a plain model of the gestures, written from §8.4 of the master plan
 * and sharing nothing with `sel.ts` or the store. It compares a grid at rest with the server's rows.
 */
import type { Item, Server } from "../fetch/soak.harness";
import type { GridApi } from "../grid/grid-api";
import { encodePathKey } from "../group-tree/path-key";
import { createRowStateChannel } from "../store/row-state";
import { Sel, type SelectionPolicy, type SelectionQueryMode } from "./sel";

type Path = readonly (string | null)[];
const covers = (group: Path, path: Path): boolean =>
  group.length <= path.length && group.every((key, i) => key === path[i]);

export class SelectionOracle {
  base = false;
  groups: { path: Path; on: boolean }[] = [];
  /** `path`: the group the row was in; undefined when the grid cannot know it. */
  ids = new Map<string, { on: boolean; path: Path | undefined }>();
  /** Rows whose group the grid heard of late or not at all: only consistency is checked. */
  readonly loose = new Set<string>();
  /** Rows that changed without a patch reaching the grid: their copies may be old. */
  readonly unheard = new Set<string>();

  constructor(readonly policy: SelectionPolicy) {}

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
    this.base = base;
    this.groups = [];
    this.ids.clear();
  }
  row(id: string, on: boolean, path: Path | undefined): void {
    this.ids.delete(id);
    const unknown = path === undefined && this.groups.length > 0;
    if (unknown || this.groupMode(path ?? []) !== on) this.ids.set(id, { on, path });
  }
  group(path: Path, on: boolean): void {
    this.groups = this.groups.filter((g) => !covers(path, g.path));
    for (const [id, own] of this.ids) if (own.path && covers(path, own.path)) this.ids.delete(id);
    if (this.groupMode(path) !== on) this.groups.push({ path, on });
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
    const rows = new Map(server.rows.map((row) => [row.id, row]));
    for (const [id, own] of this.ids) {
      const row = rows.get(id);
      own.path = row && SelectionOracle.pathOf(row, groupBy);
    }
  }

  /** What is wrong with the selection of a grid at rest. */
  problems(server: Server, grid: GridApi<Item>, view: readonly Item[]): string[] {
    const out: string[] = [];
    const selection = grid.getSelection();
    const groupBy = (grid.getState().groupBy ?? []).map((g) => String(g.field));
    const inView = new Set(view);
    const pathKeyOf = (row: Item) =>
      encodePathKey(groupBy.map((field) => ({ field, value: row[field as "region"] })));
    const algebra = (row: Item): boolean =>
      selection.include.has(row.id) ||
      (inView.has(row) && Sel.isSelected(selection, row.id, pathKeyOf(row)));

    // The rows, by the model, by the algebra and by the filter a server would get (INV-6).
    const filter = Sel.toFilter(selection);
    const sent = new Set(
      filter.kind === "false" ? [] : server.view({ filter: filter.expr }).map((row) => row.id),
    );
    for (const row of server.rows) {
      const want = this.isSelected(row, groupBy, inView.has(row));
      const got = algebra(row);
      if (got !== sent.has(row.id)) out.push(`${row.id}: isSelected ${got}, toFilter ${!got}`);
      if (got !== want && !this.loose.has(row.id))
        out.push(`${row.id}: selected ${got}, model ${want}`);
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
        if (row === undefined || !inView.has(row)) continue;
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
        const odd =
          grid.getSnapshot().selectionResolving === true ||
          members.some((r) => this.loose.has(r.id));
        if (!odd && state !== "partial" && chosen.length !== (state === "all" ? members.length : 0))
          out.push(`${shown.rowId}: shows ${state}, ${chosen.length} of ${members.length}`);
      }
    }

    // The count (INV-7). A ticked id counts until the grid hears that its row is gone.
    const { value, precision } = grid.getSelectionCount();
    const gone = [...selection.include.keys()].filter(
      (id) => !server.rows.some((r) => r.id === id),
    );
    const count = server.rows.filter(algebra).length;
    if (precision === "exact" && value !== count && value !== count + gone.length)
      out.push(`count ${value} said to be exact, is ${count} (+${gone.length} gone)`);

    // The rows kept for the ticked ids (INV-8).
    const { rows, missingIds } = grid.getSelectedRows();
    if (rows.length + missingIds.length !== selection.include.size) out.push("selected rows lost");
    for (const kept of rows) {
      const row = server.rows.find((r) => r.id === kept.id);
      if (row === undefined || this.unheard.has(kept.id)) continue;
      if (kept.v !== row.v || kept.region !== row.region)
        out.push(`${kept.id}: kept v ${kept.v} ${kept.region}, server ${row.v} ${row.region}`);
    }
    return out;
  }
}
