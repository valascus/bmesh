/**
 * Groups of columns with a header of their own (ADR-0029): `columnGroups()`, the row above the column
 * headers and its keys. The header, the key handler and `aria-rowindex` only ask the snapshot for it, so a
 * grid without the option does not bundle this file.
 */
import {
  cloneElement,
  memo,
  useCallback,
  useEffect,
  useSyncExternalStore,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
} from "react";
import type {
  ColumnGroup,
  ColumnGroupsModel,
  ColumnLayoutState,
  GridApi,
  GridSnapshot,
} from "@bmesh/core";
import { isRtlAt } from "@bmesh/core/internal";
import { useGridApiContext } from "../hooks/use-grid-api-context";
import { shallowEqual, useSnapshotSelector } from "../hooks/use-grid-selector";
import { onHeaderScroll, mainPrefixOf, useScrollXPane } from "../components/horizontal-window";
import { PinnedColumnPane } from "../components/pinned-column-pane";
import type { ShellColumnGroups } from "../types/column-groups";
import { columnTypeOf } from "./column-facts";
import { effectiveLayout } from "./money-floor";

export interface GroupLabelProps {
  readonly api: GridApi<unknown>;
  readonly group: ReactColumnGroup;
  /** The name of the group, which stays its accessible name. */
  readonly label: string;
  /** The columns under this header: a group whose columns stand apart has several. */
  readonly columnIds: readonly string[];
}

export interface ReactColumnGroup extends ColumnGroup {
  /**
   * What the header shows in place of the name of the group: an icon, a count. Not for controls: the header
   * of a group has no acts, and a click on it does nothing.
   */
  readonly renderLabel?: (props: GroupLabelProps) => ReactNode;
}

const ZONES = ["visibleStart", "visibleMain", "visibleEnd"] as const;
type Zone = (typeof ZONES)[number];

/** Neighbours on screen that belong to one group. */
interface Run {
  /**
   * The id of the group and which of its runs it is: the element, and the focus in it, stays when columns
   * come and go. It stands where a column has its id, so the focus finds it like any header. No column has such
   * an id: `bmesh:` is ours, as in that of the checkbox column.
   */
  readonly key: string;
  readonly group: ReactColumnGroup;
  readonly zone: Zone;
  /** From 1, over all zones. */
  readonly ariaColIndex: number;
  readonly columnIds: readonly string[];
}

const runsByLayout = new WeakMap<object, { readonly of: object; readonly runs: readonly Run[] }>();

/** The runs of a layout, in the order of the screen. A pinned zone ends a run: it does not scroll along. */
const runsOf = <TRow,>(
  model: ColumnGroupsModel | undefined,
  layout: ColumnLayoutState<TRow>,
): readonly Run[] => {
  if (!model) return [];
  const known = runsByLayout.get(layout);
  if (known?.of === model) return known.runs;
  const { labels, columns } = model as ShellColumnGroups;
  const groupOf = new Map<string, ReactColumnGroup>();
  labels.forEach((label, i) => {
    const group = { ...label, columns: columns[i]! };
    for (const id of group.columns) if (!groupOf.has(id)) groupOf.set(id, group);
  });
  const runs: Run[] = [];
  const count = new Map<string, number>();
  let ariaColIndex = 0;
  for (const zone of ZONES) {
    let open: { group: ReactColumnGroup; columnIds: string[] } | undefined;
    for (const { id } of layout[zone]) {
      ariaColIndex += 1;
      const group = groupOf.get(id);
      if (group !== undefined && group === open?.group) {
        open.columnIds.push(id);
        continue;
      }
      open = group && { group, columnIds: [id] };
      if (open === undefined) continue;
      const nth = count.get(open.group.id) ?? 0;
      count.set(open.group.id, nth + 1);
      runs.push({ key: `bmesh:group:${open.group.id}:${nth}`, zone, ariaColIndex, ...open });
    }
  }
  runsByLayout.set(layout, { of: model, runs });
  return runs;
};

const count: ColumnGroupsModel["count"] = ({ columnGroups, columnLayout }) =>
  runsOf(columnGroups, columnLayout).length > 0 ? 2 : 1;

// ─── The row ──────────────────────────────────────────────────────────────────

