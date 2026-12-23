/**
 * A toolbar without its looks (master plan R-PRO-50, D-14): what there is to show, as data, and the
 * acts. The parts of base-ui and an app's own design system share it. An import of its own.
 */
import { useState, useSyncExternalStore } from "react";
import {
  densityOf,
  err,
  gridError,
  type AdapterResult,
  type ExportDataOptions,
  type ExportFormat,
  type ExportResult,
  type Field,
  type FilterSlotName,
  type GridApi,
  type LookValue,
  type NormalizedColumn,
} from "@bmesh/core";
import { groupColumn, ungroupColumn } from "../column-ui/column-actions";
import { isSystemColumn } from "../column-ui/column-model";
import { columnHeaderOf, columnTypeOf, visibleColumnsOf } from "../columns/column-facts";
import { formatChipLabel } from "../filtering/format-chip-label";
import { shallowEqual, useGridSelector, useSnapshotSelector } from "../hooks/use-grid-selector";
import { readMessage } from "../i18n/read-message";
import { formatContextOf } from "../rendering/format-context";

export interface ToolbarFilter {
  readonly columnId: string;
  /** "Status Equals open". */
  readonly label: string;
  clear(): AdapterResult<void>;
}

export interface ToolbarGroupColumn {
  readonly columnId: string;
  readonly label: string;
}

export interface ToolbarModel<TRow> {
  readonly filters: {
    /** One for each column filter. */
    readonly columns: readonly ToolbarFilter[];
    /** The filter slots that the app filled, without its `scope`; the app has the words for them. */
    readonly slots: readonly string[];
    /** Whether the app's `setFilter` is in force. */
    readonly hasUserFilter: boolean;
    /** All of the above. */
    readonly count: number;
    /** Any filter, or a search: "Clear filters" is of use. */
    readonly isActive: boolean;
    /** Every filter and the search, in one request. The app's `scope` stays. */
    clearAll(): void;
  };
  readonly grouping: {
    /** The columns that group the rows, outermost first. */
    readonly levels: readonly ToolbarGroupColumn[];
    /** What can be added; empty when the adapter takes no more levels. */
    readonly available: readonly ToolbarGroupColumn[];
    add(columnId: string): AdapterResult<void>;
    remove(columnId: string): AdapterResult<void>;
    clear(): AdapterResult<void>;
  };
  /** Needs the `querySurface` option; without it `set` returns an error. */
  readonly search: {
    /** What the user typed, as typed. */
    readonly text: string;
    set(text: string): AdapterResult<void>;
    /** Searches now instead of after the debounce, e.g. on Enter. */
    commit(): AdapterResult<void>;
  };
  readonly look: LookValue & {
    readonly rowHeight: number;
    /** The `density` or `look` option of the grid decides: the setters return an error. */
    readonly isDensityControlled: boolean;
    readonly isLookControlled: boolean;
    setRowHeight(rowHeight: number): AdapterResult<void>;
    set(look: Partial<LookValue>): AdapterResult<void>;
  };
  readonly exporting: {
    readonly formats: readonly ExportFormat[];
    readonly isPending: boolean;
    /** `api.exportData`, one at a time. The app saves the file, e.g. with `downloadBlob`. */
    run(options: ExportDataOptions<TRow>): Promise<AdapterResult<ExportResult>>;
  };
}

/** Default of `groupable`: every column with a field that holds no amount and no custom content. */
const canGroupBy = <TRow>(column: NormalizedColumn<TRow>): boolean =>
  column.kind === "schema" &&
  "field" in column.column &&
  !isSystemColumn(column) &&
  (column.column.groupable ?? !["currency", "custom"].includes(columnTypeOf(column)));

const fieldOf = <TRow>(column: NormalizedColumn<TRow>): string | undefined =>
  column.kind === "schema" && "field" in column.column ? column.column.field : undefined;

