/**
 * Column values (phase v2-01 stream d). Owns column normalisation, overlays, the column map,
 * column state and layout, the format context, locale/messages and the per-grid Intl formatter
 * cache. Nothing here touches the adapter's rows, so column-only changes never cause a fetch
 * (T-FD-01, T-FD-03, T-FD-12).
 */
import { changedFields } from "../grid/internal/equality";
import { err, gridError, ok, type AdapterResult } from "../adapter/errors";
import { getColumnValue, type ColumnDef } from "../columns/column-def";
import { computeColumnLayout, type ColumnLayoutState } from "../grid/column-layout";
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

type ColumnsState<TRow> = GridState<TRow>["columns"];
type StateRefs = NormalizeColumnsOptions<never>["stateRefs"];

const DEFAULT_COLUMN_WIDTH = 120;

export const defaultColumnsState = <TRow>(
  normalized: readonly NormalizedColumn<TRow>[],
): ColumnsState<TRow> => ({
  order: normalized.map((c) => c.id),
  widths: {},
  hidden: [],
  pinned: {},
});

export const visibleColumnCount = <TRow>(layout: ColumnLayoutState<TRow>): number =>
  layout.visibleStart.length + layout.visibleMain.length + layout.visibleEnd.length;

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
  /** Loaded-row lookup by id (the projection's `row()`). */
  readonly row: (rowId: string) => TRow | undefined;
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
  /** Layout of the current columns state (or of `state` / `columns` when given). */
  layout(
    state?: ColumnsState<TRow>,
    columns?: readonly NormalizedColumn<TRow>[],
  ): ColumnLayoutState<TRow>;
  /** Visible columns, in layout order, of `state` (default: the current columns state). */
  visibleColumns(state?: ColumnsState<TRow>): readonly NormalizedColumn<TRow>[];
  /** At least one column must remain visible. */
  validateVisible(
    state: ColumnsState<TRow>,
    columns?: readonly NormalizedColumn<TRow>[],
  ): AdapterResult<void>;
  /** The default columns state (schema order, nothing hidden or pinned) of the current columns. */
  defaultState(): ColumnsState<TRow>;
  knownIds(): ReadonlySet<string>;
  /** Normalise `schema` against the current overlays without committing anything. */
  normalizeFor(
    schema: readonly ColumnDef<TRow>[],
    refs?: StateRefs,
  ): AdapterResult<readonly NormalizedColumn<TRow>[]>;
  /** Commit columns produced by `normalizeFor` (adapter swap). */
  commit(next: readonly NormalizedColumn<TRow>[]): void;
}

