// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  Sel,
  createGrid,
  scopedSelection,
  InMemoryAdapter,
  interactionOf,
  type GridApi,
  type PatchObserver,
} from "@bmesh/core";
import { BMesh } from "../components/bmesh";
import { initGridOptions } from "../hooks/grid-options";
import { settleReal } from "../hooks/test-adapters";
import type { ReactColumnOverlay } from "../types/react-column-overlay";
import { pageStep, resolveKey, type KeyChord, type KeyContext } from "./keyboard-map";

const ctx = (overrides: Partial<KeyContext> = {}): KeyContext => ({
  rowKind: "data",
  rowIndex: 3,
  columnIndex: 2,
  rowCount: 100,
  columnCount: 5,
  viewportHeight: 400,
  rowHeight: 32,
  rtl: false,
  editorOpen: false,
  menuOpen: false,
  widgetMode: false,
  selectionColumn: false,
  sortable: true,
  editable: false,
  innerControls: 0,
  expanded: false,
  hasDetail: false,
  hasParentGroup: false,
  escape: "clear-range",
  composing: false,
  ...overrides,
});

const key = (k: string, mods: Partial<Omit<KeyChord, "key">> = {}): KeyChord => ({
  key: k,
  shift: false,
  mod: false,
  alt: false,
  ...mods,
});

const header = (overrides: Partial<KeyContext> = {}) =>
  ctx({ rowKind: "header", rowIndex: -1, ...overrides });