/** Renders again when a filter, the search, the groups, the columns or the look change, never with the rows. */
export const useToolbarModel = <TRow>(api: GridApi<TRow>): ToolbarModel<TRow> => {
  const shown = useSnapshotSelector(
    api,
    ({ columnFilters, columnLayout, messages, locale }) => ({
      columnFilters,
      columnLayout,
      messages,
      locale,
    }),
    shallowEqual,
  );
  const query = useGridSelector(
    api,
    ({ groupBy, filterSlots, effectiveFilter }) => ({ groupBy, filterSlots, effectiveFilter }),
    shallowEqual,
  );
  const searched = useSyncExternalStore(
    api.subscribe,
    () => api.getSearch()?.text ?? "",
    () => "",
  );
  /** The search is trimmed; the input must not lose the space that the user just typed. */
  const [draft, setDraft] = useState<{ text: string; searched: string } | undefined>(undefined);

  // Read through subscriptions, not from the api in render: what the compiler keeps would get old.
  const { grouping, exportFormats } = useSyncExternalStore(
    api.subscribe,
    api.getCapabilities,
    api.getCapabilities,
  );
  const host = densityOf(api);
  const isDensityControlled = (): boolean => host.isControlled("density");
  const isLookControlled = (): boolean => host.isControlled("look");
  const { subscribeLook, subscribeDensity, getLook, getDensity } = host;
  const look = useSyncExternalStore(subscribeLook, getLook, getLook);
  const density = useSyncExternalStore(subscribeDensity, getDensity, getDensity);
  const densityControlled = useSyncExternalStore(
    subscribeDensity,
    isDensityControlled,
    isDensityControlled,
  );
  const lookControlled = useSyncExternalStore(subscribeLook, isLookControlled, isLookControlled);
  const [isPending, setPending] = useState(false);

  const onField = (
    columnId: string,
    act: (field: Field<TRow>) => AdapterResult<void>,
  ): AdapterResult<void> => {
    const column = api.getNormalizedColumns().find(({ id }) => id === columnId);
    const field = column && fieldOf(column);
    return field === undefined
      ? err(gridError("validation", `Column "${columnId}" has no field to group by.`))
      : act(field as Field<TRow>);
  };
  const acts = {
    clearAll: () => {
      setDraft(undefined);
      api.clearAllColumnFilters();
      api.setFilter();
      for (const name of Object.keys(api.getFilterSlots())) {
        if (name !== "scope") api.setFilterSlot(name as FilterSlotName, undefined);
      }
      api.setSearch("");
      api.flushQuery();
    },
    add: (columnId: string) => onField(columnId, (field) => groupColumn(api, field)),
    remove: (columnId: string) => onField(columnId, (field) => ungroupColumn(api, field)),
    clear: () => api.setGroupBy(undefined),
    search: (text: string) => {
      const result = api.setSearch(text);
      if (result.ok) setDraft({ text, searched: api.getSearch()?.text ?? "" });
      return result;
    },
    commit: () => api.flushQuery(),
    setRowHeight: (rowHeight: number) => host.setDensity({ rowHeight }),
    setLook: (patch: Partial<LookValue>) => host.setLook(patch),
    run: async (options: ExportDataOptions<TRow>): Promise<AdapterResult<ExportResult>> => {
      if (isPending) return err(gridError("validation", "An export is running."));
      setPending(true);
      return api.exportData(options).finally(() => setPending(false));
    },
  };

  const columns = [...visibleColumnsOf(shown.columnLayout), ...shown.columnLayout.hidden];
  const formatContext = formatContextOf(shown, api);
  const filters = Object.entries(shown.columnFilters ?? {}).flatMap(
    ([columnId, model]): ToolbarFilter[] => {
      const column = columns.find(({ id }) => id === columnId);
      if (!column) return [];
      const label = formatChipLabel({
        column,
        model,
        formatContext,
        messages: (key, fallback) => readMessage(shown.messages, key, fallback),
      });
      return [{ columnId, label, clear: () => api.setColumnFilter(columnId, null) }];
    },
  );
  const slots = Object.keys(query.filterSlots).filter((name) => name !== "scope");
  const hasUserFilter = query.effectiveFilter !== undefined;
  const count = filters.length + slots.length + (hasUserFilter ? 1 : 0);

  const named = (column: NormalizedColumn<TRow>): ToolbarGroupColumn => ({
    columnId: column.id,
    label: columnHeaderOf(column),
  });
  const levels = query.groupBy.map(({ field }) => {
    const column = columns.find((candidate) => fieldOf(candidate) === field);
    return column ? named(column) : { columnId: field, label: field };
  });
  const hasRoom = grouping.enabled && levels.length < (grouping.maxDepth ?? Infinity);
  const available = hasRoom
    ? columns
        .filter((column) => canGroupBy(column))
        .map(named)
        .filter(({ columnId }) => !levels.some((level) => level.columnId === columnId))
    : [];

  return {
    filters: {
      columns: filters,
      slots,
      hasUserFilter,
      count,
      isActive: count > 0 || searched !== "",
      clearAll: acts.clearAll,
    },
    grouping: { levels, available, add: acts.add, remove: acts.remove, clear: acts.clear },
    search: {
      text: draft?.searched === searched ? draft.text : searched,
      set: acts.search,
      commit: acts.commit,
    },
    look: {
      ...look,
      rowHeight: density.rowHeight,
      isDensityControlled: densityControlled,
      isLookControlled: lookControlled,
      setRowHeight: acts.setRowHeight,
      set: acts.setLook,
    },
    exporting: { formats: exportFormats, isPending, run: acts.run },
  };
};
