/**
 * Soak in React: the same server and clock as packages/core/src/fetch/soak.harness.ts,
 * with a mounted <BMesh>. After things go quiet the painted text, positions, ARIA and focus of every
 * mounted row are compared with the server's truth.
 */
import { act, fireEvent, render } from "@testing-library/react";
import {
  childRows,
  createGrid,
  scopedSelection,
  Sel,
  toggleGroupSelection,
  type ColumnOverlay,
  type GridApi,
} from "@bmesh/core";
import {
  adapterOn,
  Clock,
  idStyle,
  prng,
  problems,
  ROW,
  Server,
  truth,
  VISIBLE,
  type Config,
  type Item,
  type Req,
} from "../../../core/src/fetch/soak.harness";
import { SelectionOracle } from "../../../core/src/selection/selection-oracle.harness";
import { BMesh } from "./bmesh";
import { internalOf } from "../internal-api";

export interface ViewConfig extends Config {
  readonly renderer: boolean;
}
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const COLUMNS = ["region", "account", "n", "v"] as const;
const Bold = ({ rowId, api }: { rowId: string; api: GridApi<Item> }) => (
  <b data-row={rowId}>{api.getFormattedCellValue(rowId, "v")}</b>
);

/** happy-dom has no layout: the scroller is 12 rows tall and 900 px wide. */
export const stubLayout = (): (() => void) => {
  idStyle.plain = true;
  const { prototype } = HTMLElement;
  const own = (["clientHeight", "clientWidth"] as const).map(
    (name) => [name, Object.getOwnPropertyDescriptor(prototype, name)] as const,
  );
  for (const [name, size] of [
    ["clientHeight", ROW * VISIBLE],
    ["clientWidth", 900],
  ] as const) {
    Object.defineProperty(HTMLElement.prototype, name, {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains("bmesh-viewport") ? size : 0;
      },
    });
  }
  return () => {
    idStyle.plain = false;
    for (const [name, descriptor] of own) {
      if (descriptor) Object.defineProperty(prototype, name, descriptor);
      else delete (prototype as unknown as Record<string, unknown>)[name];
    }
  };
};

export const mountView = async (config: ViewConfig, server: Server, log: Req[] = []) => {
  const clock = new Clock();
  const rand = prng(99);
  const net = {
    delay: () => 5 + Math.floor(rand() * 200),
    fate: () => "ok" as const,
    lateRead: () => rand() < 0.5,
    honoursAbort: () => rand() < 0.5,
  };
  const api: GridApi<Item> = createGrid<Item>({
    adapter: adapterOn(server, config, clock, net, log),
    getRowId: (r) => r.id,
    scheduler: clock,
    rowHeight: ROW,
    prefetchRows: 20,
    overscanRows: 5,
    filterDebounceMs: 0,
    initialViewport: { containerHeight: ROW * VISIBLE, rowHeight: ROW },
    initialState: {
      version: 3,
      columns: { order: [], widths: {}, hidden: [], pinned: {} },
      groupBy: config.groupBy.map((field) => ({ field })),
      expandedGroups: [],
      expandedDetail: [],
      selection: { kind: "explicit", rowIds: [] },
    } as never,
    blockCache: { blockSize: config.blockSize, maxBlocks: config.maxBlocks },
    ...(config.select ? { selection: scopedSelection(config.select) } : {}),
    ...(config.lines ? { childRows: childRows() } : {}),
    ...(config.renderer
      ? {
          columns: [
            {
              id: "v",
              renderCell: ({ rowId }: { rowId: string }) => <Bold rowId={rowId} api={api} />,
            } as unknown as ColumnOverlay<Item>,
          ],
        }
      : {}),
  });
  // What the user toggles, by click or by key, is what the server's list expects.
  const { toggleChildren } = api;
  api.toggleChildren = (id, expanded) => {
    const result = toggleChildren(id, expanded);
    if (result.ok && !server.opened.delete(id)) server.opened.add(id);
    return result;
  };
  const view = render(<BMesh api={api} />);
  // As a browser does, and happy-dom does not: a new `scrollTop` is followed by an event, in the next frame.
  const scroller = view.container.querySelector<HTMLElement>(".bmesh-viewport")!;
  let top = 0;
  Object.defineProperty(scroller, "scrollTop", {
    configurable: true,
    get: () => top,
    set(value: number) {
      if (value === top) return;
      top = value;
      clock.scheduleFrame(() => void fireEvent.scroll(scroller));
    },
  });
  const run = async (ms: number): Promise<void> => {
    await act(async () => {
      await clock.run(ms);
    });
  };
  /** Also lets the column fill (120 ms on the real clock) happen, and a key that scrolls to its cell again. */
  const rest = async (again = 5): Promise<void> => {
    let idle = 0;
    for (let i = 0; i < 40; i += 1) {
      const sent = log.length;
      await run(300);
      idle = sent === log.length && !log.some((r) => r.open) ? idle + 1 : 0;
      // The last read for live patches of a grouped view comes up to a second after them (ADR-0003).
      if (idle > (api.getState().groupBy?.length ? 3 : 0)) break;
    }
    const sent = log.length;
    await act(() => wait(140));
    await run(50);
    if (sent !== log.length && again > 0) await rest(again - 1);
  };
  await rest();
  return { api, clock, server, log, run, rest, ...view };
};
export type View = Awaited<ReturnType<typeof mountView>>;