describe("keyboard map (§8.20, unit)", () => {
  it("T-KB-02 arrows incl. header row", () => {
    // Down from the header lands on body row 0 (banner, else first data row, else state row).
    expect(resolveKey(header({ columnIndex: 1 }), key("ArrowDown"))).toEqual({
      type: "move",
      row: 0,
      column: 1,
      extend: false,
    });
    // Up from row 0 returns to the header.
    expect(resolveKey(ctx({ rowIndex: 0 }), key("ArrowUp"))).toMatchObject({ row: -1 });
    // No wrap at any edge.
    expect(resolveKey(header(), key("ArrowUp"))).toEqual({ type: "noop" });
    expect(resolveKey(ctx({ columnIndex: 0 }), key("ArrowLeft"))).toEqual({ type: "noop" });
    expect(resolveKey(ctx({ columnIndex: 4 }), key("ArrowRight"))).toEqual({ type: "noop" });
    expect(resolveKey(ctx({ rowIndex: 99 }), key("ArrowDown"))).toEqual({ type: "noop" });
    // Empty body: ArrowDown on the header is a no-op.
    expect(resolveKey(header({ rowCount: 0 }), key("ArrowDown"))).toEqual({ type: "noop" });
    // Shift+arrows extend the range in the body, not in the header.
    expect(resolveKey(ctx(), key("ArrowDown", { shift: true }))).toMatchObject({ extend: true });
    expect(resolveKey(header(), key("ArrowRight", { shift: true }))).toEqual({ type: "noop" });
  });

  it("T-KB-03 Home/End/Ctrl", () => {
    expect(resolveKey(ctx(), key("Home"))).toMatchObject({ row: 3, column: 0 });
    expect(resolveKey(ctx(), key("End"))).toMatchObject({ row: 3, column: 4 });
    expect(resolveKey(header({ columnIndex: 2 }), key("End"))).toMatchObject({
      row: -1,
      column: 4,
    });
    expect(resolveKey(ctx(), key("Home", { mod: true }))).toMatchObject({ row: 0, column: 0 });
    expect(resolveKey(ctx(), key("End", { mod: true }))).toMatchObject({ row: 99, column: 4 });
    expect(resolveKey(ctx(), key("End", { mod: true, shift: true }))).toMatchObject({
      extend: true,
    });
  });

  it("T-KB-04 PgUp/PgDn step and one window fetch", () => {
    // max(1, floor(400 / 32) − 2) = 10.
    expect(pageStep(400, 32)).toBe(10);
    expect(pageStep(40, 32)).toBe(1);
    expect(pageStep(400, 0)).toBe(1);
    expect(resolveKey(ctx(), key("PageDown"))).toMatchObject({ row: 13 });
    expect(resolveKey(ctx({ rowIndex: 95 }), key("PageDown"))).toMatchObject({ row: 99 });
    expect(resolveKey(ctx(), key("PageUp"))).toMatchObject({ row: 0 });
    expect(resolveKey(header(), key("PageUp"))).toEqual({ type: "noop" });
    // At 1M rows a PgDn is one index jump (the executor scrolls to it: ≤ 1 window fetch).
    expect(resolveKey(ctx({ rowCount: 1_000_000, rowIndex: 500_000 }), key("PageDown"))).toEqual({
      type: "move",
      row: 500_010,
      column: 2,
      extend: false,
    });
  });

  it("T-KB-05 Space toggles", () => {
    expect(resolveKey(ctx(), key(" "))).toEqual({ type: "toggle-row-selection" });
    expect(resolveKey(ctx({ rowKind: "group" }), key(" "))).toEqual({
      type: "toggle-group-selection",
    });
    expect(resolveKey(header({ selectionColumn: true }), key(" "))).toEqual({ type: "select-all" });
    expect(resolveKey(header(), key(" "))).toEqual({ type: "none" });
    expect(resolveKey(ctx(), key(" ", { shift: true }))).toEqual({ type: "range-from-anchor" });
    expect(resolveKey(ctx(), key("Enter", { shift: true }))).toEqual({ type: "range-from-anchor" });
    expect(resolveKey(ctx(), key("a", { mod: true }))).toEqual({ type: "select-all-matching" });
  });

  it("T-KB-06 Enter resolution order", () => {
    // Header: sort cycle (Shift = multi); select-all on the selection column.
    expect(resolveKey(header(), key("Enter"))).toEqual({ type: "sort", multi: false });
    expect(resolveKey(header(), key("Enter", { shift: true }))).toEqual({
      type: "sort",
      multi: true,
    });
    expect(resolveKey(header({ selectionColumn: true }), key("Enter"))).toEqual({
      type: "select-all",
    });
    expect(resolveKey(header({ sortable: false }), key("Enter"))).toEqual({ type: "noop" });
    // Group: fold.
    expect(resolveKey(ctx({ rowKind: "group" }), key("Enter"))).toEqual({ type: "toggle-group" });
    // Cell: edit → inner control → open row.
    expect(resolveKey(ctx({ editable: true, innerControls: 1 }), key("Enter"))).toEqual({
      type: "edit",
      trigger: "enter",
    });
    expect(resolveKey(ctx({ innerControls: 1 }), key("Enter"))).toEqual({ type: "enter-widget" });
    expect(resolveKey(ctx(), key("Enter"))).toEqual({ type: "open-row" });
    expect(resolveKey(ctx({ rowKind: "child" }), key("Enter"))).toEqual({ type: "open-row" });
    // F2 edits when editable; IME composition never acts.
    expect(resolveKey(ctx({ editable: true }), key("F2"))).toEqual({ type: "edit", trigger: "f2" });
    expect(resolveKey(ctx(), key("F2"))).toEqual({ type: "noop" });
    expect(resolveKey(ctx({ composing: true }), key("Enter"))).toEqual({ type: "none" });
    // Editor-first precedence: an open editor swallows every grid shortcut.
    for (const k of ["Enter", "ArrowDown", "Escape", "a", " ", "F2", "Home"]) {
      expect(resolveKey(ctx({ editorOpen: true }), key(k, { mod: k === "a" }))).toEqual({
        type: "none",
      });
    }
    expect(resolveKey(ctx({ menuOpen: true }), key("ArrowDown"))).toEqual({ type: "none" });
  });

  it("T-KB-07 Alt+Down opens menu", () => {
    expect(resolveKey(header(), key("ArrowDown", { alt: true }))).toEqual({
      type: "open-column-menu",
    });
    expect(resolveKey(ctx(), key("ArrowDown", { alt: true }))).toEqual({ type: "none" });
  });

  it("T-KB-08 RTL", () => {
    expect(resolveKey(ctx({ rtl: true }), key("ArrowLeft"))).toMatchObject({ column: 3 });
    expect(resolveKey(ctx({ rtl: true }), key("ArrowRight"))).toMatchObject({ column: 1 });
    expect(resolveKey(ctx({ rtl: true, rowKind: "group" }), key("ArrowLeft"))).toEqual({
      type: "expand-group",
    });
  });

  it("T-KB-09 nested controls tabIndex -1 and widget mode", () => {
    expect(resolveKey(ctx({ innerControls: 2 }), key("Enter"))).toEqual({ type: "enter-widget" });
    expect(resolveKey(ctx({ innerControls: 2 }), key("F2"))).toEqual({ type: "enter-widget" });
    // In widget mode the control owns its keys; Escape (or F2) leaves widget mode first.
    expect(resolveKey(ctx({ widgetMode: true }), key("ArrowDown"))).toEqual({ type: "none" });
    expect(resolveKey(ctx({ widgetMode: true }), key("Enter"))).toEqual({ type: "none" });
    expect(resolveKey(ctx({ widgetMode: true }), key("Escape"))).toEqual({ type: "exit-widget" });
    expect(resolveKey(ctx({ widgetMode: true }), key("F2"))).toEqual({ type: "exit-widget" });
    // Tab always leaves the grid (one tab stop).
    expect(resolveKey(ctx(), key("Tab"))).toEqual({ type: "none" });
  });

  it("T-KB-13 Escape clears range only", () => {
    expect(resolveKey(ctx(), key("Escape"))).toEqual({ type: "escape", clear: "range" });
    expect(resolveKey(ctx({ escape: "clear-range-then-selection" }), key("Escape"))).toEqual({
      type: "escape",
      clear: "range-then-selection",
    });
    expect(resolveKey(ctx({ escape: "none" }), key("Escape"))).toEqual({ type: "none" });
  });

  it("T-KB-15 keyboard context menus and focus return", () => {
    expect(resolveKey(header(), key("ContextMenu"))).toEqual({
      type: "context-menu",
      target: "header",
    });
    expect(resolveKey(ctx(), key("F10", { shift: true }))).toEqual({
      type: "context-menu",
      target: "row",
    });
    expect(resolveKey(ctx({ rowKind: "group" }), key("ContextMenu"))).toEqual({
      type: "context-menu",
      target: "group",
    });
    expect(resolveKey(ctx({ rowKind: "child" }), key("ContextMenu"))).toEqual({
      type: "context-menu",
      target: "row",
    });
    expect(resolveKey(ctx(), key("F10"))).toEqual({ type: "none" });
  });

  it("T-KB-18 state, error and banner rows reachable by keyboard only", () => {
    const control = ctx({ rowKind: "control", rowIndex: 0, rowCount: 1, innerControls: 1 });
    // Header → ArrowDown reaches the control row; Enter runs its primary action.
    expect(resolveKey(header({ rowCount: 1 }), key("ArrowDown"))).toMatchObject({ row: 0 });
    expect(resolveKey(control, key("Enter"))).toEqual({ type: "run-control" });
    // More than one control: Enter enters widget mode.
    expect(resolveKey({ ...control, innerControls: 2 }, key("Enter"))).toEqual({
      type: "enter-widget",
    });
    // Left/Right stay on the one-cell row; Up returns to the header.
    expect(resolveKey(control, key("ArrowLeft"))).toEqual({ type: "noop" });
    expect(resolveKey(control, key("ArrowUp"))).toMatchObject({ row: -1 });
    expect(resolveKey(control, key(" "))).toEqual({ type: "none" });
  });
});

