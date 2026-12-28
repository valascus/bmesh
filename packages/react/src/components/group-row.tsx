import { memo, useLayoutEffect, useRef } from "react";
import type { CSSProperties, ReactNode } from "react";
import {
  defaultFormatValue,
  encodePathKey,
  type AggregateValue,
  type BMeshMessages,
  type ColumnLayoutState,
  type GroupRow as GroupData,
  type GroupTreeNodeStatus,
  type MessageParams,
  type NormalizedColumn,
  type RenderRow,
} from "@bmesh/core";
import { formatGridMessage, type GridMessageKey, type InternalGridApi } from "@bmesh/core/internal";
import { columnHeaderOf, columnTypeOf } from "../columns/column-facts";
import type { RowElementMap } from "../intent/row-element-map";
import { formatContextOf } from "../rendering/format-context";
import type { BMeshSlots, GroupRowRenderContext } from "../types/bmesh-props";

/** Indent of the label per group level (px). */
const LEVEL_INDENT = 20;

/** `selection-column.tsx` puts the checkbox of the group `name` in here, when the app has that column. */
const checkboxSlot = (name: string) =>
  ({ "data-bmesh-group-checkbox": name, hidden: true }) as const;

/** Where the cells of one column sit in a group row. Shared by every row of a layout. */
interface ColumnPlace {
  readonly id: string;
  /** `aria-colindex`. */
  readonly index: number;
  readonly type: string;
  /** Distance from the row's inline start; `undefined` for a column pinned to the end. */
  readonly start: number | undefined;
  readonly style: CSSProperties;
}

/** Everything group rows share: computed once per column layout, locale, messages and renderer. */
export interface GroupRowEnv<TRow> {
  readonly api: InternalGridApi<TRow>;
  readonly rowMap: RowElementMap | undefined;
  readonly renderGroupRow: BMeshSlots<TRow>["renderGroupRow"] | undefined;
  readonly places: readonly ColumnPlace[];
  readonly placeById: ReadonlyMap<string, ColumnPlace>;
  readonly columnOf: (field: string) => NormalizedColumn<TRow> | undefined;
  readonly headerOf: (field: string) => string;
  readonly labelOf: (group: GroupData<TRow>) => string;
  readonly count: (value: number) => string;
  readonly format: (key: GridMessageKey, params?: MessageParams, count?: number) => string;
}

const numberFormats = new Map<string, Intl.NumberFormat>();
/** One formatter per locale: constructing one costs more than a row. */
const numberFormatOf = (locale: string): Intl.NumberFormat => {
  let numbers = numberFormats.get(locale);
  if (numbers === undefined) numberFormats.set(locale, (numbers = new Intl.NumberFormat(locale)));
  return numbers;
};

const isEmptyKey = (key: unknown): boolean =>
  key === null || key === undefined || key === "" || Number.isNaN(key);

const placesOf = <TRow,>(layout: ColumnLayoutState<TRow>): ColumnPlace[] => {
  const places: ColumnPlace[] = [];
  const add = (
    column: NormalizedColumn<TRow>,
    start: number | undefined,
    style: CSSProperties,
  ): void => {
    places.push({
      id: column.id,
      index: places.length + 1,
      type: columnTypeOf(column),
      start,
      style: { ...style, inlineSize: layout.widths[column.id] ?? 120 },
    });
  };
  const widthOf = (column: NormalizedColumn<TRow>): number => layout.widths[column.id] ?? 120;
  let offset = 0;
  for (const column of layout.visibleStart) {
    // Sticky at its own offset, like the pinned pane of a data row.
    add(column, offset, {
      position: "sticky",
      zIndex: 1,
      insetInlineStart: offset,
      marginInlineStart: offset,
    });
    offset += widthOf(column);
  }
  for (const column of layout.visibleMain) {
    add(column, offset, { position: "absolute", insetInlineStart: offset, blockSize: "100%" });
    offset += widthOf(column);
  }
  let after = layout.visibleEnd.reduce((sum, column) => sum + widthOf(column), 0);
  for (const column of layout.visibleEnd) {
    after -= widthOf(column);
    add(column, undefined, {
      position: "sticky",
      zIndex: 1,
      justifySelf: "end",
      insetInlineEnd: after,
      marginInlineEnd: after,
    });
  }
  return places;
};