export const createColumnValues = <TRow>(
  deps: ColumnValuesDeps<TRow>,
): AdapterResult<ColumnValuesModule<TRow>> => {
  const { ctx, store } = deps;
  let overlays = deps.overlays;
  let locale = deps.locale;
  let messages = deps.messages;

  const initial = normalizeColumns<TRow>({
    schema: ctx.schema(),
    overlays,
    ...(deps.initialStateRefs !== undefined ? { stateRefs: deps.initialStateRefs } : {}),
  });
  if (!initial.ok) return err(initial.error);
  let normalized = initial.value;
  /** O(1) column lookup for the per-cell paths (getCellValue/getFormattedCellValue). */
  let normalizedById = indexColumns(normalized);

  let columnsState: ColumnsState<TRow> =
    deps.initialState?.columns ?? defaultColumnsState(normalized);
  const initialLayout = computeColumnLayout(normalized, columnsState, {
    defaultWidth: DEFAULT_COLUMN_WIDTH,
  });
  if (visibleColumnCount(initialLayout) === 0) {
    return err(gridError("validation", "At least one column must remain visible."));
  }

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
  let known: readonly [unknown, unknown, unknown, ColumnLayoutState<TRow>, unknown] | undefined;
  const layoutOf = (
    state: ColumnsState<TRow> = columnsState,
    columns: readonly NormalizedColumn<TRow>[] = normalized,
  ): ColumnLayoutState<TRow> => {
    // An `"auto"` width is known later than the state that asks for it.
    const epoch = ctx.autoWidth?.epoch();
    if (known?.[0] !== state || known[1] !== columns || known[2] !== epoch || known[4] !== forced) {
      const defaults = { defaultWidth: DEFAULT_COLUMN_WIDTH, auto: ctx.autoWidth?.width, forced };
      known = [state, columns, epoch, computeColumnLayout(columns, state, defaults), forced];
    }
    return known[3];
  };

  const validateVisible = (
    state: ColumnsState<TRow>,
    columns: readonly NormalizedColumn<TRow>[] = normalized,
  ): AdapterResult<void> => {
    if (visibleColumnCount(layoutOf(state, columns)) > 0) return ok(undefined);
    return err(gridError("validation", "At least one column must remain visible."));
  };

  const rerenderColumnLayout = (): void => {
    store.update((s) => ({ ...s, columnLayout: layoutOf() }));
  };

  const notDestroyed = (): AdapterResult<void> | undefined =>
    deps.isDestroyed() ? err(gridError("lifecycle", "Grid has been destroyed.")) : undefined;

  const emitChange = (previous: ColumnsState<TRow>, origin: ColumnsChangeOrigin): void => {
    const next = columnsState;
    if (!ctx.events.columnsChange.hasSubscribers()) return;
    for (const [kind, before, after] of [
      ["order", positions(previous.order), positions(next.order)],
      ["width", previous.widths, next.widths],
      ["hidden", flags(previous.hidden), flags(next.hidden)],
      ["pinned", previous.pinned, next.pinned],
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
      const visible = validateVisible(next);
      if (!visible.ok) return visible;
    }
    columnsState = next;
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
      ...(refs !== undefined ? { stateRefs: refs } : {}),
    });

  const commit = (next: readonly NormalizedColumn<TRow>[]): void => {
    normalized = next;
    normalizedById = indexColumns(next);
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

  return ok({
    api: {
      getCellValue(rowId, columnId) {
        const row = deps.row(rowId);
        return row ? value(row, columnId) : undefined;
      },
      getFormattedCellValue(rowId, columnId) {
        const row = deps.row(rowId);
        return row ? format(row, columnId) : "";
      },
      setColumnOverlays(newOverlays) {
        const guard = notDestroyed();
        if (guard) return guard;
        const result = normalizeFor(ctx.schema(), deps.stateRefs(), newOverlays);
        if (!result.ok) return err(result.error);
        commit(result.value);
        overlays = newOverlays;
        rerenderColumnLayout();
        return ok(undefined);
      },
      setColumnOrder: (order) => writeColumns({ order: [...order] }, "user"),
      setColumnWidth: (columnId, width) =>
        writeColumns({ widths: { ...columnsState.widths, [columnId]: width } }, "user"),
      setColumnVisibility(columnId, visible) {
        if (!visible && forced.includes(columnId))
          return err(gridError("validation", "Shown while items are created."));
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
      _setDrafts(drafts) {
        forced = drafts?.forcedVisibleColumns ?? [];
        store.update((s) => ({ ...s, drafts, columnLayout: layoutOf() }));
      },
      setMessages(next) {
        const guard = notDestroyed();
        if (guard) return guard;
        messages = next;
        // ADR-0012: silently update the snapshot (so newly-mounted cells + getSnapshot() readers
        // see the new messages) WITHOUT firing grid listeners, then re-format mounted cells via
        // the imperative cell/row channel fan-out — no GridView/RowPool React re-render.
        store.mutate((s) => {
          s.messages = next;
        });
        store.notifyAllCells();
        store.notifyAllRows();
        return ok(undefined);
      },
      setLocale(next) {
        const guard = notDestroyed();
        if (guard) return guard;
        if (next.length === 0) {
          return err(gridError("validation", "Locale must be a non-empty BCP-47 string."));
        }
        locale = next;
        // Per-grid cache (T-FD-12): another grid's formatters are untouched.
        formatters.clear();
        // ADR-0012: silently update the snapshot (newly-mounted cells + getSnapshot() readers see
        // the new locale) WITHOUT firing grid listeners; mounted cells re-format via the
        // imperative cell/row channel fan-out — no GridView/RowPool React re-render.
        store.mutate((s) => {
          s.locale = next;
        });
        store.notifyAllCells();
        store.notifyAllRows();
        return ok(undefined);
      },
    },
    columns: () => normalized,
    byId: (id) => normalizedById.get(id),
    columnsState: () => columnsState,
    setColumnsState(next) {
      const visible = validateVisible(next);
      if (!visible.ok) return visible;
      columnsState = next;
      return ok(undefined);
    },
    emitChange,
    value,
    format,
    formatters,
    locale: () => locale,
    messages: () => messages,
    layout: layoutOf,
    visibleColumns(state = columnsState) {
      const layout = layoutOf(state);
      return [...layout.visibleStart, ...layout.visibleMain, ...layout.visibleEnd];
    },
    validateVisible,
    defaultState: () => defaultColumnsState(normalized),
    knownIds: () => new Set(normalized.map((c) => c.id)),
    normalizeFor: (schema, refs) => normalizeFor(schema, refs),
    commit,
  });
};