// ── Mounted grid: open row, focus restore, context menu (INV-12, §8.17, E-69, E-132) ──────────

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

interface Item {
  id: string;
  name: string;
  amount: number;
}
const getItemId = (item: Item): string => item.id;
const itemRows = (count: number, from = 0): Item[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `r${from + i}`,
    name: `Item ${from + i}`,
    amount: from + i,
  }));

const hasViewportStub: { restore?: () => void } = {};
beforeAll(() => {
  // happy-dom has no layout: give the Body viewport a size so a window of rows mounts.
  const isViewport = (el: Element): boolean => el.classList?.contains("bmesh-viewport") ?? false;
  const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
  const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return isViewport(this) ? 640 : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return isViewport(this) ? 900 : 0;
    },
  });
  hasViewportStub.restore = () => {
    if (height) Object.defineProperty(HTMLElement.prototype, "clientHeight", height);
    if (width) Object.defineProperty(HTMLElement.prototype, "clientWidth", width);
  };
});
afterAll(() => hasViewportStub.restore?.());
afterEach(() => cleanup());

interface Mounted {
  api: GridApi<Item>;
  adapter: InMemoryAdapter<Item>;
  grid: HTMLElement;
}

const mountItems = async (
  options: {
    rows?: Item[];
    interaction?: Parameters<typeof initGridOptions>[1]["interaction"];
    overlays?: ReactColumnOverlay<Item>[];
    /** What the app puts around the grid. */
    around?: Record<string, string>;
  } = {},
): Promise<Mounted> => {
  const adapter = new InMemoryAdapter<Item>({
    rows: options.rows ?? itemRows(40),
    columns: [
      { id: "name", field: "name", type: "string" },
      { id: "amount", field: "amount", type: "number" },
    ],
    getRowId: getItemId,
  });
  const api = createGrid<Item>({
    selection: scopedSelection(),
    adapter,
    getRowId: getItemId,
    enabled: false,
    ...(options.overlays ? { columns: options.overlays } : {}),
  });
  initGridOptions(api, options.interaction ? { interaction: options.interaction } : {});
  render(
    <div {...options.around}>
      <BMesh api={api} aria-label="Items" />
    </div>,
  );
  await act(async () => {
    api.start();
    await settleReal();
  });
  const grid = document.querySelector<HTMLElement>("[data-bmesh-part='grid']")!;
  return { api, adapter, grid };
};

