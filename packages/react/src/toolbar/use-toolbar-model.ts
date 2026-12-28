/**
 * A toolbar without its looks (master plan R-PRO-50, D-14): what there is to show, as data, and the
 * acts. The parts of base-ui and an app's own design system share it. An import of its own.
 */
import { useState, useSyncExternalStore } from "react";
import {
  densityOf,
  exportFormatsOf,
  isGroupable,
  type AdapterResult,
  type ExportDataOptions,
  type ExportDataResult,
  type ExportFormat,
  type Field,
  type FilterSlotName,
  type GridApi,
  type LookValue,
  type NormalizedColumn,
} from "@bmesh/core";
import {
  clearAllSorts,
  clearColumnSort,
  groupColumn,
  setColumnSortDirection,
  ungroupColumn,
} from "../column-ui/column-actions";
import { refusal } from "../column-ui/column-model";
import { columnHeaderOf, fieldOf, visibleColumnsOf } from "../columns/column-facts";
import { formatChipLabel } from "../filtering/format-chip-label";
import { shallowEqual, useGridSelector, useSnapshotSelector } from "../hooks/use-grid-selector";
import { readMessage } from "../i18n/read-message";
import { useShellMessages } from "../i18n/use-grid-messages";
import { formatContextOf } from "../rendering/format-context";
import { internalOf } from "../internal-api";

export interface ToolbarFilter {
  readonly columnId: string;
  /** "Status Equals open". */
  readonly label: string;
  clear(): AdapterResult<void>;
}

/** One filter that the toolbar counts: of a column, a slot of the app, or the app's `setFilter`. */
export interface ToolbarFilterItem {
  /** Unique in the list. */
  readonly id: string;
  readonly label: string;
  clear(): AdapterResult<void>;
}

export interface ToolbarSortColumn {
  readonly columnId: string;
  readonly label: string;
  readonly direction: "asc" | "desc";
  /** 1-based: the first one sorts first. */
  readonly position: number;
}

export interface ToolbarModelOptions {
  /** The words for a filter slot of the app. Default: its name, without `quick:`. */
  readonly slotLabel?: (slot: string) => string;
}

export interface ToolbarGroupColumn {
  readonly columnId: string;
  readonly label: string;
}

export interface ToolbarModel<TRow> {
  readonly filters: {
    /** Everything that is counted, with its words and a way to take it away. */
    readonly items: readonly ToolbarFilterItem[];
    /** One for each column filter. */
    readonly columns: readonly ToolbarFilter[];
    /** The names of the filter slots that the app filled, without its `scope`. */
    readonly slots: readonly string[];
    /** Whether the app's `setFilter` is in force. */
    readonly hasUserFilter: boolean;
    /** How many `items` there are. */
    readonly count: number;
    /** Any filter, or a search: "Clear filters" is of use. */
    readonly isActive: boolean;
    /** Every filter and the search, in one request. The app's `scope` stays. */
    clearAll(): void;
  };
  readonly sorting: {
    /** What sorts the rows, first one first, also by columns that are hidden. */
    readonly levels: readonly ToolbarSortColumn[];
    setDirection(columnId: string, direction: "asc" | "desc"): AdapterResult<void>;
    remove(columnId: string): AdapterResult<void>;
    clear(): AdapterResult<void>;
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
    /** The adapter declares `search`, or a `contains` filter: without either `set` returns an error. */
    readonly isAvailable: boolean;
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
    /** What needs no `buildContent`: the formats of the server, and `csv` with `blockExport()`. */
    readonly formats: readonly ExportFormat[];
    readonly isPending: boolean;
    /**
     * `api.exportData`, one at a time. The app saves the file, e.g. with `downloadBlob`; a queued job of
     * the server has none yet.
     */
    run(options: ExportDataOptions<TRow>): Promise<AdapterResult<ExportDataResult>>;
  };
}

/** The grids that write a file now: one at a time, whoever asks. */
const exporting = new WeakSet<object>();

const slotName = (slot: string): string => slot.replace(/^quick:/, "");

/**
 * Renders again when a filter, the search, the sort, the groups, the columns or the look change, never
 * with the rows.
 */
