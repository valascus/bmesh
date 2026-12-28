/**
 * What the column chooser, the column menu and the "+" of a header know and do (master plan §8.19,
 * R-PRO-25 to R-PRO-27). No React and no DOM, except `focusColumnHeader`. An import of its own: a
 * grid without these parts does not bundle it.
 *
 * Every act is one write with origin `user`, so a linked table gets one change. None of them asks
 * the adapter for anything; core asks once when a computed column that nothing used is shown.
 */
import {
  err,
  gridError,
  ok,
  type AdapterResult,
  type ColumnLayoutState,
  type GridApi,
  type GridState,
  type NormalizedColumn,
} from "@bmesh/core";
import { formatShellMessage, type ShellMessageKey } from "@bmesh/core/internal";
import {
  columnHeaderOf,
  columnOrderOf,
  columnTypeOf,
  visibleColumnsOf,
} from "../columns/column-facts";
import { effectiveLayout, getMoneyFloor } from "../columns/money-floor";
import { mainPrefixOf } from "../components/horizontal-window";
import { cssEscape } from "../interactions/css-escape";
import { placeColumn } from "./reorder";
import { maxColumnWidth, minColumnWidth } from "./resize";

export type ColumnZone = "start" | "main" | "end";
type ColumnsState = GridState<unknown>["columns"];

/** A column as the user knows it. System columns (checkboxes, actions, markers) have no entry. */
export interface ColumnEntry {
  readonly id: string;
  readonly label: string;
  /** Where it is pinned; for a hidden column, where it would be. */
  readonly zone: ColumnZone;
  readonly visible: boolean;
  /**
   * It is visible and cannot be hidden: `lockVisible`, or the last visible column. False while it is
   * hidden (by the initial state or a view): it can be shown.
   */
  readonly alwaysShown: boolean;
  /**
   * It shows, and cannot be hidden, because the items that are being created need it (`@bmesh/editing`).
   * Then `alwaysShown` is true as well.
   */
  readonly shownForItems: boolean;
  /** The column definition pins it, so it cannot be unpinned. */
  readonly pinnedByDefinition: boolean;
}

interface ColumnFacts {
  readonly entries: readonly ColumnEntry[];
  /**
   * Every column id in the order of the state: system columns too, and columns that the adapter lacks
   * for now, so that they keep their places.
   */
  readonly order: readonly string[];
  readonly state: ColumnsState;
}

const ZONES: readonly ColumnZone[] = ["start", "main", "end"];

const wordsOf = <TRow>(api: GridApi<TRow>, key: ShellMessageKey, label = ""): string => {
  const { messages, locale = "en-US" } = api.getSnapshot();
  return formatShellMessage(messages, key, locale, { label });
};

/** A refusal in the words of the grid's messages: the chooser and the menu say it. */
export const refusal = <TRow>(
  api: GridApi<TRow>,
  key: ShellMessageKey,
  label?: string,
): AdapterResult<never> => err(gridError("validation", wordsOf(api, key, label)));

/** Checkboxes, actions and markers: never in a chooser or a menu, and never moved. */
export const isSystemColumn = <TRow>(column: NormalizedColumn<TRow>): boolean =>
  (column.kind === "schema" && column.column.system === true) ||
  ["actions", "selection"].includes(columnTypeOf(column));

const pinOfDefinition = <TRow>(column: NormalizedColumn<TRow>): "start" | "end" | undefined =>
  column.overlay?.pinned ?? (column.kind === "schema" ? column.column.pinned : undefined);

