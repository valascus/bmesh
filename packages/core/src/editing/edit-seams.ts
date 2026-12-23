/**
 * Editing render seams (master plan §7.16, phase v2-02): the contract the editing package codes
 * against, plus the runtime (`createEditSeams`, attached from outside via `editSeamsOf(api)` like
 * `geometryOf`). `GridApi` gains `startEdit` = `EditSeams.startEdit` when create-grid wires it.
 */
import { err, gridError, ok, type AdapterResult } from "../adapter/errors";
import type { GridApi } from "../grid/grid-api";
import { interactionOf } from "../interaction/open-row";

export type EditTrigger = "enter" | "f2" | "dblclick" | "double-tap" | "type" | "delete" | "api";
export type EditPhase = "editing" | "saving" | "error"; // no state = idle
export interface CellEditState {
  readonly rowId: string;
  readonly columnId: string;
  readonly phase: EditPhase;
  /** The user's unsaved value: shown in "saving"/"error", seeds the editor on reopen. */
  readonly draft?: unknown;
  readonly error?: string; // validation or server text
  readonly token: number;
}
export type EditRejectReason =
  | "no-controller"
  | "column-not-editable"
  | "row-locked"
  | "not-a-data-row"
  | "controller-declined";
export interface EditorBinding<TRow> {
  readonly row: TRow;
  readonly value: unknown;
  readonly error: string | undefined;
  readonly disabled: boolean;
  setValue(value: unknown): void;
  setField(columnId: string, value: unknown): void;
  commit(): void;
  cancel(): void;
}
export interface EditController<TRow> {
  canEdit(rowId: string, columnId: string): boolean; // sync, pure
  /** true = consumed: an editor is now open on that cell. */
  activate(rowId: string, columnId: string, trigger: EditTrigger, seed?: string): boolean;
  bind(rowId: string, columnId: string): EditorBinding<TRow>;
}
export interface EditSeams<TRow> {
  getCellEditState(rowId: string, columnId: string): CellEditState | undefined;
  subscribeCellEdit(rowId: string, columnId: string, cb: () => void): () => void;
  /** Single writer: the attached controller. undefined clears. Notifies only that cell. */
  setCellEditState(
    rowId: string,
    columnId: string,
    state: Omit<CellEditState, "rowId" | "columnId"> | undefined,
  ): void;
  /** One controller per grid; a second attach returns err({ kind: "validation" }). */
  attachEditController(controller: EditController<TRow>): AdapterResult<() => void>;
  /** The one gate: column.editable(row) ∧ ¬isRowLocked(row) ∧ data row ∧ controller attached ∧ controller.canEdit. */
  canEdit(rowId: string, columnId: string): boolean;
  /** api.startEdit. Same gate; on failure emits events.editRejected and returns err. */
  startEdit(rowId: string, columnId: string): AdapterResult<void>;
  /** Rows with an OPEN editor only (cell mode ≤ 1; row mode = rows being edited). */
  getRetainedRowIds(): ReadonlySet<string>;
  /** Draft band registration; draft rows are outside the Query (INV-18). */
  attachDraftSource(source: DraftSource<TRow> | undefined): void;
}

/**
 * Host owns values and validation (react-hook-form, or createDraftStore). Declared here because
 * `EditSeams.attachDraftSource` needs it and core must not depend on the editing package
 * (§7.16 places it in `packages/editing/src/types.ts`, which re-exports this type).
 */