const rowsIn = (container: HTMLElement): HTMLElement[] =>
  [...container.querySelectorAll<HTMLElement>("[data-bmesh-row-id]")].filter(
    (e) => e.closest(".bmesh-fit-probe") === null,
  );

/** What is wrong with the DOM of a view at rest. */
export const domProblems = (view: View, loose = false): string[] => {
  const { api, container, server } = view;
  const out: string[] = [];
  const snap = api.getSnapshot();
  const want = new Map(truth(server, api).map((w) => [w.id, w]));
  const grouped = (api.getState().groupBy ?? []).length > 0;
  const mounted = rowsIn(container);
  const filter = Sel.toFilter(api.getSelection());
  const chosenRows = filter.kind === "false" ? [] : server.view({ filter: filter.expr });
  const selected = (id: string): boolean => chosenRows.some((row) => row.id === id);
  const ids = mounted.map((e) => e.getAttribute("data-bmesh-row-id")!);
  if (new Set(ids).size !== ids.length) out.push("a row is mounted twice");
  const expected = snap.rows.map((r) => r.rowId);
  const missing = expected.filter((id) => !ids.includes(id));
  if (missing.length > 0)
    out.push(`not mounted: ${missing.slice(0, 4).join(",")} (${missing.length})`);
  const extra = ids.filter((id) => !expected.includes(id));
  if (extra.some((id) => id !== snap.focusedCell?.rowId)) out.push(`left over: ${extra.join(",")}`);
  const layout = snap.columnLayout;
  const columns = [...layout.visibleStart, ...layout.visibleMain, ...layout.visibleEnd].map(
    (c) => c.id,
  );
  for (const element of mounted) {
    const id = element.getAttribute("data-bmesh-row-id")!;
    const index = internalOf(api)._displayRows().indexOf(id);
    if (index === undefined) {
      out.push(`${id}: mounted, not on display`);
      continue;
    }
    const { top: inset, transform } = element.closest<HTMLElement>(".bmesh-row-positioner")!.style;
    // Data rows have an inset, the others a transform.
    const top = parseFloat(inset || transform.replace("translateY(", ""));
    if (top !== index * ROW) out.push(`${id}: at ${top}px, index ${index}`);
    if (Number(element.getAttribute("aria-rowindex")) !== index + 2)
      out.push(`${id}: aria-rowindex ${element.getAttribute("aria-rowindex")}, index ${index}`);
    const w = want.get(id);
    if (w === undefined) {
      if (!(loose && extra.includes(id))) out.push(`${id}: not on the server`);
      continue;
    }
    if (grouped && !loose) {
      const pos = `${element.getAttribute("aria-posinset")}/${element.getAttribute("aria-setsize")}`;
      if (pos !== `${w.pos}/${w.size}`) out.push(`${id}: aria ${pos}, server ${w.pos}/${w.size}`);
    }
    if (w.kind === "group") {
      if (element.getAttribute("aria-expanded") !== String(w.expanded))
        out.push(`${id}: aria-expanded`);
      if (!extra.includes(id) && !element.textContent!.includes(String(w.rowCount)))
        out.push(`${id}: paints "${element.textContent}", count ${w.rowCount}`);
      continue;
    }
    const chosen = selected(id);
    if ((element.getAttribute("aria-selected") === "true") !== chosen)
      out.push(`${id}: aria-selected ${!chosen}`);
    if (element.classList.contains("bmesh-row-selected") !== chosen)
      out.push(`${id}: painted as selected ${!chosen}`);
    if (w.kind === "line") {
      const pos = `${element.getAttribute("aria-posinset")}/${element.getAttribute("aria-setsize")}`;
      if (pos !== `${w.pos}/${w.size}`) out.push(`${id}: aria ${pos}, server ${w.pos}/${w.size}`);
      const level = String((api.getState().groupBy ?? []).length + 2);
      if (element.getAttribute("aria-level") !== level)
        out.push(`${id}: aria-level ${element.getAttribute("aria-level")}`);
    }
    const chevron = element.querySelector("[data-bmesh-tree-toggle]");
    // A patch reaches the chevron of a retained row when it is back in the window.
    if (server.lines && !extra.includes(id)) {
      const parent = w.kind === "data" && (w.row!.childCount ?? 0) > 0;
      if ((chevron !== null) !== parent) out.push(`${id}: chevron ${chevron !== null}`);
      const expanded = parent ? String(server.opened.has(id)) : null;
      if (element.getAttribute("aria-expanded") !== expanded)
        out.push(`${id}: aria-expanded ${element.getAttribute("aria-expanded")}`);
      if (parent && chevron?.getAttribute("aria-expanded") !== expanded)
        out.push(`${id}: chevron aria-expanded`);
    }
    const cells = [...element.querySelectorAll<HTMLElement>('[role="gridcell"]')];
    const shown = cells.map((c) => c.getAttribute("data-bmesh-column-id")!);
    if (shown.join() !== columns.join())
      out.push(`${id}: cells ${shown.join()}, layout ${columns.join()}`);
    cells.forEach((cell, i) => {
      const column = shown[i]!;
      const { row } = w;
      const value = row![column as "v" | "desk"];
      const text = value === null ? "" : String(value);
      // A retained row outside the window may be older than the last refresh.
      // The whole cell: a cell that changed hands must not keep what its old owner wrote.
      const painted = cell.textContent!.replace(/^[▸▾]/u, "");
      if (painted !== text && !(loose && extra.includes(id)))
        out.push(`${id}.${column}: paints "${cell.textContent}", server "${text}"`);
      if (Number(cell.getAttribute("aria-colindex")) !== columns.indexOf(column) + 1)
        out.push(`${id}.${column}: aria-colindex ${cell.getAttribute("aria-colindex")}`);
      const width = `${layout.widths[column]}px`;
      const own =
        cell.style.inlineSize ||
        cell.closest<HTMLElement>(".bmesh-cell-positioner")?.style.inlineSize;
      if (own !== width) out.push(`${id}.${column}: width ${own}, layout ${width}`);
    });
  }
  const stops = [...container.querySelectorAll('[tabindex="0"]')].filter((e) =>
    e.closest('[role="grid"],[role="treegrid"]'),
  );
  if (stops.length !== 1) out.push(`${stops.length} tab stops`);
  return out;
};