const rowOf = (rowId: string): HTMLElement =>
  document.querySelector<HTMLElement>(`.bmesh-viewport [data-bmesh-row-id="${rowId}"]`)!;
const cellOf = (rowId: string, columnId: string): HTMLElement =>
  rowOf(rowId).querySelector<HTMLElement>(`[data-bmesh-column-id="${columnId}"]`)!;

/** Real DOM focus on a body cell (what the roving controller and a click both do). */
const focusCell = async (rowId: string, columnId: string): Promise<void> => {
  await act(async () => {
    cellOf(rowId, columnId).focus();
    await settleReal(20);
  });
};

const activeCell = (): { rowId: string | null; columnId: string | null } => {
  const active = document.activeElement;
  return {
    rowId: active?.closest("[data-bmesh-row-id]")?.getAttribute("data-bmesh-row-id") ?? null,
    columnId: active?.getAttribute("data-bmesh-column-id") ?? null,
  };
};

const press = (target: Element, name: string, init: KeyboardEventInit = {}): void => {
  fireEvent.keyDown(target, { key: name, bubbles: true, cancelable: true, ...init });
};

describe("T-KB-01 the Grid is one tab stop (unit part; the browser part is in keyboard.spec.ts)", () => {
  const tabStops = (): HTMLElement[] =>
    Array.from(document.querySelectorAll<HTMLElement>("[data-bmesh-root] *")).filter(
      (element) => element.tabIndex >= 0 && !element.hasAttribute("disabled"),
    );

  it("holds exactly one tabbable element, the first header cell, and keeps one as focus roves", async () => {
    await mountItems({
      overlays: [
        {
          id: "name",
          renderCell: ({ value }) => (
            <>
              <span>{String(value)}</span>
              <button type="button">go</button>
            </>
          ),
        },
      ],
    });
    expect(tabStops()).toHaveLength(1);
    expect(tabStops()[0]?.getAttribute("role")).toBe("columnheader");
    expect(document.querySelector(".bmesh-viewport")?.getAttribute("tabindex")).toBe("-1");
    // Nested controls are never stops.
    expect(rowOf("r1").querySelector("button")?.tabIndex).toBe(-1);

    await focusCell("r3", "amount");
    expect(tabStops()).toHaveLength(1);
    expect(tabStops()[0]).toBe(cellOf("r3", "amount"));
    await act(async () => {
      press(document.activeElement!, "ArrowDown");
    });
    expect(tabStops()).toHaveLength(1);
    expect(tabStops()[0]).toBe(cellOf("r4", "amount"));
  });
});

