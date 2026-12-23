import type { GridApi, LookValue } from "@bmesh/core";
import { useGridMessages, type ToolbarModel } from "@bmesh/react";
import { useId } from "react";
import { keepFocus } from "./keep-focus";
import { ToolbarPopover } from "./toolbar-popover";

/** The parts share one `useToolbarModel(api)`, so the app composes them in any order (D-14). */
export interface BMeshToolbarPartProps<TRow> {
  api: GridApi<TRow>;
  model: ToolbarModel<TRow>;
}

/** The quick search. Enter searches at once. */
export const BMeshToolbarSearch = <TRow,>({ api, model }: BMeshToolbarPartProps<TRow>) => {
  const format = useGridMessages(api);
  return (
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
  );
};

/** Takes an item of a list away. */
const RemoveButton = ({ name, onRemove }: { name: string; onRemove: () => void }) => (
  <button type="button" aria-label={name} onClick={onRemove}>
    ×
  </button>
);

/** How many filters there are; its dialog takes them away one by one. */
export const BMeshToolbarFilters = <TRow,>({ api, model }: BMeshToolbarPartProps<TRow>) => {
  const format = useGridMessages(api);
  const { filters } = model;
  const label =
    filters.count === 0
      ? format("toolbar.noFilters")
      : format("toolbar.filters", { count: filters.count }, filters.count);
  return (
    <span ref={keepFocus} data-bmesh-toolbar-filters="" style={{ display: "contents" }}>
      <ToolbarPopover api={api} label={label} title={label}>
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
      </ToolbarPopover>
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
  const format = useGridMessages(api);
  const { levels, setDirection, remove } = model.sorting;
  const title = format("toolbar.sort");
  return (
    <ToolbarPopover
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
    </ToolbarPopover>
  );
};

/** The columns that group the rows, and those that can. */
export const BMeshToolbarGroups = <TRow,>({ api, model }: BMeshToolbarPartProps<TRow>) => {
  const format = useGridMessages(api);
  const { levels, available, add, remove } = model.grouping;
  const title = format("toolbar.addGroup");
  return (
    <ToolbarPopover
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
    </ToolbarPopover>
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
  const format = useGridMessages(api);
  const id = useId();
  const { look } = model;
  const title = format("toolbar.customise");
  return (
    <ToolbarPopover api={api} label={title} title={title}>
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
    </ToolbarPopover>
  );
};
