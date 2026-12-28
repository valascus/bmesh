import type { ColumnFilterValue, GridApi, LookValue } from "@bmesh/core";
import { listColumns, useShellMessages, useGridSelector, type ToolbarModel } from "@bmesh/react";
import { useId } from "react";
import { useFocusToGrid } from "./focus-grid";
import { keepFocus } from "./keep-focus";
import { BMeshToolbarPopover } from "./toolbar-popover";

/** The parts share one `useToolbarModel(api)`, so the app composes them in any order (D-14). */
export interface BMeshToolbarPartProps<TRow> {
  api: GridApi<TRow>;
  model: ToolbarModel<TRow>;
}

/** The quick search. Enter searches at once. Not there where the adapter cannot search (INV-23). */
export const BMeshToolbarSearch = <TRow,>({ api, model }: BMeshToolbarPartProps<TRow>) => {
  const format = useShellMessages(api);
  return model.search.isAvailable ? (
    <input
      type="search"
      data-bmesh-toolbar-search=""
      aria-label={format("toolbar.search")}
      placeholder={format("toolbar.search")}
      value={model.search.text}
      onChange={(event) => model.search.set(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.nativeEvent.isComposing) model.search.commit();
      }}
    />
  ) : null;
};

/** Takes an item of a list away. */
const RemoveButton = ({ name, onRemove }: { name: string; onRemove: () => void }) => (
  <button type="button" aria-label={name} onClick={onRemove}>
    ×
  </button>
);

/** "Clear filters" on its own: there while any filter or a search is active. The grid gets the focus. */
export const BMeshToolbarClearFilters = <TRow,>({ api, model }: BMeshToolbarPartProps<TRow>) => {
  const format = useShellMessages(api);
  const ref = useFocusToGrid(api);
  return model.filters.isActive ? (
    <button ref={ref} type="button" data-bmesh-toolbar-clear="" onClick={model.filters.clearAll}>
      {format("toolbar.clear")}
    </button>
  ) : null;
};

/** How many filters there are; its dialog takes them away one by one. */
export const BMeshToolbarFilters = <TRow,>({ api, model }: BMeshToolbarPartProps<TRow>) => {
  const format = useShellMessages(api);
  const { filters } = model;
  const label =
    filters.count === 0
      ? format("toolbar.noFilters")
      : format("toolbar.filters", { count: filters.count }, filters.count);
  return (
    <span ref={keepFocus} data-bmesh-toolbar-filters="" style={{ display: "contents" }}>
      <BMeshToolbarPopover api={api} label={label} title={label}>
        <ul role="list">
          {filters.items.map(({ id, label: name, clear }) => (
            <li key={id}>
              <span>{name}</span>
              <RemoveButton
                name={format("toolbar.removeFilter", { label: name })}
                onRemove={() => clear()}
              />
            </li>
          ))}
        </ul>
      </BMeshToolbarPopover>
      {filters.isActive ? (
        <button type="button" onClick={filters.clearAll}>
          {format("toolbar.clear")}
        </button>
      ) : null}
    </span>
  );
};

/** What sorts the rows, also by hidden columns: turn a sort round, or take it away. */
export const BMeshToolbarSort = <TRow,>({ api, model }: BMeshToolbarPartProps<TRow>) => {
  const format = useShellMessages(api);
  const { levels, setDirection, remove } = model.sorting;
  const title = format("toolbar.sort");
  return (
    <BMeshToolbarPopover
      api={api}
      label={levels.length === 0 ? title : `${title}: ${levels.map((l) => l.label).join(", ")}`}
      title={title}
    >
      <ol role="list">
        {levels.map(({ columnId, label, direction }) => {
          const turned = direction === "asc" ? "desc" : "asc";
          return (
            <li key={columnId}>
              <span>
                {format(direction === "asc" ? "toolbar.sortAsc" : "toolbar.sortDesc", { label })}
              </span>
              <button
                type="button"
                aria-label={format(turned === "asc" ? "toolbar.turnAsc" : "toolbar.turnDesc", {
                  label,
                })}
                onClick={() => setDirection(columnId, turned)}
              >
                {direction === "asc" ? "↑" : "↓"}
              </button>
              <RemoveButton
                name={format("toolbar.removeSort", { label })}
                onRemove={() => remove(columnId)}
              />
            </li>
          );
        })}
      </ol>
      {levels.length === 0 ? <p>{format("toolbar.noSort")}</p> : null}
    </BMeshToolbarPopover>
  );
};