export interface DraftSource<TRow> {
  getRowIds(): readonly string[];
  getRow(rowId: string): TRow;
  setField(rowId: string, columnId: string, value: unknown): void;
  /** Resolving false keeps the row editing. */
  validateRow(rowId: string): Promise<boolean> | boolean;
  validateAll?(): Promise<boolean> | boolean;
  getErrors(rowId: string): Readonly<Record<string, string>>;
  getRootError?(): string | undefined;
  subscribe(listener: () => void): () => void;
  /** Per-row subscription; createDraftStore implements it so PF-TYPE holds at 500 drafts. */
  subscribeRow?(rowId: string, listener: () => void): () => void;
  restoreRow(rowId: string, snapshot: TRow): void;
  insert?(index: number, row: TRow): string;
  duplicate?(rowId: string): string;
  remove?(rowId: string): void;
  isEmpty?(rowId: string): boolean;
  /** min/max rows (form tables). */
  readonly limits?: { readonly min?: number; readonly max?: number };
}

// ─── Runtime ──────────────────────────────────────────────────────────────────

export interface EditSeamsRuntime<TRow> extends EditSeams<TRow> {
  /** The row-lock predicate from `InteractionOptions.isRowLocked` (shared with actions/bulk). */
  setRowLockedPredicate(predicate: ((row: TRow) => boolean) | undefined): void;
  /** Why the gate refuses, or undefined when the cell can be edited. */
  rejectReason(rowId: string, columnId: string): EditRejectReason | undefined;
  /**
   * The shell's activation path (Enter, F2, double-click, typing). Same gate as `startEdit`; on
   * failure emits `editRejected` with the trigger. Returns true when an editor opened.
   */
  activate(rowId: string, columnId: string, trigger: EditTrigger, seed?: string): boolean;
  hasController(): boolean;
  /** Runs it once no editor is open on the row: a mark, or a save that is running, holds nothing up. */
  whenClosed(rowId: string, run: () => void): void;
  getDraftSource(): DraftSource<TRow> | undefined;
}

const cellKey = (rowId: string, columnId: string): string => `${rowId}\u0000${columnId}`;