export const createGroupRowEnv = <TRow,>(input: {
  api: InternalGridApi<TRow>;
  layout: ColumnLayoutState<TRow>;
  locale?: string | undefined;
  messages?: BMeshMessages | undefined;
  rowMap?: RowElementMap | undefined;
  renderGroupRow?: BMeshSlots<TRow>["renderGroupRow"] | undefined;
}): GroupRowEnv<TRow> => {
  const { api, layout, messages } = input;
  const locale = input.locale ?? "en-US";
  const places = placesOf(layout);
  const columns = new Map<string, NormalizedColumn<TRow> | undefined>();
  const columnOf = (field: string): NormalizedColumn<TRow> | undefined => {
    if (!columns.has(field)) {
      columns.set(
        field,
        api
          .getNormalizedColumns()
          .find(
            (column) =>
              column.kind === "schema" &&
              (column.column as { readonly field?: unknown }).field === field,
          ),
      );
    }
    return columns.get(field);
  };
  const numbers = numberFormatOf(locale);
  const format: GroupRowEnv<TRow>["format"] = (key, params, count) =>
    formatGridMessage(messages, key, locale, params, count);
  const context = formatContextOf({ locale, messages }, api);
  return {
    api,
    rowMap: input.rowMap,
    renderGroupRow: input.renderGroupRow,
    places,
    placeById: new Map(places.map((place) => [place.id, place])),
    columnOf,
    headerOf(field) {
      const column = columnOf(field);
      return column === undefined ? field : columnHeaderOf(column);
    },
    labelOf(group) {
      if (isEmptyKey(group.key)) return format("bmesh.group.empty");
      const column = columnOf(group.field);
      if (column === undefined) return String(group.key);
      try {
        // A group has no row; a `formatValue` that needs one falls back to the plain key.
        const text = defaultFormatValue(
          group.key,
          undefined as TRow,
          column,
          context as Parameters<typeof defaultFormatValue>[3],
        );
        return text === "" ? String(group.key) : text;
      } catch {
        return String(group.key);
      }
    },
    count: (value) => numbers.format(value),
    format,
  };
};

const aggregateText = (value: AggregateValue, unknown: string): string =>
  Array.isArray(value)
    ? value
        .map((own) => `${own.unknown ? unknown : (own.value ?? "")} ${own.dimension ?? ""}`.trim())
        .join(", ")
    : String(value);

export interface GroupRowProps<TRow = unknown> {
  readonly env: GroupRowEnv<TRow>;
  /** Keeps its identity while the group is unchanged, so an unchanged row never re-renders. */
  readonly row: Extract<RenderRow<TRow>, { kind: "group" }>;
  readonly ariaRowIndex: number;
  readonly offset: number;
  readonly height: number;
  readonly status: GroupTreeNodeStatus;
}

interface GroupCell {
  readonly place: ColumnPlace;
  readonly content: ReactNode;
}

