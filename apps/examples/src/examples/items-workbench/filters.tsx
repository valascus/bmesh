import { useId, useState, useSyncExternalStore } from "react";
import type { ColumnFilterModel, ColumnFiltersState, GridApi } from "@bmesh/core";
import { formatDay, schemaOf, STATUS, STATUSES } from "./columns";
import type { Item, ItemStatus, PaneKind } from "./data";
import { Popup } from "./popup";

const NO_FILTERS: ColumnFiltersState = {};

/** The filters of the columns, as the grid has them. */
export const useColumnFilters = (api: GridApi<Item>): ColumnFiltersState =>
  useSyncExternalStore(api.subscribe, () => api.getSnapshot().columnFilters ?? NO_FILTERS);

const boundsOf = (model: ColumnFilterModel | undefined): readonly [string, string] => {
  if (model?.op === "between") return [String(model.value[0]), String(model.value[1])];
  if (model?.op === "gte") return [String(model.value), ""];
  if (model?.op === "lte") return ["", String(model.value)];
  return ["", ""];
};
/** Inclusive at both ends, and open where nothing was typed. */
const rangeOf = (from: string, to: string): ColumnFilterModel | null => {
  if (from !== "" && to !== "") return { op: "between", value: [from, to] };
  if (from !== "") return { op: "gte", value: from };
  return to === "" ? null : { op: "lte", value: to };
};

/** What a chip says, in the words of this product. */
export const describeFilter = (
  header: string,
  model: ColumnFilterModel,
  type: string | undefined,
): string => {
  if (model.op === "contains") return `${header} contains “${String(model.value)}”`;
  if (model.op === "in") {
    return `${header}: ${model.values.map((v) => STATUS[v as ItemStatus]?.label ?? String(v)).join(", ")}`;
  }
  const show = type === "date" ? formatDay : String;
  const [from, to] = boundsOf(model);
  const parts = [from && `from ${show(from)}`, to && `to ${show(to)}`].filter(Boolean);
  return `${header}: ${parts.join(" ")}`;
};

/** The statuses, one click away. It writes the filter of the Status column. */
export const StatusFilter = ({ api }: { api: GridApi<Item> }) => {
  const { status } = useColumnFilters(api);
  const ticked: readonly unknown[] = status?.op === "in" ? status.values : [];
  return (
    <Popup label={ticked.length > 0 ? `Status: ${ticked.length}` : "Status"} title="Status">
      {() => (
        <ul role="list">
          {STATUSES.map((value) => (
            <li key={value}>
              <label>
                <input
                  type="checkbox"
                  checked={ticked.includes(value)}
                  onChange={(event) =>
                    api.setColumnFilter("status", {
                      op: "in",
                      values: event.currentTarget.checked
                        ? STATUSES.filter((s) => s === value || ticked.includes(s))
                        : STATUSES.filter((s) => s !== value && ticked.includes(s)),
                    })
                  }
                />{" "}
                {STATUS[value].label}
              </label>
            </li>
          ))}
        </ul>
      )}
    </Popup>
  );
};

interface EditorProps {
  api: GridApi<Item>;
  columnId: string;
  header: string;
  model: ColumnFilterModel | undefined;
}

const TextEditor = ({ api, columnId, header, model }: EditorProps) => {
  const [text, setText] = useState(model?.op === "contains" ? String(model.value) : "");
  return (
    <input
      type="text"
      aria-label={`${header} contains`}
      placeholder="Contains"
      value={text}
      onChange={(event) => {
        const value = event.currentTarget.value;
        setText(value);
        api.setColumnFilter(
          columnId,
          value.trim() === "" ? null : { op: "contains", value: value.trim() },
          { debounce: true },
        );
      }}
    />
  );
};