export const useToolbarModel = <TRow>(
  api: GridApi<TRow>,
  { slotLabel = slotName }: ToolbarModelOptions = {},
): ToolbarModel<TRow> => {
  const format = useShellMessages(api);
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
    ({ sort, groupBy, filterSlots, effectiveFilter }) => ({
      sort,
      groupBy,
      filterSlots,
      effectiveFilter,
    }),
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
  const capabilities = useSyncExternalStore(
    api.subscribe,
    api.getCapabilities,
    api.getCapabilities,
  );
  const { grouping } = capabilities;
  const exportFormats = exportFormatsOf(api, capabilities);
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

  const columnOf = (columnId: string) =>
    api.getNormalizedColumns().find(({ id }) => id === columnId);
  /** The field of a level in the list; a level whose column is gone is listed by its field. */
  const levelField = (columnId: string): Field<TRow> => {
    const column = columnOf(columnId);
    return ((column && fieldOf(column)) ?? columnId) as Field<TRow>;
  };
  const clearSlot = (slot: string): AdapterResult<void> =>
    api.setFilterSlot(slot as FilterSlotName, undefined);
  /** A sort can name the column instead of its field. */
  const sortFieldOf = (columnId: string): Field<TRow> =>
    api.getState().sort?.find(({ field }) => field === columnId)?.field ??
    internalOf(api)._sortField(columnId) ??
    levelField(columnId);
  const acts = {
    clearAll: () => {
      setDraft(undefined);
      api.clearAllColumnFilters();
      api.setFilter();
      for (const name of Object.keys(api.getFilterSlots())) {
        if (name !== "scope") clearSlot(name);
      }
      api.setSearch("");
      api.flushQuery();
    },
    setDirection: (columnId: string, direction: "asc" | "desc") =>
      setColumnSortDirection(api, sortFieldOf(columnId), direction),
    removeSort: (columnId: string) => clearColumnSort(api, sortFieldOf(columnId)),
    clearSort: () => clearAllSorts(api),
    add: (columnId: string): AdapterResult<void> => {
      const column = columnOf(columnId);
      const field = column && fieldOf(column);
      return field === undefined
        ? refusal(api, "toolbar.cannotGroup", column ? columnHeaderOf(column) : columnId)
        : groupColumn(api, field as Field<TRow>);
    },
    remove: (columnId: string) => ungroupColumn(api, levelField(columnId)),
    clear: () => api.setGroupBy(undefined),
    search: (text: string) => {
      const result = api.setSearch(text);
      if (result.ok) setDraft({ text, searched: api.getSearch()?.text ?? "" });
      return result;
    },
    commit: () => api.flushQuery(),
    setRowHeight: (rowHeight: number) => host.setDensity({ rowHeight }),
    setLook: (patch: Partial<LookValue>) => host.setLook(patch),
    run: async (options: ExportDataOptions<TRow>): Promise<AdapterResult<ExportDataResult>> => {
      if (exporting.has(api)) return refusal(api, "toolbar.exportRunning");
      exporting.add(api);
      setPending(true);
      return api.exportData(options).finally(() => {
        exporting.delete(api);
        setPending(false);
      });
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
  const items: readonly ToolbarFilterItem[] = [
    ...filters.map(({ columnId, label, clear }) => ({ id: `column:${columnId}`, label, clear })),
    ...slots.map((slot) => ({
      id: `slot:${slot}`,
      label: slotLabel(slot),
      clear: () => clearSlot(slot),
    })),
    ...(hasUserFilter
      ? [{ id: "user", label: format("toolbar.pageFilter"), clear: () => api.setFilter() }]
      : []),
  ];

  const named = (column: NormalizedColumn<TRow>): ToolbarGroupColumn => ({
    columnId: column.id,
    label: columnHeaderOf(column),
  });
  const byField = (field: string): ToolbarGroupColumn => {
    const column =
      columns.find((candidate) => fieldOf(candidate) === field) ??
      columns.find(({ id }) => internalOf(api)._sortField(id) === field) ??
      columns.find(({ id }) => id === field);
    return column ? named(column) : { columnId: field, label: field };
  };
  const levels = query.groupBy.map(({ field }) => byField(field));
  const sorted = query.sort.map(({ field, direction }, index) => ({
    ...byField(field),
    direction,
    position: index + 1,
  }));
  const hasRoom = grouping.enabled && levels.length < (grouping.maxDepth ?? Infinity);
  const available = hasRoom
    ? columns
        // Another column of a field that groups already would change nothing.
        .filter(
          (column) =>
            column.kind === "schema" &&
            isGroupable(column.column) &&
            !query.groupBy.some(({ field }) => field === fieldOf(column)),
        )
        .map(named)
    : [];

  return {
    filters: {
      items,
      columns: filters,
      slots,
      hasUserFilter,
      count: items.length,
      isActive: items.length > 0 || searched !== "",
      clearAll: acts.clearAll,
    },
    sorting: {
      levels: sorted,
      setDirection: acts.setDirection,
      remove: acts.removeSort,
      clear: acts.clearSort,
    },
    grouping: { levels, available, add: acts.add, remove: acts.remove, clear: acts.clear },
    search: {
      text: draft?.searched === searched ? draft.text : searched,
      isAvailable:
        capabilities.search !== undefined ||
        (capabilities.filtering.enabled && capabilities.filtering.operators.includes("contains")),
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
