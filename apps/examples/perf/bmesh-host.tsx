import { deferredLive, Sel } from "@bmesh/core";
import { Profiler, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Adapter, GridApi } from "@bmesh/core";
import { BMesh, useGridApi } from "@bmesh/react";
import "@bmesh/react/styles.css";
import "@bmesh/themes/tokens.css";
import "@bmesh/themes/light.css";
import {
  createSyntheticAdapter,
  perfGetRowId,
  STATUS_VALUES,
  type PerfRow,
  type SyntheticAdapter,
} from "@bmesh/core/testing";
import {
  installDriver,
  MOUNT_START_MARK,
  onProfilerRender,
  type MountOptions,
  type PerfHost,
} from "./driver";
import "./perf.css";

const ROW_HEIGHT = 28;

/**
 * The page with a pinned column, for `scroll-trace.mjs --dirs new=<build>?boxes` (council v2-budgets r8, Z4):
 * `boxes` is a column of 40 px like the checkbox column, `pinned` the first column pinned, and `end` pins
 * another one at the end, next to either. When `selectionColumn()` of @bmesh/react lands, `BOXES` becomes
 * `selectionColumn<PerfRow>()`; nothing else changes.
 */
const BOXES = {
  id: "boxes",
  type: "custom",
  header: "Boxes",
  valueGetter: () => "",
  width: 40,
  pinned: "start",
} as const;
const query = new URLSearchParams(location.search);
const pinnedColumns = [
  ...(query.has("boxes") ? [BOXES] : []),
  ...(query.has("pinned") ? [{ id: "id", pinned: "start" as const }] : []),
  ...(query.has("end") ? [{ id: "status", pinned: "end" as const }] : []),
];

let rowsFetched = 0;

const withLatency = (adapter: SyntheticAdapter, latencyMs: number): Adapter<PerfRow> => {
  if (latencyMs <= 0) return adapter;
  return {
    capabilities: adapter.capabilities,
    columns: adapter.columns,
    subscribe: adapter.subscribe!.bind(adapter),
    getRows: (query, ctx) =>
      new Promise((resolve) => {
        setTimeout(() => {
          const result = adapter.getRows(query, ctx);
          // Counts rows for PF-VS without changing what the grid receives (same promise).
          void result.then((r) => {
            const value = (r as { ok: boolean; value?: { rows?: readonly unknown[] } }).value;
            rowsFetched += value?.rows?.length ?? 0;
          });
          resolve(result);
        }, latencyMs);
      }),
  };
};

/** Values that `streamPatches` sent, by row (`MountOptions.keepsPatches`). */
let patched = new Map<string, Record<string, unknown>>();

const keepingPatches = (source: Adapter<PerfRow>): Adapter<PerfRow> => ({
  capabilities: source.capabilities,
  columns: source.columns,
  subscribe: source.subscribe!.bind(source),
  getRows: async (request, ctx) => {
    const result = await source.getRows(request, ctx);
    if (!result.ok || result.value.kind !== "flat") return result;
    const rows = result.value.rows.map((row) => {
      const values = patched.get(row.id);
      return values === undefined ? row : { ...row, ...values };
    });
    return { ...result, value: { ...result.value, rows } };
  },
});

let root: Root | undefined;
let adapter: SyntheticAdapter | undefined;
let api: GridApi<PerfRow> | undefined;
let sortDesc = false;
let filterOn = false;

const Grid = ({ options }: { options: MountOptions }) => {
  // PF-MOUNT starts where the grid api is constructed (useGridApi's first render).
  useState(() => performance.mark(MOUNT_START_MARK));
  const [gridAdapter] = useState(() => {
    const server = withLatency(adapter!, options.latencyMs ?? 0);
    return options.keepsPatches ? keepingPatches(server) : server;
  });
  const gridApi = useGridApi<PerfRow>({
    adapter: gridAdapter,
    getRowId: perfGetRowId,
    rowHeight: ROW_HEIGHT,
    ...(options.live ? { live: deferredLive({ mode: options.live }) } : {}),
    ...(pinnedColumns.length > 0 ? { columns: pinnedColumns } : {}),
    ...(options.grouped
      ? {
          initialState: {
            version: 3,
            columns: { order: [], widths: {}, hidden: [], pinned: {} },
            sort: [],
            groupBy: [{ field: "account" }],
            expandedGroups: [],
            expandedDetail: [],
            selection: { kind: "explicit", rowIds: [] },
          },
        }
      : {}),
  });
  api = gridApi;
  return (
    <Profiler id="grid" onRender={onProfilerRender}>
      <BMesh api={gridApi} />
    </Profiler>
  );
};

const viewport = (): HTMLElement | null => document.querySelector(".bmesh-viewport");
const dataRows = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>('.bmesh-viewport [role="row"][data-bmesh-row-id]'),
];

