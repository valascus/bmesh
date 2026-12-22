/**
 * Keyboard map (master plan §8.20, R-PRO-18). PURE: `resolveKey(ctx, chord)` turns a key chord in
 * a focus context into one `GridCommand`; the command executor (`use-grid-interactions.ts`)
 * performs it. No DOM, no api, no React: every branch of the §8.20 table is unit-testable.
 *
 * Index space: the header row is row −1; body rows are 0..rowCount−1 in roving order (the banner
 * row first when present, then the data/group/child rows, then a state row when there are no data
 * rows). Skeleton rows are never in the roving order.
 */
import type { EscapePolicy } from "@bmesh/core";

export interface KeyChord {
  readonly key: string;
  readonly shift: boolean;
  /** Ctrl on Windows/Linux, Cmd on macOS. */
  readonly mod: boolean;
  readonly alt: boolean;
}

export type FocusTarget =
  | { readonly kind: "header"; readonly columnId: string }
  | { readonly kind: "cell"; readonly rowId: string; readonly columnId: string }
  | { readonly kind: "control-row"; readonly rowKey: string };

/** What the focused row is. "control" = banner / state / error row (one cell, §8.20). */
export type FocusRowKind = "header" | "data" | "group" | "child" | "control";

export interface KeyContext {
  readonly rowKind: FocusRowKind;
  /** −1 = header row. */
  readonly rowIndex: number;
  readonly columnIndex: number;
  readonly rowCount: number;
  readonly columnCount: number;
  /** Viewport height and row height in px (PageUp/PageDown step). */
  readonly viewportHeight: number;
  readonly rowHeight: number;
  readonly rtl: boolean;
  /** An editor is open (editor-first precedence: it swallows grid shortcuts). */
  readonly editorOpen: boolean;
  /** A menu or popover is open (it handles its own keys). */
  readonly menuOpen: boolean;
  /** Focus is inside a nested control of the cell (widget mode). */
  readonly widgetMode: boolean;
  /** The focused cell's column is the selection column. */
  readonly selectionColumn: boolean;
  /** Header: the focused column can be sorted. */
  readonly sortable: boolean;
  /** Data cell: the one `canEdit` gate. */
  readonly editable: boolean;
  /** The cell holds nested interactive controls (count; control rows: their actions). */
  readonly innerControls: number;
  /** Group row: expanded. Data row: detail expanded. */
  readonly expanded: boolean;
  /** Data row: a detail row can be toggled. */
  /** The active cell holds a child-rows chevron. */
  readonly treeToggle?: boolean;
  readonly hasDetail: boolean;
  /** Group/child row: it sits inside a group. */
  readonly hasParentGroup: boolean;
  readonly escape: EscapePolicy;
  /** Text input composition in progress (IME): Enter never commits/acts. */
  readonly composing: boolean;
}

export type ContextMenuKind = "header" | "row" | "group";

export type GridCommand =
  /** Not a grid key here: the browser (or the editor / menu / control) handles it. */
  | { readonly type: "none" }
  /** Handled with no effect (preventDefault only), e.g. Ctrl+C on a header. */
  | { readonly type: "noop" }
  | {
      readonly type: "move";
      readonly row: number;
      readonly column: number;
      readonly extend: boolean;
    }
  | { readonly type: "sort"; readonly multi: boolean }
  | { readonly type: "select-all" }
  | { readonly type: "select-all-matching" }
  | { readonly type: "toggle-row-selection" }
  | { readonly type: "toggle-group-selection" }
  | { readonly type: "range-from-anchor" }
  | { readonly type: "expand-group" }
  | { readonly type: "collapse-group" }
  | { readonly type: "toggle-group" }
  | { readonly type: "focus-parent-group" }
  | { readonly type: "toggle-detail" }
  | { readonly type: "edit"; readonly trigger: "enter" | "f2" }
  | { readonly type: "enter-widget" }
  | { readonly type: "exit-widget" }
  | { readonly type: "toggle-children" }
  | { readonly type: "open-row" }
  | { readonly type: "run-control" }
  | { readonly type: "copy" }
  | { readonly type: "escape"; readonly clear: "range" | "range-then-selection" }
  | { readonly type: "open-column-menu" }
  | { readonly type: "context-menu"; readonly target: ContextMenuKind };