const readFacts = <TRow>(api: GridApi<TRow>): ColumnFacts => {
  const state = api.getState().columns;
  const columns = new Map(api.getNormalizedColumns().map((column) => [column.id, column] as const));
  const order = columnOrderOf(api);
  const own = order.flatMap((id) => {
    const column = columns.get(id);
    return column === undefined || isSystemColumn(column) ? [] : [column];
  });
  const hidden = new Set(state.hidden);
  const needed = api.getSnapshot().drafts?.forcedVisibleColumns ?? [];
  const visibleCount = own.filter(({ id }) => !hidden.has(id)).length;
  const entries = own.map((column): ColumnEntry => {
    const shownForItems = needed.includes(column.id);
    const visible = shownForItems || !hidden.has(column.id);
    const pin = pinOfDefinition(column);
    return {
      id: column.id,
      label: columnHeaderOf(column),
      zone: state.pinned[column.id] ?? pin ?? "main",
      visible,
      alwaysShown:
        visible &&
        (shownForItems ||
          visibleCount === 1 ||
          (column.kind === "schema" && column.column.lockVisible === true)),
      shownForItems,
      pinnedByDefinition: pin !== undefined,
    };
  });
  return {
    entries: ZONES.flatMap((zone) => entries.filter((entry) => entry.zone === zone)),
    order,
    state,
  };
};

/** A layout is made anew whenever the columns change, and only then. */
const factsByLayout = new WeakMap<object, ColumnFacts>();

export const columnFacts = <TRow>(
  api: GridApi<TRow>,
  layout: ColumnLayoutState<TRow> = api.getSnapshot().columnLayout,
): ColumnFacts => {
  let facts = factsByLayout.get(layout);
  if (facts === undefined) factsByLayout.set(layout, (facts = readFacts(api)));
  return facts;
};

/**
 * The columns in the order of the screen: pinned to the start, not pinned, pinned to the end. A
 * hidden column stands where it would appear.
 */
export const listColumns = <TRow>(api: GridApi<TRow>): readonly ColumnEntry[] =>
  columnFacts(api).entries;

/** The words beside the checkbox of a column that cannot be hidden. */
export const whyShown = ({ shownForItems }: Pick<ColumnEntry, "shownForItems">) =>
  shownForItems ? "bmesh.columns.shownForItems" : "bmesh.columns.alwaysShown";

/** Shows or hides a column. The focused cell moves to a neighbour; the DOM focus stays. */
export const showColumn = <TRow>(
  api: GridApi<TRow>,
  columnId: string,
  visible: boolean,
): AdapterResult<void> => {
  const visibleEntries = listColumns(api).filter((entry) => entry.visible);
  const at = visibleEntries.findIndex((entry) => entry.id === columnId);
  if (visible === at >= 0) return ok(undefined);
  const entry = visibleEntries[at];
  if (entry?.alwaysShown) {
    // "Name (always shown)", as the chooser has it beside the checkbox.
    const words = `${entry.label} ${wordsOf(api, whyShown(entry))}`;
    return err(gridError("validation", words));
  }
  const focused = api.getSnapshot().focusedCell;
  const result = api.setColumnVisibility(columnId, visible);
  const neighbour = visibleEntries[at + 1] ?? visibleEntries[at - 1];
  if (result.ok && !visible && focused?.columnId === columnId && neighbour) {
    api.focusCell(focused.rowId, neighbour.id, true);
  }
  return result;
};

/** Moves a column next to another one of its zone. Hidden columns keep their places. */
export const moveColumnTo = <TRow>(
  api: GridApi<TRow>,
  columnId: string,
  targetId: string,
  placement: "before" | "after",
): AdapterResult<void> => {
  const { entries, order } = columnFacts(api);
  const zoneOf = (id: string) => entries.find((entry) => entry.id === id)?.zone;
  if (zoneOf(columnId) === undefined || zoneOf(columnId) !== zoneOf(targetId)) {
    return refusal(api, "bmesh.columns.otherZone");
  }
  if (columnId === targetId) return ok(undefined);
  const next = placeColumn(order, columnId, targetId, placement);
  return next.every((id, index) => id === order[index]) ? ok(undefined) : api.setColumnOrder(next);
};