const RunCell = ({
  api,
  run: { key, group, ariaColIndex, columnIds },
  start,
  width,
}: {
  readonly api: GridApi<unknown>;
  readonly run: Run;
  /** Its place among the main columns. */
  readonly start: number;
  readonly width: number;
}): ReactElement => {
  const label = group.header ?? group.id;
  const content = group.renderLabel?.({ api, group, label, columnIds });
  // `false` and `null` leave the name as it is.
  const isOwn = content != null && typeof content !== "boolean";
  return (
    <div
      role="columnheader"
      aria-colindex={ariaColIndex}
      aria-colspan={columnIds.length}
      aria-label={isOwn ? label : undefined}
      className="bmesh-header-group"
      data-bmesh-column-group={group.id}
      data-bmesh-column-id={key}
      tabIndex={-1}
      style={
        {
          width,
          insetInlineStart: start,
          // The label moves with the scroll by these (styles.css).
          "--bmesh-group-start": `${start}px`,
          "--bmesh-group-width": `${width}px`,
        } as CSSProperties
      }
    >
      <span className="bmesh-header-group-label">{isOwn ? content : label}</span>
    </div>
  );
};

const GroupRowImpl = (): ReactElement | null => {
  const api = useGridApiContext<unknown>();
  const { layout } = useSnapshotSelector(
    api,
    useCallback(
      (snapshot: GridSnapshot<unknown>) => ({
        layout: effectiveLayout(api, snapshot),
        columnGroups: snapshot.columnGroups,
      }),
      [api],
    ),
    shallowEqual,
  );
  // Groups that differ in functions only reach what is on screen by the row channel (`_setShown`).
  const hearRows = useCallback((listener: () => void) => api.subscribeRow("", listener), [api]);
  const model = useSyncExternalStore(hearRows, () => api.getSnapshot().columnGroups);
  const scrollXPane = useScrollXPane();
  useEffect(() => {
    if (model) warnOfGroups(api, model as ShellColumnGroups);
  }, [api, model, layout]);
  const runs = runsOf(model, layout);
  if (runs.length === 0) return null;

  const { widths } = layout;
  const cellOf = (run: Run, start = 0): ReactNode => (
    <RunCell
      key={run.key}
      api={api}
      run={run}
      start={start}
      width={run.columnIds.reduce((sum, id) => sum + (widths[id] ?? 0), 0)}
    />
  );
  /** One after the other, with an empty place for each column without a group. */
  const pinned = (side: "start" | "end", zone: Zone): ReactNode => {
    const first = new Map(runs.map((run) => [run.columnIds[0], run]));
    const inRun = new Set(runs.flatMap(({ columnIds }) => columnIds));
    const places = layout[zone].map((column) => {
      const { id } = column;
      if (inRun.has(id)) return first.has(id) && cellOf(first.get(id)!);
      // Paper has no actions (print.css), so there is no place for them either.
      const type = columnTypeOf(column) === "actions" ? "actions" : undefined;
      return <div key={id} data-bmesh-column-type={type} style={{ width: widths[id] }} />;
    });
    return (
      <PinnedColumnPane side={side}>
        {places.length > 0 && <div className="bmesh-header-groups-strip">{places}</div>}
      </PinnedColumnPane>
    );
  };
  const { offsets, totalWidth } = mainPrefixOf(layout);
  return (
    <div role="row" aria-rowindex={1} className="bmesh-header-groups">
      {pinned("start", "visibleStart")}
      <div className="bmesh-header-main" onScroll={onHeaderScroll}>
        <div ref={scrollXPane} className="bmesh-header-inner" style={{ width: totalWidth }}>
          {runs
            .filter(({ zone }) => zone === "visibleMain")
            .map((run) => cellOf(run, offsets[run.columnIds[0]!]))}
        </div>
      </div>
      {pinned("end", "visibleEnd")}
    </div>
  );
};
/** On its own: a sideways scroll renders the column headers, and nothing of this. */
const GroupRow = /* @__PURE__ */ memo(GroupRowImpl);

const header: ShellColumnGroups["header"] = (row, snapshot) => (
  <div
    role="rowgroup"
    className="bmesh-header"
    data-bmesh-column-groups=""
    data-bmesh-settling={row.props["data-bmesh-settling"]}
  >
    <GroupRow />
    {cloneElement(row, {
      className: "bmesh-header-row",
      "aria-rowindex": count(snapshot),
      "data-bmesh-settling": undefined,
    })}
  </div>
);

// ─── Keys ─────────────────────────────────────────────────────────────────────

/** What of the main columns can be seen: from, and up to. */
const seenOf = <TRow,>(
  grid: HTMLElement | null,
  { viewport }: GridSnapshot<TRow>,
  layout: ColumnLayoutState<TRow>,
) => {
  const scroller = grid?.querySelector<HTMLElement>(".bmesh-viewport");
  const from = Math.abs(scroller?.scrollLeft ?? 0);
  const pinned = [...layout.visibleStart, ...layout.visibleEnd];
  const room =
    viewport.containerWidth - pinned.reduce((sum, { id }) => sum + (layout.widths[id] ?? 0), 0);
  return { from, to: from + Math.max(0, room) };
};

