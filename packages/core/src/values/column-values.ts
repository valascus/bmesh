/**
 * Column values (phase P1 stream d). Owns column normalisation, overlays, the column map,
 * column state and layout, the format context, locale/messages and the per-grid Intl formatter
 * cache. Nothing here touches the adapter's rows, so column-only changes never cause a fetch
 * (T-FD-01, T-FD-03, T-FD-12).
 */
import { changedFields, sameItems } from "../grid/internal/equality";
import { err, gridError, invalid, ok, type AdapterResult } from "../adapter/errors";
import {
  getColumnValue,
  type ColumnDef,
  type CustomColumnDef,
  type Field,
} from "../columns/column-def";
import {
  computeColumnLayout,
  defaultColumnsState,
  withHiddenDefaults,
  type ColumnLayoutState,
} from "../grid/column-layout";
import { normalizeColumns, type NormalizeColumnsOptions } from "../grid/column-normalization";
import type { ColumnOverlay, FormatContext, NormalizedColumn } from "../grid/column-overlay";
import {
  createIntlFormatterCache,
  defaultFormatValue,
  type IntlFormatterCache,
} from "../grid/default-format-value";
import type { ColumnsChangeOrigin } from "../grid/events";
import type { GridSnapshot } from "../grid/grid-snapshot";
import type { GridState } from "../grid/grid-state";
import type { ColumnValues, GridContext } from "../grid/internal/seams";
import type { SubscriptionsStore } from "../grid/subscriptions";
import type { BMeshMessages } from "../i18n/messages";
import { warnOtherZone } from "./warn-other-zone";

type ColumnsState<TRow> = GridState<TRow>["columns"];
type StateRefs = NormalizeColumnsOptions<never>["stateRefs"];

const DEFAULT_COLUMN_WIDTH = 120;

export const readColumnValue = <TRow>(col: NormalizedColumn<TRow>, row: TRow): unknown => {
  if (col.kind === "schema") return getColumnValue(col.column, row);
  const valueGetter = col.overlay.valueGetter;
  return valueGetter ? valueGetter(row) : undefined;
};

const indexColumns = <TRow>(columns: readonly NormalizedColumn<TRow>[]) =>
  new Map(columns.map((column) => [column.id, column] as const));

const positions = (ids: readonly string[]): Readonly<Record<string, unknown>> =>
  Object.fromEntries(ids.map((id, index) => [id, index]));
const flags = (ids: readonly string[]): Readonly<Record<string, unknown>> =>
  Object.fromEntries(ids.map((id) => [id, true]));

/** The part of the grid store column values writes to. */
export type ColumnValuesStore<TRow> = Pick<
  SubscriptionsStore<GridSnapshot<TRow>>,
  "update" | "mutate" | "notifyAllCells" | "notifyAllRows"
>;

export interface ColumnValuesDeps<TRow> {
  readonly ctx: GridContext<TRow>;
  /** The overlays given at creation (replaced by `setColumnOverlays`). */
  readonly overlays: readonly ColumnOverlay<TRow>[];
  /** Restored state: only its `columns` slice is read here. */
  readonly initialState?: Pick<GridState<TRow>, "columns"> | undefined;
  /** Column ids referenced by the initial state (sort/filter/group/aggregation). */
  readonly initialStateRefs?: StateRefs;
  readonly locale: string;
  readonly messages: BMeshMessages;
  /** Epoch ms: the clock of the formats. */
  readonly now: () => number;
  readonly store: ColumnValuesStore<TRow>;
  /** `row`: a loaded row by its id. `project`: the snapshot with the rows of the window as it is now. */
  readonly projection: () => {
    row(rowId: string): TRow | undefined;
    project(snapshot: GridSnapshot<TRow>): GridSnapshot<TRow>;
  };
  readonly isDestroyed: () => boolean;
  /** Column ids referenced by the current grid state; `setColumnOverlays`/`setAdapter` verify them. */
  readonly stateRefs: () => StateRefs;
}

/** What `createColumnValues` adds on top of the §3 `ColumnValues` interface. */
export interface ColumnValuesModule<TRow> extends ColumnValues<TRow> {
  locale(): string;
  messages(): BMeshMessages;
  value(row: TRow, columnId: string): unknown;
  format(row: TRow, columnId: string): string;
  /** The per-grid Intl formatter cache. */
  readonly formatters: IntlFormatterCache;
  layout(): ColumnLayoutState<TRow>;
  /** At least one column must remain visible, in `state` or in what `commit(columns)` makes. */
  validateVisible(
    columns: readonly NormalizedColumn<TRow>[],
    state?: ColumnsState<TRow>,
  ): AdapterResult<void>;
  /** The columns state as somebody chose it last; other columns can add to it what they hide. */
  chosenState(): ColumnsState<TRow>;
  /** Normalise `schema` against the current overlays without committing anything. */
  normalizeFor(
    schema: readonly ColumnDef<TRow>[],
    refs?: StateRefs,
  ): AdapterResult<readonly NormalizedColumn<TRow>[]>;
  /** Commit columns produced by `normalizeFor` (adapter swap). */
  commit(next: readonly NormalizedColumn<TRow>[]): void;
}