const GroupRowImpl = <TRow,>({
  env,
  row,
  ariaRowIndex,
  offset,
  height,
  status,
}: GroupRowProps<TRow>) => {
  // `renderGroupRow` runs during render and may call `columnCells`, which records its cells.
  "use no memo";
  const { api, places, placeById, rowMap, format } = env;
  const { group, expanded, rowId } = row;
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null || rowMap === undefined) return;
    rowMap.set(rowId, element);
    return () => {
      if (rowMap.get(rowId) === element) rowMap.delete(rowId);
    };
  }, [rowMap, rowId]);

  const aggregates = group.aggregations as Readonly<Record<string, AggregateValue>>;
  const rowCount = group.rowCount as number | null;
  const header = env.headerOf(group.field);
  const label = env.labelOf(group);
  const name = `${header} ${label}`;
  const toggle = (): void => void api.toggleGroup(rowId);
  const canExpand = !row.whyClosed;
  // Not `disabled`: it says why. A click does nothing then: `toggleGroup` refuses it.
  const whyClosed = canExpand
    ? undefined
    : ({
        "aria-disabled": true,
        title: `${format("bmesh.group.locked")}. ${row.whyClosed}`,
      } as const);
  const first = places[0];
  let cells: GroupCell[] = [];
  let content: ReactNode;

  if (env.renderGroupRow === undefined) {
    for (const id of Object.keys(aggregates)) {
      const place = placeById.get(id);
      const value = aggregates[id];
      if (place === undefined || place === first || value === null || value === undefined) continue;
      cells.push({
        place,
        content: api._totalText?.(id, value) ?? aggregateText(value, format("totals.unknown")),
      });
    }
    if (cells.length > 1) cells.sort((a, b) => a.place.index - b.place.index);
    content = (
      <>
        <span {...checkboxSlot(name)} />
        <button
          type="button"
          tabIndex={-1}
          className="bmesh-group-toggle"
          data-bmesh-group-toggle=""
          aria-expanded={expanded}
          {...whyClosed}
          aria-label={format(expanded ? "bmesh.group.collapse" : "bmesh.group.expand", {
            label: name,
          })}
          onClick={toggle}
        >
          <span aria-hidden="true">{expanded ? "▾" : "▸"}</span>
          <span className="bmesh-group-label">
            {format("bmesh.group.label", { header, value: label })}
          </span>
        </button>
        {rowCount === null ? null : (
          <span className="bmesh-group-count">
            {format("bmesh.group.itemCount", { count: env.count(rowCount) }, rowCount)}
          </span>
        )}
      </>
    );
  } else {
    const path = group.path.map((part) => ({ field: String(part.field), value: part.key }));
    const context: GroupRowRenderContext<TRow> = {
      path,
      pathKey: encodePathKey(path),
      level: group.level,
      column: env.columnOf(group.field) as NormalizedColumn<TRow>,
      key: group.key,
      label,
      rowCount,
      childCount: group.childCount ?? null,
      aggregates,
      meta: (group as { readonly meta?: unknown }).meta,
      expanded,
      canExpand,
      status,
      toggleExpanded: toggle,
      retry: () => void api.retry(),
      toggleProps: {
        "aria-expanded": expanded,
        ...whyClosed,
        "data-bmesh-group-toggle": "",
        onClick: toggle,
        tabIndex: -1,
      },
      checkboxProps: checkboxSlot(name),
      columnCells(render) {
        // Siblings of the label cell, not its children: they line up with the columns while the
        // label stays in view.
        cells = [];
        for (const place of places) {
          if (place === first) continue;
          const cell = render(place.id, aggregates[place.id]);
          if (cell === null || cell === undefined || cell === false) continue;
          cells.push({ place, content: cell });
        }
        return null;
      },
    };
    content = env.renderGroupRow(context);
  }

  // The label spans every column up to the first one that shows a value.
  const next = cells[0]?.place;
  const span = (next === undefined ? places.length + 1 : next.index) - 1;
  const labelStyle: CSSProperties = {};
  if (next?.start !== undefined) labelStyle.maxInlineSize = next.start;
  if (group.level > 0) {
    labelStyle.paddingInlineStart = `calc(var(--bmesh-cell-padding-inline, 0px) + ${group.level * LEVEL_INDENT}px)`;
  }

  return (
    <div className="bmesh-row-positioner" style={{ height, transform: `translateY(${offset}px)` }}>
      <div
        ref={ref}
        role="row"
        tabIndex={-1}
        aria-rowindex={ariaRowIndex}
        aria-level={group.level + 1}
        aria-expanded={expanded}
        aria-posinset={row.posInSet}
        aria-setsize={row.setSize}
        aria-busy={status === "loading" ? true : undefined}
        data-bmesh-row-id={rowId}
        className="bmesh-row bmesh-group-row"
      >
        <div
          role="gridcell"
          tabIndex={-1}
          aria-colindex={1}
          aria-colspan={Math.max(1, span)}
          className="bmesh-cell bmesh-group-cell"
          data-bmesh-group-cell=""
          data-bmesh-column-id={first?.id}
          style={labelStyle}
        >
          {content}
        </div>
        {cells.map(({ place, content: value }) => (
          <div
            key={place.id}
            role="gridcell"
            tabIndex={-1}
            aria-colindex={place.index}
            className="bmesh-cell bmesh-group-aggregation"
            data-bmesh-column-id={place.id}
            data-bmesh-column-type={place.type}
            style={place.style}
          >
            {value}
          </div>
        ))}
      </div>
    </div>
  );
};

/**
 * A group row (master plan §7.9, R-PRO-23): one label cell spanning the columns, and a cell only for
 * each column that has an aggregate. The label sticks to the inline start while the grid scrolls
 * sideways; the other cells sit at their column's offset.
 */
export const GroupRow = /*#__PURE__*/ memo(
  /*#__PURE__*/ Object.assign(GroupRowImpl, { displayName: "GroupRow" }),
) as typeof GroupRowImpl;