export const focusedRow = (): string | undefined =>
  document.activeElement?.closest("[data-bmesh-row-id]")?.getAttribute("data-bmesh-row-id") ??
  undefined;

export const viewSoak = async (config: ViewConfig, seed: number, steps: number) => {
  const rand = prng(seed);
  const int = (n: number): number => Math.floor(rand() * n);
  const pick = <T,>(list: readonly T[]): T => list[int(list.length)]!;
  const server = new Server(rand, config.lines);
  server.clash = true;
  server.seed(config.rows, config.regions, config.accounts);
  const view = await mountView(config, server);
  const { api, container, run, rest } = view;
  const oracle = new SelectionOracle({ ...Sel.policies.library, ...config.select });
  const groupByNow = (): string[] => (api.getState().groupBy ?? []).map((g) => String(g.field));
  /** A click on a data row, with or without Ctrl. */
  const clickRow = (ctrlKey: boolean): void => {
    const rows = rowsIn(container).filter((e) =>
      server.rows.some((r) => r.id === e.dataset.bmeshRowId),
    );
    if (rows.length === 0) return;
    const element = pick(rows);
    const id = element.dataset.bmeshRowId!;
    const cell = element.querySelector<HTMLElement>("[data-bmesh-column-id]");
    if (cell === null) return;
    const on = ctrlKey ? !api.isRowSelected(id) : true;
    if (!ctrlKey) oracle.reset();
    const row = server.rows.find((r) => r.id === id)!;
    oracle.row(id, on, SelectionOracle.pathOf(row, groupByNow()));
    fireEvent.click(cell, { ctrlKey });
    if (api.isRowSelected(id) !== on) throw new Error(`${id} is selected: ${!on}`);
    hadFocus ||= document.activeElement !== document.body;
  };
  const trace: string[] = [];
  let failure: string | undefined;
  let silent = false;
  let loose = false;
  let hadFocus = false;
  let lastKey = "";
  const kinds = new Map<string, string>(config.renderer ? [["v", "render"]] : []);
  const size = (): number => Math.max(1, internalOf(api)._displayRows().size());
  const scrollTo = (index: number): void =>
    void api.setViewport({ scrollTop: Math.max(0, Math.min(index, size() - VISIBLE)) * ROW });
  const topRow = (): number => Math.floor(api.getSnapshot().viewport.scrollTop / ROW);
  const viewNow = (): Item[] =>
    server.view({
      ...(api.getEffectiveFilter() ? { filter: api.getEffectiveFilter()! } : {}),
      sort: api.getState().sort ?? [],
    });
  const ops: Record<string, () => void> = {
    scroll: () => scrollTo(topRow() + int(30) - 12),
    jump: () => scrollTo(int(size())),
    toggle() {
      const groups = api.getSnapshot().rows.filter((r) => r.kind === "group");
      if (groups.length > 0) api.toggleGroup(pick(groups).rowId);
    },
    expandAll: () => void (config.groupBy.length > 0 && api.expandAllGroups()),
    sort: () =>
      void api.setSort(
        rand() < 0.3
          ? undefined
          : [{ field: pick(["n", "account"]) as "n", direction: pick(["asc", "desc"]) }],
      ),
    filter() {
      const before = JSON.stringify(api.getEffectiveFilter());
      api.setFilter(
        rand() < 0.5
          ? undefined
          : { kind: "predicate", predicate: { field: "n", op: "gte", value: int(80) } },
      );
      if (JSON.stringify(api.getEffectiveFilter()) !== before) oracle.filterChanged();
    },
    refresh: () => void api.refresh({ mode: pick(["revalidate", "revalidate", "reset"]) }),
    invalidate: () => void api.invalidate("soak"),
    drift() {
      for (let i = 0; i < 6; i += 1) {
        const j = int(server.rows.length);
        if (rand() < 0.3) server.rows.splice(j, 1);
        else if (rand() < 0.5)
          server.rows.push(
            server.make(rand() * server.rows.length, config.regions, config.accounts),
          );
        else server.rows[j] = { ...server.rows[j]!, v: int(1000) };
      }
      silent = loose = true;
    },
    pushUpdate() {
      const visible = api.getSnapshot().rows.filter((r) => r.kind === "data");
      if (visible.length === 0) return;
      const { rowId } = pick(visible);
      const j = server.rows.findIndex((r) => r.id === rowId);
      if (j < 0) return;
      const row = server.rows[j]!;
      server.rows[j] = { ...row, v: int(1000) };
      server.emit([
        { kind: "cell-update", rowId, field: "v", value: server.rows[j]!.v, previousValue: row.v },
      ]);
    },
    pushDelete() {
      const now = viewNow();
      const index = Math.min(now.length - 1, topRow() + int(12));
      const row = now[index];
      if (!row) return;
      server.rows = server.rows.filter((r) => r.id !== row.id);
      loose = true;
      server.emit([{ kind: "row-delete", rowId: row.id, row, index }]);
    },
    order: () => void api.setColumnOrder([...COLUMNS].sort(() => rand() - 0.5)),
    width: () => void api.setColumnWidth(pick(COLUMNS), 60 + int(200)),
    hide: () => void api.setColumnVisibility(pick(["n", "region"]), rand() < 0.6),
    pin: () => void api.setColumnPinning(pick(COLUMNS), pick(["start", "end", null, null])),
    /** A column becomes text, a cell with format rules, or an app renderer. */
    kind() {
      kinds.set(pick(COLUMNS), pick(["text", "format", "render"]));
      api.setColumnOverlays(
        [...kinds].flatMap(([id, kind]) =>
          kind === "text"
            ? []
            : [
                {
                  id,
                  ...(kind === "format" ? { cellClassName: "tone" } : {}),
                  ...(kind === "render"
                    ? { renderCell: ({ value }: { value: unknown }) => <i>{String(value)}</i> }
                    : {}),
                } as unknown as ColumnOverlay<Item>,
              ],
        ),
      );
    },
    focus() {
      const rows = rowsIn(container);
      if (rows.length === 0) return;
      const cells = [...pick(rows).querySelectorAll<HTMLElement>("[data-bmesh-column-id]")];
      if (cells.length === 0) return;
      pick(cells).focus();
      hadFocus = true;
    },
    lines() {
      const chevrons = [...container.querySelectorAll<HTMLElement>("[data-bmesh-tree-toggle]")];
      if (chevrons.length === 0) return;
      fireEvent.click(pick(chevrons));
    },
    pushCount() {
      const rows = server.rows.filter((row) => server.opened.has(row.id));
      if (rows.length === 0) return;
      const row = pick(rows);
      const next = { ...row, childCount: int(4) };
      server.rows[server.rows.indexOf(row)] = next;
      server.emit([{ kind: "row-update", rowId: row.id, row: next, previousRow: row }]);
    },
    parentGone() {
      const rows = viewNow();
      const index = rows.findIndex((row) => server.opened.has(row.id));
      const row = rows[index];
      if (!row) return;
      server.rows = server.rows.filter((r) => r.id !== row.id);
      loose = true;
      server.emit([{ kind: "row-delete", rowId: row.id, row, index }]);
    },
    key() {
      const active = document.activeElement;
      if (!active || !container.contains(active)) return;
      lastKey = pick([
        "ArrowDown",
        "ArrowDown",
        "ArrowDown",
        "ArrowUp",
        "ArrowRight",
        "PageDown",
        "PageUp",
        "End",
        ...(config.lines ? ["ArrowLeft", "ArrowRight", "Enter"] : []),
      ]);
      fireEvent.keyDown(active, { key: lastKey });
      const scroller = container.querySelector<HTMLElement>(".bmesh-viewport")!;
      fireEvent.scroll(scroller);
    },
  };
  let isOwed = false;
  /** Ctrl+A that waited has run once the grid is at rest. */
  const settleOwed = async (): Promise<void> => {
    isOwed = false;
    await rest();
    const { base, rules, exclude } = api.getSelection();
    if (base === "all" && rules.size + exclude.size === 0) oracle.reset(true);
    else failure = "Ctrl+A did nothing";
  };
  const gestures: Record<string, () => void> = {
    click: () => clickRow(false),
    ctrlClick: () => clickRow(true),
    selectAll() {
      const active = document.activeElement;
      if (!active || !container.contains(active)) return;
      fireEvent.keyDown(active, { key: "a", ctrlKey: true });
      const { base, rules, exclude } = api.getSelection();
      if (base === "all" && rules.size + exclude.size === 0) oracle.reset(true);
      // The keyboard does nothing while the focused row is not on display any more. While another key waits
      // for its cell to be drawn, this one comes after it.
      else if (
        internalOf(api)
          ._displayRows()
          .indexOf(focusedRow() ?? "") !== undefined
      )
        isOwed = true;
    },
    tickGroup() {
      const groups = api.getSnapshot().rows.filter((r) => r.kind === "group");
      if (groups.length === 0) return;
      const { group, rowId } = pick(groups);
      const mode = pick(["all", "none"] as const);
      if (!toggleGroupSelection(api, rowId, mode).ok) return;
      oracle.group(
        group.path.map((p) => p.key as string | null),
        mode === "all",
      );
    },
  };
  if (config.select) Object.assign(ops, gestures);
  const names = [
    ...Object.keys(ops).filter(
      (name) => config.lines || !["lines", "pushCount", "parentGone"].includes(name),
    ),
    ...(config.select ? ["click", "ctrlClick", "ctrlClick", "ctrlClick", "tickGroup"] : []),
    ...(config.lines ? ["lines", "lines", "lines", "lines", "lines"] : []),
    "scroll",
    "scroll",
    "toggle",
    "toggle",
    "toggle",
    "key",
    "key",
    "key",
    "focus",
    "pushDelete",
  ];
  const check = async (): Promise<void> => {
    if (silent) {
      act(() => void (rand() < 0.5 ? api.refresh() : api.invalidate("settle")));
      silent = false;
      trace.push("settle:refresh");
    } else trace.push("settle");
    await rest();
    const found = [...problems(server, api, config, loose), ...domProblems(view, loose)];
    if (config.select) found.push(...oracle.problems(server, api, viewNow()));
    const active = document.activeElement;
    if (hadFocus && (active === null || active === document.body))
      found.push("focus fell to <body>");
    const focused = api.getSnapshot().focusedCell?.rowId;
    if (hadFocus && focusedRow() !== undefined && focused !== undefined && focused !== focusedRow())
      found.push(`DOM focus on ${focusedRow()}, grid says ${focused}`);
    if (found.length > 0) failure = `${found.slice(0, 5).join(" | ")} (${found.length})`;
  };
  let step = 0;
  for (; step < steps && failure === undefined; step += 1) {
    const name = pick(names);
    trace.push(`${name}@${topRow()}`);
    try {
      act(() => ops[name]!());
      if (name === "key") trace.push(lastKey);
    } catch (error) {
      failure = `threw in ${name}: ${String(error)}`;
    }
    if (name === "refresh" && !silent && api.getSnapshot().viewport.scrollTop === 0)
      loose ||= false;
    if (isOwed) await settleOwed();
    await run(rand() < 0.4 ? 0 : int(300));
    trace.push(
      `${view.clock.t}[${focusedRow() ?? "-"}/${api.getSnapshot().focusedCell?.rowId ?? "-"}]`,
    );
    if (rand() < 0.15) await check();
  }
  if (failure === undefined) await check();
  view.unmount();
  api.destroy();
  return { failure, step, trace: trace.slice(-40).join(" "), requests: view.log.length };
};