/** The column that a step passes; undefined at the end of the zone. */
const passedBy = (
  entries: readonly ColumnEntry[],
  columnId: string,
  step: -1 | 1,
  among: "all" | "visible",
): ColumnEntry | undefined => {
  const own = entries.find((entry) => entry.id === columnId);
  const zone = entries.filter(
    (entry) =>
      entry.zone === own?.zone && (among === "all" || entry.visible || entry.id === columnId),
  );
  return own && zone[zone.indexOf(own) + step];
};

/** Whether `moveColumn` has somewhere to go. */
export const canMoveColumn = <TRow>(
  api: GridApi<TRow>,
  columnId: string,
  step: -1 | 1,
  among: "all" | "visible" = "visible",
): boolean => passedBy(listColumns(api), columnId, step, among) !== undefined;

/**
 * Moves a column one place towards the start (-1) or the end (1) of its zone: past the next column
 * on screen, or with `"all"` past the next one of the list, hidden or not.
 */
export const moveColumn = <TRow>(
  api: GridApi<TRow>,
  columnId: string,
  step: -1 | 1,
  among: "all" | "visible" = "visible",
): AdapterResult<void> => {
  const passed = passedBy(listColumns(api), columnId, step, among);
  if (passed === undefined) return ok(undefined);
  return moveColumnTo(api, columnId, passed.id, step < 0 ? "before" : "after");
};

/**
 * Shows a hidden column right after another one, in the zone of that one, as one change. A column
 * that its definition pins elsewhere appears at its own edge.
 */
export const insertColumnAfter = <TRow>(
  api: GridApi<TRow>,
  afterId: string,
  hiddenId: string,
): AdapterResult<void> => {
  const { entries, order, state } = columnFacts(api);
  const after = entries.find((entry) => entry.id === afterId);
  const added = entries.find((entry) => entry.id === hiddenId);
  if (!after || !added || added.visible) {
    return refusal(api, "bmesh.columns.notHidden", added?.label ?? hiddenId);
  }
  const { [hiddenId]: _pin, ...pinned } = state.pinned;
  if (after.zone !== "main") pinned[hiddenId] = after.zone;
  return api.applyColumnState(
    {
      order: placeColumn(order, hiddenId, afterId, "after"),
      hidden: state.hidden.filter((id) => id !== hiddenId),
      pinned,
    },
    { origin: "user" },
  );
};

export interface ColumnWidthOptions {
  /** Default 40 px. The widest loaded amount of an amount column is a limit too. */
  readonly min?: number;
  /** Default 1,000 px. */
  readonly max?: number;
  /** Default 20 px. */
  readonly step?: number;
}

export interface ColumnWidthFacts {
  /** The width on screen. */
  readonly width: number;
  /** What `resizeColumn` would set; the width itself at the limit. */
  readonly narrower: number;
  readonly wider: number;
}

export const columnWidthFacts = <TRow>(
  api: GridApi<TRow>,
  columnId: string,
  { min = minColumnWidth, max = maxColumnWidth, step = 20 }: ColumnWidthOptions = {},
): ColumnWidthFacts => {
  const width = Math.round(effectiveLayout(api, api.getSnapshot()).widths[columnId] ?? 0);
  const least = Math.max(min, getMoneyFloor(api, columnId) ?? 0);
  return {
    width,
    narrower: Math.min(width, Math.max(least, width - step)),
    wider: Math.max(width, Math.min(max, width + step)),
  };
};

/** One step narrower (-1) or wider (1), within the limits. */
export const resizeColumn = <TRow>(
  api: GridApi<TRow>,
  columnId: string,
  direction: -1 | 1,
  options?: ColumnWidthOptions,
): AdapterResult<void> => {
  const { width, narrower, wider } = columnWidthFacts(api, columnId, options);
  const next = direction < 0 ? narrower : wider;
  return next === width ? ok(undefined) : api.setColumnWidth(columnId, next);
};

/** The columns that `resetColumns` goes back to: the grid's defaults, with the app's own on top. */
export type ColumnDefaults = Partial<ColumnsState>;

const defaultsOf = <TRow>(api: GridApi<TRow>, defaults: ColumnDefaults): ColumnsState => ({
  ...api.getDefaultState().columns,
  ...defaults,
});