export const createEditSeams = <TRow>(api: GridApi<TRow>): EditSeamsRuntime<TRow> => {
  const states = new Map<string, CellEditState>();
  const waiting = new Map<string, () => void>();
  const listeners = new Map<string, Set<() => void>>();
  const retained = new Map<string, number>();
  let retainedView: ReadonlySet<string> = new Set();
  let controller: EditController<TRow> | undefined;
  let draftSource: DraftSource<TRow> | undefined;
  let isRowLocked: ((row: TRow) => boolean) | undefined;

  const notifyCell = (key: string): void => {
    const set = listeners.get(key);
    if (set === undefined) return;
    for (const listener of Array.from(set)) listener();
  };

  const columnEditable = (columnId: string, row: TRow): boolean => {
    const column = api.getNormalizedColumns().find((c) => c.id === columnId);
    if (column === undefined || column.kind !== "schema") return false;
    const editable = column.column.editable;
    if (typeof editable === "function") return editable(row);
    return editable === true;
  };

  const rejectReason = (rowId: string, columnId: string): EditRejectReason | undefined => {
    const renderRow = api.getRenderRow(rowId);
    const row = api.getRow(rowId);
    if ((renderRow !== undefined && renderRow.kind !== "data") || row === undefined) {
      return "not-a-data-row";
    }
    if (!columnEditable(columnId, row)) return "column-not-editable";
    if (isRowLocked?.(row) === true) return "row-locked";
    if (controller === undefined) return "no-controller";
    if (!controller.canEdit(rowId, columnId)) return "controller-declined";
    return undefined;
  };

  const activate = (
    rowId: string,
    columnId: string,
    trigger: EditTrigger,
    seed?: string,
  ): boolean => {
    const reason = rejectReason(rowId, columnId);
    if (reason !== undefined || controller === undefined) {
      interactionOf(api).emitEditRejected({
        rowId,
        columnId,
        reason: reason ?? "no-controller",
        trigger,
      });
      return false;
    }
    const consumed = controller.activate(rowId, columnId, trigger, seed);
    if (consumed) interactionOf(api).emitCellActivate({ rowId, columnId, trigger });
    else {
      interactionOf(api).emitEditRejected({
        rowId,
        columnId,
        reason: "controller-declined",
        trigger,
      });
    }
    return consumed;
  };

  const runClosed = (): void => {
    for (const [rowId, run] of waiting) {
      const isOpen = (state: CellEditState): boolean =>
        state.rowId === rowId && state.phase === "editing";
      if ([...states.values()].some(isOpen)) continue;
      waiting.delete(rowId);
      run();
    }
  };

  return {
    getCellEditState: (rowId, columnId) => states.get(cellKey(rowId, columnId)),
    subscribeCellEdit(rowId, columnId, cb) {
      const key = cellKey(rowId, columnId);
      let set = listeners.get(key);
      if (set === undefined) {
        set = new Set();
        listeners.set(key, set);
      }
      set.add(cb);
      return () => {
        set.delete(cb);
        if (set.size === 0) listeners.delete(key);
      };
    },
    setCellEditState(rowId, columnId, state) {
      // Single writer: only an attached controller edits cell state.
      if (controller === undefined) return;
      const key = cellKey(rowId, columnId);
      const previous = states.get(key);
      if (state === undefined) {
        if (previous === undefined) return;
        states.delete(key);
      } else {
        states.set(key, { ...state, rowId, columnId });
      }
      const wasOpen = previous !== undefined;
      const isOpen = state !== undefined;
      if (wasOpen !== isOpen) {
        const count = (retained.get(rowId) ?? 0) + (isOpen ? 1 : -1);
        if (count > 0) retained.set(rowId, count);
        else retained.delete(rowId);
        retainedView = new Set(retained.keys());
      }
      notifyCell(key);
      runClosed();
    },
    attachEditController(next) {
      if (controller !== undefined) {
        return err(gridError("validation", "An edit controller is already attached to this grid."));
      }
      controller = next;
      return ok(() => {
        if (controller !== next) return;
        controller = undefined;
        const keys = Array.from(states.keys());
        states.clear();
        retained.clear();
        retainedView = new Set();
        for (const key of keys) notifyCell(key);
        runClosed();
      });
    },
    canEdit: (rowId, columnId) => rejectReason(rowId, columnId) === undefined,
    startEdit(rowId, columnId) {
      const reason = rejectReason(rowId, columnId);
      if (reason !== undefined) {
        interactionOf(api).emitEditRejected({ rowId, columnId, reason, trigger: "api" });
        return err(gridError("validation", `Cannot edit ${columnId} of ${rowId}: ${reason}.`));
      }
      return activate(rowId, columnId, "api")
        ? ok(undefined)
        : err(gridError("validation", `Cannot edit ${columnId} of ${rowId}: controller-declined.`));
    },
    getRetainedRowIds: () => retainedView,
    whenClosed(rowId, run) {
      waiting.set(rowId, run);
      runClosed();
    },
    attachDraftSource(source) {
      draftSource = source;
    },
    setRowLockedPredicate(predicate) {
      isRowLocked = predicate;
    },
    rejectReason,
    activate,
    hasController: () => controller !== undefined,
    getDraftSource: () => draftSource,
  };
};

const seams = /* @__PURE__ */ new WeakMap<object, EditSeamsRuntime<unknown>>();

/** The edit seams of an api (created on first use; collected with the api). */
export const editSeamsOf = <TRow>(api: GridApi<TRow>): EditSeamsRuntime<TRow> => {
  let runtime = seams.get(api) as EditSeamsRuntime<TRow> | undefined;
  if (runtime === undefined) {
    runtime = createEditSeams(api);
    seams.set(api, runtime as EditSeamsRuntime<unknown>);
  }
  return runtime;
};

/** The edit seams of an api when attached; never creates them (INV-8 retention). */
export const attachedEditSeamsOf = <TRow>(api: GridApi<TRow>): EditSeamsRuntime<TRow> | undefined =>
  seams.get(api) as EditSeamsRuntime<TRow> | undefined;