/** The columns that group the rows, and those that can. */
export const BMeshToolbarGroups = <TRow,>({ api, model }: BMeshToolbarPartProps<TRow>) => {
  const format = useShellMessages(api);
  const { levels, available, add, remove } = model.grouping;
  const title = format("toolbar.addGroup");
  return (
    <BMeshToolbarPopover
      api={api}
      label={levels.length === 0 ? title : `${title}: ${levels.map((l) => l.label).join(", ")}`}
      title={title}
    >
      <ul role="list">
        {levels.map(({ columnId, label }) => (
          <li key={columnId}>
            <button type="button" onClick={() => remove(columnId)}>
              {format("toolbar.removeGroup", { label })}
            </button>
          </li>
        ))}
        {available.map(({ columnId, label }) => (
          <li key={columnId}>
            <button type="button" onClick={() => add(columnId)}>
              {format("column.groupBy", { label })}
            </button>
          </li>
        ))}
      </ul>
      {levels.length + available.length === 0 ? <p>{format("toolbar.noGroups")}</p> : null}
    </BMeshToolbarPopover>
  );
};

export interface BMeshToolbarCustomiseProps<TRow> extends BMeshToolbarPartProps<TRow> {
  /** Row heights in px. Default 28, 32 and 40. */
  rowHeights?: Readonly<Record<"compact" | "normal" | "comfortable", number>>;
}

const DEFAULT_ROW_HEIGHTS = { compact: 28, normal: 32, comfortable: 40 } as const;
const LINES: readonly LookValue["lines"][] = ["horizontal", "all", "none"];

/** Row height, bands and lines. What an option of the grid decides cannot be changed here. */
export const BMeshToolbarCustomise = <TRow,>({
  api,
  model,
  rowHeights = DEFAULT_ROW_HEIGHTS,
}: BMeshToolbarCustomiseProps<TRow>) => {
  const format = useShellMessages(api);
  const id = useId();
  const { look } = model;
  const title = format("toolbar.customise");
  return (
    <BMeshToolbarPopover api={api} label={title} title={title}>
      <fieldset disabled={look.isDensityControlled}>
        <legend>{format("toolbar.density")}</legend>
        {(["compact", "normal", "comfortable"] as const).map((name) => (
          <label key={name}>
            <input
              type="radio"
              name={`${id}-density`}
              checked={look.rowHeight === rowHeights[name]}
              onChange={() => look.setRowHeight(rowHeights[name])}
            />
            {format(`toolbar.density.${name}`)}
          </label>
        ))}
      </fieldset>
      <fieldset disabled={look.isLookControlled}>
        <legend>{format("toolbar.lines")}</legend>
        {LINES.map((lines) => (
          <label key={lines}>
            <input
              type="radio"
              name={`${id}-lines`}
              checked={look.lines === lines}
              onChange={() => look.set({ lines })}
            />
            {format(`toolbar.lines.${lines}`)}
          </label>
        ))}
        <label>
          <input
            type="checkbox"
            checked={look.banded}
            onChange={(event) => look.set({ banded: event.currentTarget.checked })}
          />
          {format("toolbar.banded")}
        </label>
      </fieldset>
    </BMeshToolbarPopover>
  );
};

export interface BMeshToolbarColumnFilterProps<TRow> {
  api: GridApi<TRow>;
  columnId: string;
  /** What can be ticked, in this order. */
  values: readonly { readonly value: ColumnFilterValue; readonly label: string }[];
  /** Default: the header of the column. */
  label?: string;
}

/**
 * A chip for the values of one column, such as a status: ticks write its column filter (`in`), so the
 * chips, the Filters part and saved views know it too. "Status: Open", or "Status: 2" for more.
 */
export const BMeshToolbarColumnFilter = <TRow,>({
  api,
  columnId,
  values,
  label = listColumns(api).find(({ id }) => id === columnId)?.label ?? columnId,
}: BMeshToolbarColumnFilterProps<TRow>) => {
  const format = useShellMessages(api);
  const filter = useGridSelector(api, () => api.getState().columnFilters?.[columnId]);
  const chosen: readonly ColumnFilterValue[] =
    filter?.op === "in" ? filter.values : filter?.op === "eq" ? [filter.value] : [];
  const toggle = (value: ColumnFilterValue): void => {
    const all = [...values.map((option) => option.value), ...chosen];
    // In the order of the list; a value that a view brought and the list lacks stays.
    const next = [...new Set(all)].filter((one) => chosen.includes(one) !== (one === value));
    api.setColumnFilter(columnId, next.length === 0 ? null : { op: "in", values: next });
  };
  const [only] = chosen;
  const value =
    chosen.length === 1
      ? (values.find((option) => option.value === only)?.label ?? String(only))
      : chosen.length;
  return (
    <BMeshToolbarPopover
      api={api}
      label={chosen.length === 0 ? label : format("toolbar.columnFilter", { label, value })}
      title={label}
    >
      <fieldset>
        <legend className="bmesh-visually-hidden">{label}</legend>
        {values.map((option) => (
          <label key={String(option.value)}>
            <input
              type="checkbox"
              checked={chosen.includes(option.value)}
              onChange={() => toggle(option.value)}
            />
            {option.label}
          </label>
        ))}
      </fieldset>
    </BMeshToolbarPopover>
  );
};