describe("T-KB-27 what the app puts around the grid does not take its keys and clicks", () => {
  it.each([{ role: "dialog" }, { role: "menu" }, { "data-bmesh-interactive": "" }])(
    "inside %o arrow keys move the focus and a click opens the row",
    async (around) => {
      const { api } = await mountItems({ around, interaction: { rowClick: "open" } });
      await focusCell("r1", "name");
      await act(async () => press(document.activeElement!, "ArrowDown"));
      expect(activeCell()).toEqual({ rowId: "r2", columnId: "name" });
      await act(async () => void fireEvent.click(cellOf("r3", "amount")));
      expect(interactionOf(api).getOpenRow()).toBe("r3");
    },
  );

  it("a dialog or a menu inside a cell still owns its keys", async () => {
    await mountItems({
      around: { role: "dialog" },
      overlays: [
        { id: "name", renderCell: () => <div role="menu" tabIndex={-1} className="own" /> },
      ],
    });
    await focusCell("r1", "amount");
    await act(async () => press(rowOf("r1").querySelector(".own")!, "ArrowDown"));
    expect(activeCell()).toEqual({ rowId: "r1", columnId: "amount" });
  });
});

describe("T-KB-02 an off-window move survives a slow response", () => {
  it("lands on the target when its rows arrive after the re-assert limit (1 s)", async () => {
    const { api, adapter, grid } = await mountItems({ rows: itemRows(5_000) });
    await focusCell("r0", "name");
    const scroller = grid.querySelector<HTMLElement>(".bmesh-viewport")!;
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const getRows = adapter.getRows.bind(adapter);
    let held = 0;
    adapter.getRows = async (query, ctx) => {
      held += 1;
      await gate;
      return getRows(query, ctx);
    };
    await act(async () => {
      press(document.activeElement!, "End", { ctrlKey: true });
      fireEvent.scroll(scroller); // happy-dom does not fire scroll for a scrollTop write
      await settleReal(1_300);
    });
    expect(held).toBeGreaterThan(0);
    expect(api.getRow("r4999")).toBeUndefined(); // still loading, past the limit
    await act(async () => {
      release();
      await settleReal(200);
    });
    expect(activeCell().rowId).toBe("r4999");
  });
});