declare const process: { readonly env: Record<string, string | undefined> };

export const createColumnValues = <TRow>(
  deps: ColumnValuesDeps<TRow>,
): AdapterResult<ColumnValuesModule<TRow>> => {
  const { ctx, store, projection } = deps;
  let overlays = deps.overlays;
  let locale = deps.locale;
  let messages = deps.messages;

  const initial = normalizeColumns<TRow>({
    schema: ctx.schema(),
    overlays,
    stateRefs: deps.initialStateRefs,
  });
  if (!initial.ok) return initial;
  let normalized = initial.value;
  const saidZones = new Set<string>();
  const checkZones = (): void => {
    if (typeof process !== "undefined" && process.env.NODE_ENV !== "production") {
      warnOtherZone(normalized, saidZones);
    }
  };
  checkZones();
  /** O(1) column lookup for the per-cell paths (getCellValue/getFormattedCellValue). */
  let normalizedById = indexColumns(normalized);

  let columnsState: ColumnsState<TRow> = withHiddenDefaults(
    deps.initialState?.columns ?? defaultColumnsState(normalized),
    normalized,
  );
  /** The last state that somebody chose: `columnsState` without what new columns added to it. */
  let chosenState = columnsState;

  const formatters = createIntlFormatterCache();
  const formatContext: FormatContext = {
    get locale() {
      return locale;
    },
    get messages() {
      return messages;
    },
    now: deps.now,
  };

  /** Columns that show while items are created, whatever the view says. */
  let forced: readonly string[] = [];
  /** The last layout and what it was made of: each focus move asks for the visible columns. */
  let madeOf: readonly unknown[] = [];
  let layout: ColumnLayoutState<TRow>;
  const layoutOf = (): ColumnLayoutState<TRow> => {
    // An `"auto"` width is known later than the state that asks for it.
    const now = [columnsState, normalized, ctx.autoWidth?.epoch(), forced];
    if (!sameItems(now, madeOf)) {
      layout = computeColumnLayout(normalized, columnsState, {
        defaultWidth: DEFAULT_COLUMN_WIDTH,
        auto: ctx.autoWidth?.width,
        forced,
      });
      madeOf = now;
    }
    return layout;
  };

  const stateFor = (next: readonly NormalizedColumn<TRow>[]): ColumnsState<TRow> =>
    withHiddenDefaults(columnsState, next, (id) => normalizedById.has(id));

  const validateVisible = (
    columns: readonly NormalizedColumn<TRow>[],
    state: ColumnsState<TRow> = stateFor(columns),
  ): AdapterResult<void> => {
    // Not one that shows only while items are created: it goes with them.
    if (columns.some(({ id }) => !state.hidden?.includes(id))) return ok(undefined);
    return invalid("At least one column must remain visible.");
  };

  const isVisible = validateVisible(normalized);
  if (!isVisible.ok) return isVisible;

  const rerenderColumnLayout = (): void => {
    store.update((s) => ({ ...s, columnLayout: layoutOf() }));
  };

  const notDestroyed = (): AdapterResult<void> | undefined =>
    deps.isDestroyed() ? err(gridError("lifecycle", "Grid has been destroyed.")) : undefined;

  const emitChange = (previous: ColumnsState<TRow>, origin: ColumnsChangeOrigin): void => {
    if (!ctx.events.columnsChange.hasSubscribers()) return;
    for (const [kind, before, after] of [
      ["order", positions(previous.order), positions(columnsState.order)],
      ["width", previous.widths, columnsState.widths],
      ["hidden", flags(previous.hidden), flags(columnsState.hidden)],
      ["pinned", previous.pinned, columnsState.pinned],
    ] as const) {
      const columnIds = changedFields(before, after);
      if (columnIds.length > 0) ctx.events.columnsChange.emit({ columnIds, kind, origin });
    }
  };

  /** The single write path of the column setters. */
  const writeColumns = (
    patch: Partial<ColumnsState<TRow>>,
    origin: ColumnsChangeOrigin,
  ): AdapterResult<void> => {
    const guard = notDestroyed();
    if (guard) return guard;
    const previous = columnsState;
    const next = { ...previous, ...patch };
    if (patch.hidden) {
      const visible = validateVisible(normalized, next);
      if (!visible.ok) return visible;
    }
    chosenState = columnsState = next;
    rerenderColumnLayout();
    emitChange(previous, origin);
    return ok(undefined);
  };

  const normalizeFor = (
    schema: readonly ColumnDef<TRow>[],
    refs: StateRefs = deps.stateRefs(),
    withOverlays: readonly ColumnOverlay<TRow>[] = overlays,
  ): AdapterResult<readonly NormalizedColumn<TRow>[]> =>
    normalizeColumns<TRow>({
      schema,
      overlays: withOverlays,
      stateRefs: refs,
    });

  const commit = (next: readonly NormalizedColumn<TRow>[]): void => {
    columnsState = stateFor(next);
    normalized = next;
    normalizedById = indexColumns(next);
    checkZones();
  };

  const value = (row: TRow, columnId: string): unknown => {
    const col = normalizedById.get(columnId);
    return col ? readColumnValue(col, row) : undefined;
  };
  const format = (row: TRow, columnId: string): string => {
    const col = normalizedById.get(columnId);
    if (!col) return "";
    return defaultFormatValue(readColumnValue(col, row), row, col, formatContext, formatters);
  };

  /**
   * ADR-0012: silently update the snapshot (so newly-mounted cells and `getSnapshot()` readers see the
   * new words) WITHOUT firing grid listeners, then re-format mounted cells via the imperative
   * cell/row channel fan-out: no GridView/RowPool React re-render.
   */
  const publishWords = (): AdapterResult<void> => {
    const guard = notDestroyed();
    if (guard) return guard;
    store.mutate((s) => {
      s.messages = messages;
      s.locale = locale;
    });
    store.notifyAllCells();
    store.notifyAllRows();
    return ok(undefined);
  };

  return ok({
    api: {
      getCellValue(rowId, columnId) {
        const row = projection().row(rowId);
        return row ? value(row, columnId) : undefined;
      },
      getFormattedCellValue(rowId, columnId) {
        const row = projection().row(rowId);
        return row ? format(row, columnId) : "";
      },
      setColumnOverlays(newOverlays) {
        const guard = notDestroyed();
        if (guard) return guard;
        const result = normalizeFor(ctx.schema(), undefined, newOverlays);
        if (!result.ok) return result;
        commit(result.value);
        overlays = newOverlays;
        rerenderColumnLayout();
        return ok(undefined);
      },
      setColumnOrder: (order) => writeColumns({ order: [...order] }, "user"),
      setColumnWidth: (columnId, width) =>
        writeColumns({ widths: { ...columnsState.widths, [columnId]: width } }, "user"),
      setColumnVisibility(columnId, visible) {
        if (!visible && forced.includes(columnId)) return invalid("Needed by new items.");
        const column = normalizedById.get(columnId);
        if (!visible && column?.kind === "schema" && column.column.lockVisible) {
          return invalid("This column must remain visible.");
        }
        const set = new Set(columnsState.hidden);
        if (visible) set.delete(columnId);
        else set.add(columnId);
        return writeColumns({ hidden: [...set] }, "user");
      },
      setColumnPinning(columnId, pin) {
        const pinned = { ...columnsState.pinned };
        if (pin === null) delete pinned[columnId];
        else pinned[columnId] = pin;
        return writeColumns({ pinned }, "user");
      },
      applyColumnState: (patch, opts) => writeColumns(patch, opts?.origin ?? "api"),
      getNormalizedColumns: () => normalized,
      _sortField(columnId) {
        const { capabilities, local } = ctx.adapter();
        const own = normalizedById.get(columnId);
        if (own?.kind !== "schema" || !capabilities.sorting.enabled) return undefined;
        const { id, field, sortValue, serverKey } = own.column as CustomColumnDef<TRow>;
        // Values in memory are read by the callback, those of a server by the key that it knows.
        return field ?? ((local ? sortValue && id : serverKey) as Field<TRow> | undefined);
      },
      _setDrafts(drafts) {
        forced = drafts?.forcedVisibleColumns ?? [];
        // New items are in no list (INV-18): the rows change only when they are asked for, see `GridApi`.
        store.update((s) =>
          drafts !== s.drafts
            ? { ...s, drafts, columnLayout: layoutOf() }
            : projection().project(s),
        );
      },
      setMessages(next) {
        messages = next;
        return publishWords();
      },
      setLocale(next) {
        if (!next) {
          return invalid("Locale must be a non-empty BCP-47 string.");
        }
        locale = next;
        // Per-grid cache (T-FD-12): another grid's formatters are untouched.
        formatters.clear();
        return publishWords();
      },
    },
    columns: () => normalized,
    byId: (id) => normalizedById.get(id),
    columnsState: () => columnsState,
    chosenState: () => chosenState,
    setColumnsState(next) {
      const visible = validateVisible(normalized, next);
      if (visible.ok) chosenState = columnsState = next;
      return visible;
    },
    emitChange,
    value,
    format,
    formatters,
    locale: () => locale,
    messages: () => messages,
    layout: layoutOf,
    validateVisible,
    normalizeFor,
    commit,
  });
};