const NONE: GridCommand = /* @__PURE__ */ Object.freeze({ type: "none" });
const NOOP: GridCommand = /* @__PURE__ */ Object.freeze({ type: "noop" });

/** PageUp/PageDown step: max(1, floor(viewport / rowHeight) − 2) rows. */
export const pageStep = (viewportHeight: number, rowHeight: number): number =>
  rowHeight > 0 ? Math.max(1, Math.floor(viewportHeight / rowHeight) - 2) : 1;

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

const lastColumn = (ctx: KeyContext): number => Math.max(0, ctx.columnCount - 1);

const move = (ctx: KeyContext, row: number, column: number, extend: boolean): GridCommand => {
  const nextRow = clamp(row, -1, ctx.rowCount - 1);
  const nextColumn = clamp(column, 0, lastColumn(ctx));
  if (nextRow === ctx.rowIndex && nextColumn === ctx.columnIndex) return NOOP;
  return { type: "move", row: nextRow, column: nextColumn, extend };
};

/** Normalises a chord (RTL swaps Left/Right). */
const logicalKey = (ctx: KeyContext, key: string): string => {
  if (!ctx.rtl) return key;
  if (key === "ArrowLeft") return "ArrowRight";
  if (key === "ArrowRight") return "ArrowLeft";
  return key;
};

const isNavigationKey = (key: string): boolean =>
  key === "ArrowUp" ||
  key === "ArrowDown" ||
  key === "ArrowLeft" ||
  key === "ArrowRight" ||
  key === "Home" ||
  key === "End" ||
  key === "PageUp" ||
  key === "PageDown";

const navigate = (ctx: KeyContext, key: string, mod: boolean, extend: boolean): GridCommand => {
  const { rowIndex: row, columnIndex: column } = ctx;
  const inBody = ctx.rowKind !== "header";
  switch (key) {
    case "ArrowUp":
      return move(ctx, row - 1, column, extend);
    case "ArrowDown":
      return ctx.rowCount === 0 ? NOOP : move(ctx, row + 1, column, extend);
    case "ArrowLeft":
      if (ctx.rowKind === "control") return NOOP;
      return move(ctx, row, column - 1, extend);
    case "ArrowRight":
      if (ctx.rowKind === "control") return NOOP;
      return move(ctx, row, column + 1, extend);
    case "Home":
      if (mod) return move(ctx, ctx.rowCount > 0 ? 0 : -1, 0, extend);
      return move(ctx, row, 0, extend);
    case "End":
      if (mod) return move(ctx, ctx.rowCount - 1, lastColumn(ctx), extend);
      return move(ctx, row, lastColumn(ctx), extend);
    case "PageUp": {
      if (!inBody) return NOOP;
      return move(
        ctx,
        Math.max(0, row - pageStep(ctx.viewportHeight, ctx.rowHeight)),
        column,
        extend,
      );
    }
    case "PageDown": {
      if (ctx.rowCount === 0) return NOOP;
      return move(ctx, row + pageStep(ctx.viewportHeight, ctx.rowHeight), column, extend);
    }
    default:
      return NONE;
  }
};

const resolveHeader = (ctx: KeyContext, chord: KeyChord, key: string): GridCommand => {
  if (key === "ArrowDown" && chord.alt) return { type: "open-column-menu" };
  if (isNavigationKey(key)) return chord.shift ? NOOP : navigate(ctx, key, chord.mod, false);
  switch (key) {
    case "Enter":
      if (ctx.composing) return NONE;
      if (ctx.selectionColumn) return chord.shift ? NOOP : { type: "select-all" };
      return ctx.sortable ? { type: "sort", multi: chord.shift } : NOOP;
    case " ":
      return ctx.selectionColumn && !chord.shift ? { type: "select-all" } : NONE;
    default:
      return NONE;
  }
};