describe("T-KB-11 click and Enter open the row, with the exclusions (R-PRO-24, §8.17)", () => {
  const openLog = async (rows?: Item[]) => {
    const mounted = await mountItems({
      ...(rows ? { rows } : {}),
      interaction: { rowClick: "open" },
      overlays: [
        {
          id: "name",
          renderCell: ({ value }) => (
            <>
              <span>{String(value)}</span>
              <button type="button" data-testid="inner">
                go
              </button>
            </>
          ),
        },
      ],
    });
    const events: { rowId: string; source: string }[] = [];
    interactionOf(mounted.api).events.openRow.subscribe((event) => events.push(event));
    return { ...mounted, events };
  };

  it("a click opens the row with aria-current and the open class; the selection is untouched", async () => {
    const { api, events } = await openLog();
    await act(async () => {
      fireEvent.click(cellOf("r3", "amount"), { detail: 1 });
    });
    expect(events).toEqual([{ rowId: "r3", source: "click" }]);
    expect(interactionOf(api).getOpenRow()).toBe("r3");
    expect(rowOf("r3").getAttribute("aria-current")).toBe("true");
    expect(rowOf("r3").classList.contains("bmesh-row-open")).toBe(true);
    expect(api.getSelection().base).toBe("none");
    expect(api.getSelection().include.size).toBe(0);
    // Opening another row moves the marker.
    await act(async () => {
      fireEvent.click(cellOf("r5", "amount"), { detail: 1 });
    });
    expect(rowOf("r3").hasAttribute("aria-current")).toBe(false);
    expect(rowOf("r5").getAttribute("aria-current")).toBe("true");
  });

  it("does not open with Shift, on a double-click, on an interactive target or with a multi-cell range", async () => {
    const { api, events } = await openLog();
    await act(async () => {
      fireEvent.click(cellOf("r3", "amount"), { detail: 1, shiftKey: true });
      fireEvent.click(cellOf("r4", "amount"), { detail: 2 });
      fireEvent.click(rowOf("r6").querySelector<HTMLElement>("[data-testid='inner']")!, {
        detail: 1,
      });
    });
    expect(events).toEqual([]);
    expect(interactionOf(api).getOpenRow()).toBeUndefined();

    // A multi-cell range suppresses opening; a single-cell range does not.
    await act(async () => {
      api.setCellRanges([
        { anchor: { rowId: "r1", columnId: "name" }, focus: { rowId: "r2", columnId: "amount" } },
      ]);
    });
    await act(async () => {
      fireEvent.click(cellOf("r7", "amount"), { detail: 1 });
    });
    expect(events).toEqual([]);
    await act(async () => {
      api.setCellRanges([
        { anchor: { rowId: "r1", columnId: "name" }, focus: { rowId: "r1", columnId: "name" } },
      ]);
    });
    await act(async () => {
      fireEvent.click(cellOf("r7", "amount"), { detail: 1 });
    });
    expect(events).toEqual([{ rowId: "r7", source: "click" }]);
  });

  it("Enter on a non-editable cell without an inner control opens the row; with one it does not", async () => {
    const { api, events } = await openLog();
    await focusCell("r8", "amount");
    await act(async () => {
      press(document.activeElement!, "Enter");
    });
    expect(events).toEqual([{ rowId: "r8", source: "enter" }]);
    expect(rowOf("r8").getAttribute("aria-current")).toBe("true");
    expect(api.getSnapshot().focusedCell).toEqual({ rowId: "r8", columnId: "amount" });

    // The `name` cell holds a button: Enter enters it instead of opening another row.
    await focusCell("r9", "name");
    await act(async () => {
      press(document.activeElement!, "Enter");
    });
    expect(events).toHaveLength(1);
    expect(interactionOf(api).getOpenRow()).toBe("r8");
  });

  it("does not open when the policy is not 'open' (the click replaces the selection)", async () => {
    const mounted = await mountItems({ interaction: { rowClick: "replace" } });
    const events: unknown[] = [];
    interactionOf(mounted.api).events.openRow.subscribe((event) => events.push(event));
    await act(async () => {
      fireEvent.click(cellOf("r2", "amount"), { detail: 1 });
    });
    expect(events).toEqual([]);
    expect([...mounted.api.getSelection().include.keys()]).toEqual(["r2"]);
  });
});