const host: PerfHost = {
  name: "bmesh",
  render(options) {
    adapter = createSyntheticAdapter({
      rowCount: options.rows,
      ...(options.grouped ? { grouped: options.grouped } : {}),
    });
    sortDesc = false;
    filterOn = false;
    rowsFetched = 0;
    patched = new Map();
    root = createRoot(document.getElementById("root")!);
    root.render(<Grid options={options} />);
  },
  unmount() {
    root?.unmount();
    root = undefined;
    api = undefined;
  },
  scroller: viewport,
  hasRows() {
    // The row and not its first cell: that one may hold no text.
    const first = document.querySelector('.bmesh-viewport [role="row"]');
    return (first?.textContent ?? "") !== "";
  },
  firstRowKey() {
    return (
      dataRows()
        .slice(0, 3)
        .map((row) => row.getAttribute("data-bmesh-row-id"))
        .join("|") || null
    );
  },
  shownDataRows: () =>
    [
      ...document.querySelectorAll(
        ".bmesh-viewport .bmesh-row[data-bmesh-row-id]:not(.bmesh-group-row)",
      ),
    ].filter((row) => row.textContent !== "").length,
  requests: () => adapter?.calls ?? 0,
  rowsFetched: () => rowsFetched,
  realRowsAround(index) {
    const box = viewport()?.getBoundingClientRect();
    if (!box) return false;
    let visible = 0;
    for (const row of dataRows()) {
      const rect = row.getBoundingClientRect();
      if (rect.bottom <= box.top || rect.top >= box.bottom) continue;
      const text = row.querySelector('[role="gridcell"]')?.textContent ?? "";
      const at = Number(row.getAttribute("data-bmesh-row-id")?.slice(1));
      if (text === "" || !(Math.abs(at - index) <= 50)) return false;
      visible += 1;
    }
    return visible >= 20;
  },
  interactions: {
    prepareFocus() {
      const rows = dataRows();
      const id = rows[Math.min(5, rows.length - 1)]?.getAttribute("data-bmesh-row-id");
      if (id && api) api.focusCell(id, "amount");
    },
    focusMove() {
      viewport()?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
      );
    },
    toggleRowSelection() {
      const row = dataRows()[8];
      row
        ?.querySelector('[role="gridcell"]')
        ?.dispatchEvent(
          new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }),
        );
    },
    selectAll() {
      // Every call changes what is selected: the first Ctrl+A may take the loaded rows only, and a
      // second one would then change nothing on screen.
      const selection = api?.getSnapshot().selection;
      if (
        selection &&
        (selection.base === "all" || selection.rules.size + selection.include.size > 0)
      ) {
        api?.setSelection(Sel.fromIds([]));
        return;
      }
      viewport()?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true, cancelable: true }),
      );
    },
    toggleGroup() {
      document
        .querySelector<HTMLElement>('.bmesh-viewport [role="row"] button[aria-expanded]')
        ?.click();
    },
    resizeColumn(step) {
      const handle = document.querySelector<HTMLElement>(
        '[data-bmesh-column-id="amount"] [data-bmesh-resize-handle]',
      );
      if (!handle) return;
      const rect = handle.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      const init = { bubbles: true, cancelable: true, pointerId: 1, clientY: y };
      handle.dispatchEvent(new PointerEvent("pointerdown", { ...init, clientX: x }));
      handle.dispatchEvent(
        new PointerEvent("pointermove", { ...init, clientX: x + (step % 2 === 0 ? 20 : -20) }),
      );
      handle.dispatchEvent(
        new PointerEvent("pointerup", { ...init, clientX: x + (step % 2 === 0 ? 20 : -20) }),
      );
    },
    sortChange() {
      sortDesc = !sortDesc;
      api?.setSort(sortDesc ? [{ field: "amount", direction: "desc" }] : []);
    },
    filterChange() {
      filterOn = !filterOn;
      api?.setFilter(
        filterOn
          ? {
              kind: "predicate",
              predicate: { field: "status", op: "neq", value: STATUS_VALUES[3] },
            }
          : undefined,
      );
    },
    patchCells(count) {
      const ids = dataRows().map((row) => row.getAttribute("data-bmesh-row-id")!);
      if (!adapter || ids.length === 0) return;
      const patches = Array.from({ length: count }, (_, i) => {
        const value = Math.round(Math.random() * 100_000) / 100;
        return {
          kind: "cell-update" as const,
          rowId: ids[i % ids.length]!,
          field: "amount" as const,
          value,
          previousValue: value - 1,
        };
      });
      adapter.emit(patches);
    },
    streamPatches() {
      const box = viewport()!.getBoundingClientRect();
      const inView = (element: Element): boolean => {
        const rect = element.getBoundingClientRect();
        return (
          rect.bottom > box.top &&
          rect.top < box.bottom &&
          rect.right > box.left &&
          rect.left < box.right
        );
      };
      const rows = dataRows().filter(
        (row) => inView(row) && !row.classList.contains("bmesh-group-row"),
      );
      const ids = rows.map((row) => row.getAttribute("data-bmesh-row-id")!);
      const fields = [
        ...rows[0]!.querySelectorAll('[role="gridcell"][data-bmesh-column-type="number"]'),
      ]
        .filter(inView)
        .map((cell) => cell.getAttribute("data-bmesh-column-id") as "amount");
      let sent = 0;
      return (count) => {
        const patches = Array.from({ length: count }, () => {
          const rowId = ids[sent % ids.length]!;
          const field = fields[Math.floor(sent / ids.length) % fields.length]!;
          sent += 1;
          const values = patched.get(rowId) ?? {};
          patched.set(rowId, values);
          const previousValue = (values[field] as number | undefined) ?? 0;
          const value = sent % 2 === 0 ? sent : -sent;
          values[field] = value;
          return { kind: "cell-update" as const, rowId, field, value, previousValue };
        });
        adapter!.emit(patches);
      };
    },
  },
};

installDriver(host);