const sameRecord = (a: Readonly<Record<string, unknown>>, b: Readonly<Record<string, unknown>>) =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].every((key) => a[key] === b[key]);

/** Whether the columns differ from the defaults: their order, visibility, pins or widths. */
export const areColumnsChanged = <TRow>(
  api: GridApi<TRow>,
  { state, order }: ColumnFacts,
  defaults: ColumnDefaults = {},
): boolean => {
  const first = defaultsOf(api, defaults);
  // A column that the adapter lacks is on no screen: its place is no change that one can see.
  const known = new Set(api.getNormalizedColumns().map(({ id }) => id));
  const now = order.filter((id) => known.has(id));
  const firstOrder = [...new Set([...first.order, ...now])].filter((id) => known.has(id));
  return (
    now.some((id, index) => id !== firstOrder[index]) ||
    state.hidden.length !== first.hidden.length ||
    state.hidden.some((id) => !first.hidden.includes(id)) ||
    !sameRecord(state.pinned, first.pinned) ||
    !sameRecord(state.widths, first.widths)
  );
};

/** Order, visibility, pins and widths as they were at first, as one change. */
export const resetColumns = <TRow>(
  api: GridApi<TRow>,
  defaults: ColumnDefaults = {},
): AdapterResult<void> => api.applyColumnState(defaultsOf(api, defaults), { origin: "user" });

/** How many frames a header cell may take to appear after its column moved. */
const FRAMES = 30;

/**
 * Focuses the header cell of a column once it is drawn, and scrolls it in: a menu that hid, moved
 * or pinned its own column has no trigger to go back to. Stops when the user focuses something else.
 */
export const focusColumnHeader = <TRow>(
  api: GridApi<TRow>,
  root: Element | null | undefined,
  columnId: string,
): void => {
  if (!root) return;
  const { ownerDocument: document } = root;
  const before = document.activeElement;
  let frames = FRAMES;
  const retry = (): void => {
    if ((frames -= 1) > 0) requestAnimationFrame(attempt);
  };
  const attempt = (): void => {
    const { activeElement } = document;
    // A menu that is closing holds the focus until it is gone.
    if (activeElement?.closest('[role="menu"]')) {
      retry();
      return;
    }
    if (activeElement !== before && activeElement !== document.body) return;
    const scroller = root.querySelector<HTMLElement>(".bmesh-viewport");
    const layout = effectiveLayout(api, api.getSnapshot());
    const at = mainPrefixOf(layout).offsets[columnId];
    if (scroller && at !== undefined) {
      const widthOf = (columns: readonly NormalizedColumn<TRow>[]) =>
        columns.reduce((sum, { id }) => sum + (layout.widths[id] ?? 0), 0);
      const room = scroller.clientWidth - widthOf(layout.visibleStart) - widthOf(layout.visibleEnd);
      const left = Math.abs(scroller.scrollLeft);
      const end = at + (layout.widths[columnId] ?? 0);
      const next = at < left ? at : end > left + room ? Math.min(at, end - room) : left;
      if (room > 0 && next !== left) {
        scroller.scrollLeft = getComputedStyle(scroller).direction === "rtl" ? -next : next;
      }
    }
    const cell = root.querySelector<HTMLElement>(
      `[role="columnheader"][data-bmesh-column-id="${cssEscape(columnId)}"]`,
    );
    if (cell) cell.focus({ preventScroll: true });
    else retry();
  };
  requestAnimationFrame(attempt);
};

/** The visible column that takes the place of one that is about to be hidden. */
export const neighbourOf = <TRow>(api: GridApi<TRow>, columnId: string): string | undefined => {
  const ids = visibleColumnsOf(api.getSnapshot().columnLayout)
    .filter((column) => !isSystemColumn(column))
    .map(({ id }) => id);
  const at = ids.indexOf(columnId);
  return ids[at + 1] ?? ids[at - 1];
};