const keyOf: ShellColumnGroups["onKeyDown"] = (api, target, event, focus, goTo) => {
  if (target.kind !== "header") return false;
  const snapshot = api.getSnapshot();
  const { key } = event;
  const isArrow = key.startsWith("Arrow");
  const isPlain = !(event.shiftKey || event.ctrlKey || event.metaKey || event.altKey);
  const layout = effectiveLayout(api, snapshot);
  const runs = runsOf(snapshot.columnGroups, layout);
  /** From a column of it something of the group is in view already: then nothing scrolls. */
  const enter = (run: Run | undefined, scroll = false): boolean =>
    run !== undefined && focus.moveTo({ kind: "header", columnId: run.key }, { scroll });

  const at = runs.findIndex((run) => run.key === target.columnId);
  const run = runs[at];
  if (run === undefined) {
    if (key !== "ArrowUp" || !isPlain) return false;
    return enter(runs.find(({ columnIds }) => columnIds.includes(target.columnId)));
  }
  if (!isPlain) return isArrow; // the corners of the grid are Ctrl+Home and Ctrl+End, as anywhere

  if (key === "ArrowDown" || key === "PageDown") {
    let [columnId] = run.columnIds;
    if (run.zone === "visibleMain") {
      const { offsets } = mainPrefixOf(layout);
      const { from, to } = seenOf(focus.grid(), snapshot, layout);
      const starts = (id: string): number => offsets[id]!;
      columnId =
        run.columnIds.find((id) => starts(id) >= from && starts(id) < to) ??
        // Wider than the view: the one that fills it.
        run.columnIds.filter((id) => starts(id) <= from).at(-1) ??
        columnId;
    }
    goTo(-1, columnId!);
    return true;
  }
  const last = runs.length - 1;
  const isRtl = isRtlAt(focus.grid()); // as for every key
  const step = (key === "ArrowRight") === isRtl ? -1 : 1;
  const next =
    key === "Home"
      ? 0
      : key === "End"
        ? last
        : /^Arrow(Left|Right)$/.test(key)
          ? Math.min(last, Math.max(0, at + step))
          : undefined;
  if (next === undefined) return isArrow || key === "PageUp" || key === "Enter";
  enter(runs[next], true);
  return true;
};

const onKeyDown: ShellColumnGroups["onKeyDown"] = (api, target, event, ...rest) => {
  const isDone = keyOf(api, target, event, ...rest);
  if (isDone) event.preventDefault();
  return isDone;
};

// ─── The option ───────────────────────────────────────────────────────────────

const warned = /* @__PURE__ */ new WeakMap<object, Set<string>>();

/** In development, once for each grid and column: an id that no column has, and one that two groups name. */
const warnOfGroups = (api: GridApi<unknown>, { labels, columns }: ShellColumnGroups): void => {
  // Written out in place, so that a bundler drops it from a production build.
  try {
    if (process.env.NODE_ENV !== "production") {
      const said = warned.get(api) ?? new Set<string>();
      warned.set(api, said);
      const known = new Set(api.getNormalizedColumns().map(({ id }) => id));
      const owner = new Map<string, string>();
      const say = (columnId: string, text: string): void => {
        if (said.has(columnId)) return;
        said.add(columnId);
        console.warn(`[bmesh] column-groups: ${text}`);
      };
      labels.forEach(({ id: group }, i) => {
        for (const id of columns[i]!) {
          const first = owner.get(id);
          if (!known.has(id)) say(id, `the group "${group}" names "${id}", which is no column.`);
          else if (first !== undefined) {
            say(id, `the column "${id}" is in "${first}" and in "${group}"; the first counts.`);
          }
          owner.set(id, first ?? group);
        }
      });
    }
  } catch {
    // Neither a bundler nor Node: nothing to say.
  }
};

/**
 * Groups of columns, each with a header over its columns: `columnGroups: columnGroups([{ id: "bank", header:
 * "Bank", columns: ["date", "ref", "amount"] }])`. The user can still move, pin, hide and resize each column:
 * where the columns of a group stand apart, its header is there again. Two levels: a group holds columns.
 */
export const columnGroups = (groups: readonly ReactColumnGroup[]): ColumnGroupsModel => {
  // The functions are the same ones each time: a value made inline is compared by what is in it.
  const model: ShellColumnGroups = {
    labels: groups.map(({ columns: _, ...label }) => label),
    columns: groups.map(({ columns }) => columns),
    count,
    header,
    onKeyDown,
  };
  return model;
};