describe("T-KB-12 focus is restored by row id (INV-12)", () => {
  it("keeps the focused row id focused when a sort moves it inside the window", async () => {
    const { api } = await mountItems({ rows: itemRows(25) });
    await focusCell("r5", "amount");
    expect(activeCell()).toEqual({ rowId: "r5", columnId: "amount" });
    await act(async () => {
      api.setSort([{ field: "amount", direction: "desc" }]);
      await settleReal(60);
    });
    expect(activeCell()).toEqual({ rowId: "r5", columnId: "amount" });
    expect(document.activeElement).not.toBe(document.body);
    expect(api.getSnapshot().focusedCell).toEqual({ rowId: "r5", columnId: "amount" });
    // The cell moved with its row: r5 sits at its new position, not its old one.
    expect(Number(rowOf("r5").getAttribute("aria-rowindex"))).toBe(2 + 19);
  });

  it("a sort that moves the focused row off the loaded window never overlays another row", async () => {
    const { api } = await mountItems(); // 40 rows, ~30 mounted
    await focusCell("r5", "amount");
    await act(async () => {
      api.setSort([{ field: "amount", direction: "desc" }]);
      await settleReal(60);
    });
    // The row's new position is unknown, so it is not kept at its stale index (INV-12: same id if
    // present, else the same index clamped): every mounted row has its own aria-rowindex and
    // focus is on a defined cell.
    const indices = Array.from(
      document.querySelectorAll(".bmesh-viewport [data-bmesh-row-id]"),
    ).map((row) => row.getAttribute("aria-rowindex"));
    expect(new Set(indices).size).toBe(indices.length);
    expect(activeCell().rowId).not.toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("follows the row id through a data refresh that reorders rows", async () => {
    const { api, adapter } = await mountItems({ rows: itemRows(25) });
    await focusCell("r5", "name");
    await act(async () => {
      adapter.setData([...itemRows(25)].reverse());
      await api.refetch();
      await settleReal(60);
    });
    expect(activeCell()).toEqual({ rowId: "r5", columnId: "name" });
    expect(document.activeElement).not.toBe(document.body);
  });
});

describe("T-KB-14 focus after delete or refresh (INV-12, E-132)", () => {
  it("goes to the same row id when it survives a refresh", async () => {
    const { api, adapter } = await mountItems();
    await focusCell("r7", "amount");
    await act(async () => {
      adapter.setData(itemRows(40).filter((row) => row.id !== "r2")); // a row above is removed
      await api.refetch();
      await settleReal(60);
    });
    expect(activeCell()).toEqual({ rowId: "r7", columnId: "amount" });
  });

  it("goes to the same index, clamped, when the focused row is deleted; never to <body>", async () => {
    const { api, adapter } = await mountItems();
    await focusCell("r7", "amount");
    await act(async () => {
      adapter.setData(itemRows(40).filter((row) => row.id !== "r7"));
      await api.refetch();
      await settleReal(60);
    });
    // Index 7 now holds the old r8.
    expect(activeCell()).toEqual({ rowId: "r8", columnId: "amount" });
    expect(document.activeElement).not.toBe(document.body);

    // Delete everything from the focused row to the end: focus clamps to the new last row.
    await act(async () => {
      adapter.setData(itemRows(5));
      await api.refetch();
      await settleReal(60);
    });
    expect(activeCell()).toEqual({ rowId: "r4", columnId: "amount" });
    expect(document.activeElement).not.toBe(document.body);
    // Exactly one tab stop survives.
    const stops = Array.from(document.querySelectorAll<HTMLElement>("[data-bmesh-root] *")).filter(
      (el) => el.tabIndex >= 0,
    );
    expect(stops).toHaveLength(1);
  });

  it("stays in its place when a live change gives the focused row a new id", async () => {
    const { api, adapter } = await mountItems();
    let push: PatchObserver<Item> | undefined;
    const subscribe = adapter.subscribe.bind(adapter);
    adapter.subscribe = (observer) => ((push = observer), subscribe(observer));
    await act(async () => {
      api.stop();
      api.start(); // subscribes again
      await settleReal(60);
    });
    await focusCell("r7", "amount");
    const previousRow = itemRows(40)[7]!;
    const row = { ...previousRow, id: "real", name: "from the server" };
    const getRows = adapter.getRows.bind(adapter);
    adapter.getRows = async (query, ctx) => {
      const answer = await getRows(query, ctx);
      if (!answer.ok || answer.value.kind !== "flat") return answer;
      const rows = answer.value.rows.map((each) => (each.id === "r7" ? row : each));
      return { ok: true, value: { ...answer.value, rows } };
    };
    await act(async () => {
      push!.onPatches!([
        {
          kind: "row-update",
          rowId: "r7",
          previousRow,
          row,
        },
      ]);
      await settleReal(60);
    });
    expect(activeCell()).toEqual({ rowId: "real", columnId: "amount" });
    expect(cellOf("real", "name").textContent).toBe("from the server");
    expect(document.querySelector('[data-bmesh-row-id="r7"]')).toBeNull();
  });

  it("falls back to a header cell when every row is gone", async () => {
    const { api, adapter } = await mountItems();
    await focusCell("r3", "name");
    await act(async () => {
      adapter.setData([]);
      await api.refetch();
      await settleReal(60);
    });
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.getAttribute("role")).toBe("columnheader");
  });
});

describe("T-KB-16 a context menu preserves the selection (D-22, E-69)", () => {
  const selectionIds = (api: GridApi<Item>): string[] => {
    const selection = api.getSnapshot().selection;
    return selection.base === "none" ? [...selection.include.keys()].sort() : [];
  };

  it("right-click on an unselected row leaves an explicit selection unchanged and notifies", async () => {
    const { api } = await mountItems();
    const menus: { rowId: string; columnId: string }[] = [];
    api.events.cellContextMenu.subscribe((event) => menus.push(event));
    await act(async () => {
      api.setSelection(Sel.fromIds(["r1", "r2"]));
    });
    const before = api.getSnapshot().selection;
    await act(async () => {
      fireEvent.contextMenu(cellOf("r5", "amount"), { clientX: 10, clientY: 10 });
    });
    expect(menus).toEqual([expect.objectContaining({ rowId: "r5", columnId: "amount" })]);
    expect(api.getSnapshot().selection).toBe(before);
    expect(selectionIds(api)).toEqual(["r1", "r2"]);
  });

  it("right-click leaves an all-matching (filter-described) selection untouched", async () => {
    const { api } = await mountItems();
    const all = Sel.selectAll(Sel.empty({}, []));
    await act(async () => {
      api.setSelection(all);
    });
    const before = api.getSnapshot().selection;
    await act(async () => {
      fireEvent.contextMenu(cellOf("r6", "amount"));
    });
    expect(api.getSnapshot().selection).toBe(before);
    expect(api.getSnapshot().selection.base).toBe("all");
  });

  it("the keyboard (ContextMenu, Shift+F10) opens the menu without touching the selection", async () => {
    const { api } = await mountItems();
    const menus: string[] = [];
    api.events.cellContextMenu.subscribe((event) => menus.push(event.rowId));
    await act(async () => {
      api.setSelection(Sel.fromIds(["r1"]));
    });
    const before = api.getSnapshot().selection;
    await focusCell("r4", "amount");
    await act(async () => {
      press(document.activeElement!, "ContextMenu");
      press(document.activeElement!, "F10", { shiftKey: true });
    });
    expect(menus).toEqual(["r4", "r4"]);
    expect(api.getSnapshot().selection).toBe(before);
  });

  it("only the opt-in 'select-if-unselected' policy selects the row first", async () => {
    const { api } = await mountItems({
      interaction: { contextMenuSelection: "select-if-unselected" },
    });
    await act(async () => {
      api.setSelection(Sel.fromIds(["r1"]));
    });
    await act(async () => {
      fireEvent.contextMenu(cellOf("r5", "amount"));
    });
    expect(selectionIds(api)).toEqual(["r5"]);
  });
});
