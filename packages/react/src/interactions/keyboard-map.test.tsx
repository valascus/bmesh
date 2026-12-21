import { describe, expect, it } from "vitest";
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
  parentRowIndex: undefined,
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

describe("P2 keyboard and focus (pending)", () => {
  it.todo("T-KB-01 one tab stop");
  it.todo("T-KB-10 focused row retained");
  it.todo("T-KB-11 click/Enter open row and exclusions");
  it.todo("T-KB-12 focus restore by row id");
  it.todo("T-KB-14 focus after delete/refresh");
  it.todo("T-KB-16 context menu preserves selection");
});