const resolveBody = (ctx: KeyContext, chord: KeyChord, key: string): GridCommand => {
  const kind = ctx.rowKind;
  if (isNavigationKey(key)) {
    if (chord.alt) return NONE;
    // Child rows: Right expands and Left collapses on the chevron cell; Left on a line goes up.
    if (!chord.shift && !chord.mod) {
      if (ctx.treeToggle && key === (ctx.expanded ? "ArrowLeft" : "ArrowRight")) {
        return { type: "toggle-children" };
      }
      if (kind === "child" && ctx.hasParentGroup && key === "ArrowLeft") {
        return { type: "focus-parent-group" };
      }
    }
    // Group rows: Left collapses (or moves to the parent), Right expands.
    if (kind === "group" && !chord.shift && !chord.mod) {
      if (key === "ArrowRight") return ctx.expanded ? NOOP : { type: "expand-group" };
      if (key === "ArrowLeft") {
        if (ctx.expanded) return { type: "collapse-group" };
        return ctx.hasParentGroup ? { type: "focus-parent-group" } : NOOP;
      }
    }
    if (kind === "data" && ctx.hasDetail && !chord.shift && !chord.mod) {
      if (key === "ArrowRight" && !ctx.expanded) {
        return { type: "toggle-detail" };
      }
      if (key === "ArrowLeft" && ctx.expanded) {
        return { type: "toggle-detail" };
      }
    }
    const extend = chord.shift && kind !== "control";
    return navigate(ctx, key, chord.mod, extend);
  }

  switch (key) {
    case "Enter": {
      if (ctx.composing) return NONE;
      if (kind === "control") {
        return ctx.innerControls > 1 ? { type: "enter-widget" } : { type: "run-control" };
      }
      if (kind === "group") return chord.shift ? NOOP : { type: "toggle-group" };
      if (chord.shift) return kind === "data" ? { type: "range-from-anchor" } : NOOP;
      if (kind === "data" && ctx.editable) return { type: "edit", trigger: "enter" };
      if (ctx.treeToggle) return { type: "toggle-children" };
      if (ctx.innerControls > 0) return { type: "enter-widget" };
      return { type: "open-row" };
    }
    case "F2":
      if (kind !== "data") return NONE;
      if (ctx.editable) return { type: "edit", trigger: "f2" };
      return ctx.innerControls > 0 ? { type: "enter-widget" } : NOOP;
    case " ":
      if (chord.mod || chord.alt) return NONE;
      if (kind === "data") {
        return chord.shift ? { type: "range-from-anchor" } : { type: "toggle-row-selection" };
      }
      if (kind === "group") return chord.shift ? NOOP : { type: "toggle-group-selection" };
      return NONE;
    default:
      return NONE;
  }
};

/** §8.20: one key map for header and body. Exhaustive over the table; everything else is "none". */
export const resolveKey = (ctx: KeyContext, chord: KeyChord): GridCommand => {
  // Precedence: open editor → open menu/popover → widget mode → grid.
  if (ctx.editorOpen || ctx.menuOpen) return NONE;
  if (ctx.widgetMode) {
    return chord.key === "Escape" || chord.key === "F2" ? { type: "exit-widget" } : NONE;
  }
  const key = logicalKey(ctx, chord.key);

  if (key === "Tab") return NONE; // leave the grid (one tab stop)

  if (chord.mod && !chord.alt) {
    const lower = key.toLowerCase();
    if (lower === "a") return { type: "select-all-matching" };
    if (lower === "c")
      return ctx.rowKind === "header" || ctx.rowKind === "control" ? NOOP : { type: "copy" };
  }

  if (key === "ContextMenu" || (key === "F10" && chord.shift)) {
    switch (ctx.rowKind) {
      case "header":
        return { type: "context-menu", target: "header" };
      case "group":
        return { type: "context-menu", target: "group" };
      case "control":
        return NONE;
      default:
        return { type: "context-menu", target: "row" };
    }
  }

  if (key === "Escape") {
    if (ctx.escape === "none") return NONE;
    return {
      type: "escape",
      clear: ctx.escape === "clear-range-then-selection" ? "range-then-selection" : "range",
    };
  }

  return ctx.rowKind === "header" ? resolveHeader(ctx, chord, key) : resolveBody(ctx, chord, key);
};

/** The chord of a DOM keyboard event (`mod` = Ctrl or Cmd). */
export const chordOf = (event: {
  readonly key: string;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
}): KeyChord => ({
  key: event.key,
  shift: event.shiftKey,
  mod: event.ctrlKey || event.metaKey,
  alt: event.altKey,
});