const RangeEditor = ({
  api,
  columnId,
  header,
  model,
  type,
}: EditorProps & { type: "date" | "number" }) => {
  const [[from, to], setBounds] = useState(() => boundsOf(model));
  const errorId = useId();
  const isTurned =
    from !== "" && to !== "" && (type === "date" ? from > to : Number(from) > Number(to));
  const change = (nextFrom: string, nextTo: string): void => {
    setBounds([nextFrom, nextTo]);
    const turned =
      nextFrom !== "" &&
      nextTo !== "" &&
      (type === "date" ? nextFrom > nextTo : Number(nextFrom) > Number(nextTo));
    // The filter in force stays until the range makes sense.
    if (!turned) api.setColumnFilter(columnId, rangeOf(nextFrom, nextTo), { debounce: true });
  };
  const common = {
    type,
    "aria-invalid": isTurned || undefined,
    "aria-describedby": isTurned ? errorId : undefined,
    ...(type === "number" ? { step: "any" } : {}),
  } as const;
  return (
    <span className="iw-range">
      <input
        {...common}
        aria-label={`${header} from`}
        value={from}
        onChange={(event) => change(event.currentTarget.value, to)}
      />
      <input
        {...common}
        aria-label={`${header} to`}
        value={to}
        onChange={(event) => change(from, event.currentTarget.value)}
      />
      {isTurned ? (
        <small id={errorId} role="alert">
          From must be before To
        </small>
      ) : null}
    </span>
  );
};

/** One editor for each filter, and what else can be filtered. Statuses have a button of their own. */
export const ColumnFilters = ({ api, pane }: { api: GridApi<Item>; pane: PaneKind }) => {
  const filters = useColumnFilters(api);
  const count = Object.keys(filters).filter((id) => id !== "status").length;
  return (
    <Popup label={count > 0 ? `Filters: ${count}` : "Filters"} title="Filters">
      {() => <FilterList api={api} pane={pane} filters={filters} />}
    </Popup>
  );
};

const FilterList = ({
  api,
  pane,
  filters,
}: {
  api: GridApi<Item>;
  pane: PaneKind;
  filters: ColumnFiltersState;
}) => {
  const [added, setAdded] = useState<readonly string[]>([]);
  const columns = schemaOf(pane).filter(({ id }) => id !== "status");
  const shown = columns.filter(({ id }) => filters[id] !== undefined || added.includes(id));
  return (
    <>
      {shown.length === 0 ? <p>No filters. Add one to narrow the list.</p> : null}
      {shown.map(({ id, header = id, type }) => {
        const props = { api, columnId: id, header, model: filters[id] };
        return (
          <fieldset key={id}>
            <legend>{header}</legend>
            {type === "date" ? (
              <RangeEditor {...props} type="date" />
            ) : type === "currency" ? (
              <RangeEditor {...props} type="number" />
            ) : (
              <TextEditor {...props} />
            )}
            <button
              type="button"
              aria-label={`Remove the filter on ${header}`}
              onClick={() => {
                setAdded(added.filter((other) => other !== id));
                api.setColumnFilter(id, null);
              }}
            >
              Remove
            </button>
          </fieldset>
        );
      })}
      <label>
        Add filter{" "}
        <select value="" onChange={(event) => setAdded([...added, event.currentTarget.value])}>
          <option value="" disabled>
            Column
          </option>
          {columns
            .filter((column) => !shown.includes(column))
            .map(({ id, header }) => (
              <option key={id} value={id}>
                {header}
              </option>
            ))}
        </select>
      </label>
    </>
  );
};

/** One chip for each filter, also of columns that are hidden. */
export const FilterChips = ({ api, pane }: { api: GridApi<Item>; pane: PaneKind }) => {
  const filters = Object.entries(useColumnFilters(api));
  if (filters.length === 0) return null;
  return (
    <ul role="list" aria-label="Active filters" className="iw-chips">
      {filters.map(([id, model]) => {
        const column = schemaOf(pane).find((candidate) => candidate.id === id);
        const header = column?.header ?? id;
        return (
          <li key={id}>
            {describeFilter(header, model, column?.type)}
            <button
              type="button"
              aria-label={`Clear filter on ${header}`}
              onClick={() => api.setColumnFilter(id, null)}
            >
              ×
            </button>
          </li>
        );
      })}
    </ul>
  );
};
