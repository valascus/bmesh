/**
 * Cell mode: edit one cell in place and save it (master plan §7.16, §8.11). The session is the
 * `EditController` of the grid's edit seams. It is headless: `CellEditing` of `@bmesh/editing/react`
 * draws what `getView()` says.
 *
 * A cell has two independent parts. The editor is open on one cell at most. The save of a cell
 * (`saving` or `error`) stays until it is answered, replaced or discarded, whatever happens to the
 * editor, the row's element, the sort or the filter (INV-20). Editing itself never fetches.
 */
import {
  editSeamsOf,
  err,
  evaluateFilter,
  gridError,
  type AdapterResult,
  type EditController,
  type EditorBinding,
  type EditTrigger,
  type GridApi,
  type LivePatch,
  type NormalizedColumn,
} from "@bmesh/core";
import { editingMessage } from "../messages";
import {
  cellEditorOf,
  fieldOf,
  type CellEditor,
  type CellEditorKind,
  type CellEditorOption,
  type CellEditorSpec,
  type TextContext,
} from "./cell-values";
import type { EditChannel, RowMovePatch } from "./edit-channel";
import { createRowLedger, type SentSave } from "./row-ledger";

export interface CellCommitRequest<TRow> {
  readonly rowId: string;
  readonly columnId: string;
  /** Parsed and exact: a decimal string for money and numbers, `yyyy-mm-dd` for dates, null for empty. */
  readonly value: unknown;
  /** The value the user started from; the server can compare it to find a conflict. */
  readonly previous: unknown;
  readonly row: TRow;
  /** Grows with every save of this session: a server can drop a save that arrives out of order. */
  readonly token: number;
  /** Aborted by `session.destroy()` only: nothing else stops a save that was sent. */
  readonly signal: AbortSignal;
}

/** Resolve with the server's row, or with nothing when the value was saved as sent; reject to fail. */
export type OnCellEdit<TRow> = (request: CellCommitRequest<TRow>) => Promise<TRow | void>;

export interface CreateEditSessionOptions<TRow> {
  readonly api: GridApi<TRow>;
  readonly mode: "cell";
  /** The channel whose `connect(adapter)` the grid uses. */
  readonly channel: EditChannel<TRow>;
  readonly onCellEdit: OnCellEdit<TRow>;
  /** Per column id; a column without an entry is edited by its type. */
  readonly editors?: Readonly<Record<string, CellEditorSpec<TRow>>>;
  /** On top of the column's `editable`. */
  readonly isEditable?: (rowId: string, columnId: string) => boolean;
  /** Rows that nobody can edit now. Pass the same function as `interaction.isRowLocked`. */
  readonly isRowLocked?: (row: TRow) => boolean;
  /** Runs on commit, after the value was parsed. Returns the message to show, or undefined. */
  readonly validateCell?: (
    value: unknown,
    row: TRow,
    columnId: string,
  ) => string | undefined | Promise<string | undefined>;
  /** Names the row for a screen reader ("Amount of INV-204"). */
  readonly rowName?: (row: TRow) => string;
  /**
   * After a save. "hold" (default): the row stays where it is until the next sort, filter, search or
   * refresh. "move": the row goes to its new place, by the server's own patch or by one refresh.
   */
  readonly afterEdit?: "hold" | "move";
  /** Extra ways to start: typing on a cell, and Delete to empty it. Default: none. */
  readonly editTriggers?: readonly ("type" | "delete")[];
}

export type CommitSource = "enter" | "tab" | "blur" | "api";

export interface OpenCellEditor<TRow = unknown> {
  /** Changes with every editor that opens. */
  readonly id: number;
  readonly rowId: string;
  readonly columnId: string;
  readonly column: NormalizedColumn<TRow>;
  readonly row: TRow;
  readonly kind: CellEditorKind;
  readonly options: readonly CellEditorOption[];
  readonly required: boolean;
  /** The text a text editor starts with. */
  readonly seed: string;
  /** The value a custom editor starts with: the cell's, or what the user entered before. */
  readonly value: unknown;
  readonly trigger: EditTrigger;
  readonly label: string;
  readonly error: string | undefined;
  /** Someone else changed the cell while the editor was open. */
  readonly hint: string | undefined;
  /** An async validation is running. */
  readonly checking: boolean;
}

/** A cell whose value is on its way to the server, or did not get there. */
export interface CellMark {
  readonly rowId: string;
  readonly columnId: string;
  readonly phase: "saving" | "error";
  /** The value the user entered, as text. */
  readonly text: string;
  /** What a screen reader says for the cell. */
  readonly label: string;
  readonly message: string | undefined;
}

export interface CellEditView<TRow = unknown> {
  readonly editor: OpenCellEditor<TRow> | undefined;
  /** Without the cell that the editor is open on. */
  readonly marks: readonly CellMark[];
}

export type EditSessionEvent =
  /** For a polite live region. */
  | { readonly kind: "announce"; readonly message: string }
  /** The editor closed and the keyboard belongs back on this cell. */
  | { readonly kind: "focus-cell"; readonly rowId: string; readonly columnId: string };

export interface EditSession<TRow> {
  readonly mode: "cell";
  readonly editTriggers: readonly ("type" | "delete")[];
  /** Attaches the session to the grid; returns the detach. `CellEditing` does this. */
  attach(): () => void;
  /** Cells with an open editor, a save on its way, or a failed save. */
  getEditing(): readonly {
    readonly rowId: string;
    readonly columnId: string;
    readonly phase: "editing" | "saving" | "error";
    readonly error?: string;
  }[];
  /** The row has a value that is not saved: typed, on its way or failed. */
  isDirty(rowId: string): boolean;
  /** Opens the editor; without `columnId` on the first editable cell of the row. */
  beginEdit(rowId: string, options?: { readonly columnId?: string }): AdapterResult<void>;
  /** Commits the open editor. False when the value is not valid (the editor stays open). */
  commit(source?: CommitSource): Promise<boolean>;
  /** Commits, then opens the next (1) or previous (-1) editable cell. */
  commitAndMove(direction: 1 | -1): Promise<boolean>;
  /** Closes the open editor without saving. */
  cancel(): void;
  /** Drops the value of a failed save; the cell shows the grid's value again. False when there is none. */
  discard(rowId: string, columnId: string): boolean;
  /** What the open editor holds now. Never re-renders anything, except to clear an error. */
  setDraft(value: unknown): void;
  getDraft(): unknown;
  getView(): CellEditView<TRow>;
  subscribe(listener: () => void): () => void;
  onEvent(listener: (event: EditSessionEvent) => void): () => void;
  /** Detaches, forgets everything that is not saved, and aborts the signals of the saves on their way. */
  destroy(): void;
}

interface Editor<TRow> {
  readonly id: number;
  readonly rowId: string;
  readonly columnId: string;
  readonly column: NormalizedColumn<TRow>;
  readonly rules: CellEditor<TRow>;
  readonly trigger: EditTrigger;
  readonly row: TRow;
  readonly value: unknown;
  readonly seed: string;
  readonly start: unknown;
  readonly untrack: () => void;
  readonly unwatch: () => void;
  draft: unknown;
  /** The user changed the draft, now or before the save failed. */
  dirty: boolean;
  typed: boolean;
  error: string | undefined;
  hint: string | undefined;
  checking: boolean;
  /** Raised by every keystroke and commit: the verdict of an older validation is dropped. */
  run: number;
}

interface Save<TRow> {
  readonly rowId: string;
  readonly columnId: string;
  readonly rules: CellEditor<TRow>;
  readonly token: number;
  readonly draft: unknown;
  readonly value: unknown;
  readonly text: string;
  phase: "saving" | "error";
  message: string | undefined;
  /** The server was asked: what it holds is not known for sure after a failure. */
  sent: boolean;
  /** Answered; waits until the grid shows the row. */
  answered: boolean;
  /** Under a value that was never sent (not valid, or still checked): the last save that was. */
  under: Save<TRow> | undefined;
}

/** The newest save of a cell that the server knows about. */
const sentOf = <TRow>(save: Save<TRow> | undefined): Save<TRow> | undefined =>
  save?.sent === false ? save.under : save;

const keyOf = (rowId: string, columnId: string): string => `${rowId}\u0000${columnId}`;

const isPromise = <T>(value: T | Promise<T>): value is Promise<T> =>
  typeof (value as { then?: unknown } | undefined)?.then === "function";

/** Runs `next` now for a value and later for a promise: a commit that can be synchronous is. */
const chain = <T, U>(value: T | Promise<T>, next: (value: T) => U | Promise<U>): U | Promise<U> =>
  isPromise(value) ? value.then(next) : next(value);

const messageOf = (error: unknown): string | undefined => {
  const text =
    typeof error === "string" ? error : (error as { message?: unknown } | undefined)?.message;
  return typeof text === "string" && text !== "" ? text : undefined;
};

export const createEditSession = <TRow>(
  options: CreateEditSessionOptions<TRow>,
): EditSession<TRow> => {
  const { api, channel } = options;
  const seams = editSeamsOf(api);
  const ledger = createRowLedger(api);
  const saves = new Map<string, Save<TRow>>();
  const controllers = new Set<AbortController>();
  const listeners = new Set<() => void>();
  const eventListeners = new Set<(event: EditSessionEvent) => void>();
  /** The last move of a row that keeps its place, in case it may move after all. */
  const waitingMoves = new Map<string, RowMovePatch<TRow>>();
  /** "hold": rows that were edited since the query was last answered as a whole. */
  const held = new Set<string>();
  /** "move": saved rows whose new place has to be asked for. */
  const toMove = new Map<string, TRow>();
  const moving = new Map<string, TRow>();
  /** The refresh for `moving` was answered; its rows are in the next publication. */
  let placed = false;
  let open: Editor<TRow> | undefined;
  let view: CellEditView<TRow> | undefined;
  let token = 0;
  let editorId = 0;
  /** Raised when the adapter is replaced: the answers of the old one mean nothing here. */
  let generation = 0;
  let detach: (() => void) | undefined;

  const context = (): TextContext => {
    const { locale, messages } = api.getSnapshot();
    return { locale: locale ?? "en-US", messages: messages ?? {} };
  };
  const emit = (event: EditSessionEvent): void => {
    for (const listener of Array.from(eventListeners)) listener(event);
  };
  /** Rows that a live patch took away while a save of them was on its way. */
  const removed = new Set<string>();
  const announce = (message: string): void => emit({ kind: "announce", message });
  const columnOf = (columnId: string): NormalizedColumn<TRow> | undefined =>
    api.getNormalizedColumns().find(({ id }) => id === columnId);
  const headerOf = (column: NormalizedColumn<TRow>): string =>
    column.overlay?.header ??
    (column.kind === "schema" ? column.column.header : undefined) ??
    column.id;
  const labelOf = (column: NormalizedColumn<TRow>, row: TRow): string => {
    const ctx = context();
    const name = options.rowName?.(row) ?? editingMessage("grid.rowNameFallback", {}, ctx);
    return editingMessage("editing.cellLabel", { header: headerOf(column), row: name }, ctx);
  };
  const failureText = (message: string | undefined): string => {
    const ctx = context();
    return editingMessage(
      "editing.saveFailed",
      { message: message ?? editingMessage("editing.saveFailedUnknown", {}, ctx) },
      ctx,
    );
  };

  /** Writes the state of one cell to the grid's seams, which keep the rows it needs in the cache. */
  const sync = (rowId: string, columnId: string): void => {
    const save = saves.get(keyOf(rowId, columnId));
    const editing = open?.rowId === rowId && open.columnId === columnId ? open : undefined;
    const error = editing ? editing.error : save?.message;
    seams.setCellEditState(
      rowId,
      columnId,
      editing === undefined && save === undefined
        ? undefined
        : {
            phase: editing ? "editing" : save!.phase,
            draft: editing ? editing.draft : save!.draft,
            token: save?.token ?? 0,
            ...(error !== undefined ? { error } : {}),
          },
    );
  };
  const changed = (rowId: string, columnId: string): void => {
    sync(rowId, columnId);
    view = undefined;
    for (const listener of Array.from(listeners)) listener();
  };

  // ── Where the row stays (OD-6) ──

  const isSaving = (rowId?: string): boolean => {
    for (const save of saves.values()) {
      if (rowId !== undefined && save.rowId !== rowId) continue;
      if (save.phase === "saving" || save.under?.phase === "saving") return true;
    }
    return false;
  };
  const staysPut = (rowId: string): boolean =>
    open?.rowId === rowId || held.has(rowId) || isSaving(rowId);
  /** The row is no longer being edited: a move that waited for that happens now. */
  const releaseMoves = (): void => {
    for (const [rowId, move] of waitingMoves) {
      if (staysPut(rowId)) continue;
      waitingMoves.delete(rowId);
      channel.push(move);
    }
    // One refresh for all of them, and never under an open editor.
    if (toMove.size === 0 || open !== undefined || isSaving()) return;
    for (const [rowId, row] of toMove) moving.set(rowId, row);
    toMove.clear();
    placed = false;
    api.refresh();
  };
  const isAtRest = (): boolean => /^(success|error)$/.test(api.getSnapshot().queryState.kind);
  const isShown = (rowId: string): boolean => api._displayRows().indexOf(rowId) !== undefined;
  const leavesFilter = (row: TRow): boolean => {
    const filter = api.getEffectiveFilter();
    if (filter === undefined) return false;
    const columns = api
      .getNormalizedColumns()
      .flatMap((column) => (column.kind === "schema" ? [column.column] : []));
    const capabilities = api.getCapabilities();
    return !evaluateFilter(filter, row, { columns, capabilities, getRowId: api.getRowId });
  };

  // ── Closing ──

  const close = (): Editor<TRow> | undefined => {
    const editor = open;
    if (editor === undefined) return undefined;
    open = undefined;
    editor.unwatch();
    changed(editor.rowId, editor.columnId);
    editor.untrack();
    return editor;
  };
  const focusCell = ({ rowId, columnId }: Editor<TRow>): void =>
    emit({ kind: "focus-cell", rowId, columnId });
  const removeSave = (save: Save<TRow>): void => {
    const key = keyOf(save.rowId, save.columnId);
    const top = saves.get(key);
    if (top?.under === save) top.under = undefined;
    if (top !== save) return;
    if (save.under === undefined) saves.delete(key);
    else saves.set(key, save.under);
    changed(save.rowId, save.columnId);
  };

  // ── Saving ──

  /** Clears a confirmed save once the grid shows the row; until then the cell keeps the new value. */
  const clearWhenShown = (save: Save<TRow>): void => {
    const before = api.getRow(save.rowId);
    save.answered = true;
    let offRow: () => void = () => {};
    let offApi: () => void = () => {};
    const check = (): void => {
      const waits =
        api.status === "running" &&
        before !== undefined &&
        api.getRow(save.rowId) === before &&
        api.getSnapshot().queryState.kind !== "error";
      if (waits) return;
      offRow();
      offApi();
      removeSave(save);
      releaseMoves();
    };
    offRow = api.subscribeRow(save.rowId, check);
    offApi = api.subscribe(check);
    check();
  };

  const send = (save: Save<TRow>, editor: Pick<Editor<TRow>, "column" | "row" | "value">): void => {
    const { rowId, columnId, value } = save;
    const base = ledger.latest(rowId) ?? editor.row;
    const sent: SentSave<TRow> = {
      rowId,
      field: fieldOf(editor.column),
      value,
      seq: save.token,
      sentAt: ledger.tick(),
      base,
    };
    const untrack = ledger.track(rowId);
    ledger.sent(sent);
    const from = generation;
    const controller = new AbortController();
    controllers.add(controller);
    save.sent = true;
    save.under = undefined;
    /** No later save of the cell was sent. */
    const isNewest = (): boolean => sentOf(saves.get(keyOf(rowId, columnId))) === save;

    const succeeded = (answer: TRow | undefined): void => {
      if (removed.has(rowId)) {
        // A live patch took the row out of the view: because of this edit, or because it is gone.
        const left = leavesFilter(answer ?? ledger.merge(sent, answer));
        announce(editingMessage(left ? "editing.leftFilter" : "editing.rowRemoved", {}, context()));
        return;
      }
      const row = ledger.merge(sent, answer);
      const newest = isNewest();
      if (options.afterEdit !== "move") {
        held.add(rowId);
        waitingMoves.delete(rowId);
      } else if (!channel.isLive()) toMove.set(rowId, row);
      // Also when the grid shows this row already: a request on its way may still bring the old one.
      const pushed = channel.push({
        kind: "row-update",
        rowId,
        row,
        previousRow: ledger.latest(rowId) ?? base,
      });
      if (!newest) return;
      announce(editingMessage("editing.saved", {}, context()));
      if (pushed) clearWhenShown(save);
      else removeSave(save);
    };
    const failed = (error: unknown): void => {
      if (!isNewest() && !removed.has(rowId)) return; // a newer save of the cell decides
      const message = failureText(messageOf(error));
      announce(message);
      if (!isNewest()) return;
      save.phase = "error";
      save.message = message;
      changed(rowId, columnId);
    };
    const settle = (finish: () => void): void => {
      controllers.delete(controller);
      if (from === generation) finish();
      untrack();
      if (from === generation) releaseMoves();
    };

    let answer: Promise<TRow | void>;
    try {
      answer = Promise.resolve(
        options.onCellEdit({
          rowId,
          columnId,
          value,
          previous: editor.value,
          row: base,
          token: save.token,
          signal: controller.signal,
        }),
      );
    } catch (error) {
      answer = Promise.reject(error as Error);
    }
    answer.then(
      (row) => settle(() => succeeded(row ?? undefined)),
      (error: unknown) => settle(() => failed(error)),
    );
  };

  const createSave = (
    editor: Editor<TRow>,
    value: unknown,
    text: string,
    message?: string,
  ): Save<TRow> => {
    const save: Save<TRow> = {
      rowId: editor.rowId,
      columnId: editor.columnId,
      rules: editor.rules,
      token: (token += 1),
      draft: editor.draft,
      value,
      text,
      phase: message === undefined ? "saving" : "error",
      message,
      sent: false,
      answered: false,
      under: sentOf(saves.get(keyOf(editor.rowId, editor.columnId))),
    };
    saves.set(keyOf(save.rowId, save.columnId), save);
    removed.delete(save.rowId);
    return save;
  };

  const draftText = (editor: Editor<TRow>): string =>
    typeof editor.draft === "string" ? editor.draft : String(editor.draft ?? "");

  const verdictOf = (
    editor: Editor<TRow>,
    value: unknown,
  ): string | undefined | Promise<string | undefined> => {
    const wrong = (error: unknown): string => failureText(messageOf(error));
    try {
      const row = ledger.latest(editor.rowId) ?? editor.row;
      const verdict = options.validateCell?.(value, row, editor.columnId);
      return isPromise(verdict) ? verdict.catch(wrong) : verdict;
    } catch (error) {
      return wrong(error); // a check that breaks is not a pass
    }
  };

  /** Commits the open editor. Resolves false when it stays open. */
  const commit = (source: CommitSource): boolean | Promise<boolean> => {
    const editor = open;
    if (editor === undefined) return true;
    const { rowId, columnId, rules } = editor;
    const byBlur = source === "blur";
    const before = saves.get(keyOf(rowId, columnId));
    const finish = (): boolean => {
      close();
      // After Tab the next editor takes the focus, see `commitAndMove`.
      if (source === "enter" || source === "api") focusCell(editor);
      releaseMoves();
      return true;
    };
    // Nothing typed: nothing to save. Only an explicit commit sends a failed value again.
    if (!editor.dirty || (before?.phase === "error" && !editor.typed && byBlur)) return finish();

    const reject = (message: string): boolean => {
      if (byBlur) {
        createSave(editor, undefined, draftText(editor), message);
        announce(message);
        return finish();
      }
      editor.error = message;
      editor.checking = false;
      changed(rowId, columnId);
      return false;
    };

    editor.run += 1;
    const { run } = editor;
    const row = ledger.latest(rowId) ?? editor.row;
    const ctx = context();
    const parsed = rules.parse(editor.draft, row, ctx);
    if (!parsed.ok) return reject(parsed.message);
    const { value } = parsed;
    // The value the cell has now, or is about to have. What the server holds after a failed save is
    // not certain, so then even the old value is sent.
    const last = sentOf(before);
    const loaded =
      api.getRow(rowId) === undefined ? editor.value : api.getCellValue(rowId, columnId);
    if (last?.phase !== "error" && rules.same(value, last ? last.value : loaded)) {
      if (before !== undefined && before !== last) removeSave(before);
      return finish();
    }

    const save = (): boolean => {
      const next = createSave(editor, value, rules.format(value, row, ctx));
      const untrack = ledger.track(rowId); // its patches count from now until the save is sent
      finish();
      announce(editingMessage("editing.saving", {}, context()));
      send(next, editor);
      untrack();
      return true;
    };
    const verdict = verdictOf(editor, value);
    if (!isPromise(verdict)) return verdict === undefined ? save() : reject(verdict);

    if (byBlur) {
      // The editor closes now; the cell shows the value while it is checked.
      const next = createSave(editor, value, rules.format(value, row, ctx));
      const from = generation;
      const untrack = ledger.track(rowId);
      finish();
      return verdict.then((message) => {
        untrack();
        if (from !== generation || saves.get(keyOf(rowId, columnId)) !== next) return true;
        if (message === undefined) {
          announce(editingMessage("editing.saving", {}, context()));
          send(next, editor);
        } else {
          next.phase = "error";
          next.message = message;
          announce(message);
          changed(rowId, columnId);
          releaseMoves();
        }
        return true;
      });
    }
    editor.checking = true;
    changed(rowId, columnId);
    return verdict.then((message) => {
      if (open !== editor || editor.run !== run) return false; // typed on, left or cancelled
      return message === undefined ? save() : reject(message);
    });
  };

  // ── Opening ──

  const canEdit = (rowId: string, columnId: string): boolean => {
    if (!channel.isConnected()) return false; // no way to show what the server answers
    const column = columnOf(columnId);
    const rules = column && cellEditorOf(column, options.editors?.[columnId]);
    return (
      rules !== undefined &&
      rules.accepts(api.getCellValue(rowId, columnId)) &&
      options.isEditable?.(rowId, columnId) !== false
    );
  };

  const openEditor = (
    rowId: string,
    columnId: string,
    trigger: EditTrigger,
    typed: string | undefined,
  ): boolean => {
    const column = columnOf(columnId);
    const rules = column && cellEditorOf(column, options.editors?.[columnId]);
    const row = ledger.latest(rowId);
    if (column === undefined || rules === undefined || row === undefined) return false;
    const before = saves.get(keyOf(rowId, columnId));
    const stored = api.getCellValue(rowId, columnId);
    const last = sentOf(before);
    const value = last?.phase === "saving" ? last.value : stored;
    const start = typed ?? (before ? before.draft : value);
    const isText = typed !== undefined || (before !== undefined && typeof start === "string");
    const seed = isText ? String(start) : rules.seed(start, context());
    open = {
      id: (editorId += 1),
      rowId,
      columnId,
      column,
      rules,
      trigger,
      row,
      value,
      seed,
      start,
      untrack: ledger.track(rowId),
      unwatch: api.subscribeRow(rowId, () => rowChanged(stored)),
      draft: before ? start : seed,
      dirty: typed !== undefined || before?.phase === "error",
      typed: typed !== undefined,
      error: before?.message,
      hint: undefined,
      checking: false,
      run: 0,
    };
    api.focusCell(rowId, columnId);
    changed(rowId, columnId);
    return true;
  };

  const controller: EditController<TRow> = {
    canEdit,
    activate(rowId, columnId, trigger, seed) {
      if (
        (trigger === "type" || trigger === "delete") &&
        !options.editTriggers?.includes(trigger)
      ) {
        return false;
      }
      if (open?.rowId === rowId && open.columnId === columnId) return true;
      void commit("blur"); // one editor at a time; it always closes on a blur
      if (!openEditor(rowId, columnId, trigger, trigger === "delete" ? "" : seed)) return false;
      if (trigger === "delete") {
        const editor = open;
        void commit("blur");
        if (editor) focusCell(editor);
      }
      return true;
    },
    bind(rowId, columnId): EditorBinding<TRow> {
      const editor = open?.rowId === rowId && open.columnId === columnId ? open : undefined;
      const row = editor?.row ?? (api.getRow(rowId) as TRow);
      return {
        row,
        value: editor?.draft,
        error: editor?.error,
        disabled: editor === undefined,
        setValue: session.setDraft,
        setField: () => {}, // cell mode writes one cell; draft mode has siblings
        commit: () => void session.commit(),
        cancel: () => session.cancel(),
      };
    },
  };

  // ── What happens around an open editor ──

  /** Closes the editor without saving, because the cell cannot be edited any more. */
  const abandon = (message: string): void => {
    close();
    announce(message);
    releaseMoves();
  };

  const rowChanged = (stored: unknown): void => {
    const editor = open;
    if (editor === undefined) return;
    const { rowId, columnId, rules } = editor;
    const reason = seams.rejectReason(rowId, columnId);
    if (reason === "row-locked" || reason === "column-not-editable") {
      abandon(editingMessage("editing.rowLocked", {}, context()));
      return;
    }
    const now = api.getCellValue(rowId, columnId);
    // The answer of an earlier save of this cell is not someone else's change.
    const own = rules.same(now, stored) || rules.same(now, editor.value);
    const hint = own ? undefined : editingMessage("editing.changedRemotely", {}, context());
    if (hint === editor.hint) return;
    editor.hint = hint;
    if (hint !== undefined) announce(hint);
    changed(rowId, columnId);
  };

  /** A live patch deleted the row. */
  const rowRemoved = (rowId: string): void => {
    waitingMoves.delete(rowId);
    held.delete(rowId);
    toMove.delete(rowId);
    let had = open?.rowId === rowId;
    if (had) close();
    for (const save of saves.values()) {
      if (save.rowId !== rowId) continue;
      // With a save on its way the answer tells whether the row still exists.
      const last = sentOf(save);
      if (last?.phase === "saving" && !last.answered) removed.add(rowId);
      if (save.phase === "error") had = true;
      saves.delete(keyOf(rowId, save.columnId));
      changed(rowId, save.columnId);
    }
    if (had) announce(editingMessage("editing.rowRemoved", {}, context()));
  };

  /** The adapter was replaced, or the grid was destroyed: no value here belongs to its rows. */
  const forgetAll = (): void => {
    generation += 1;
    const cells = [...saves.values()];
    // A save on its way may well be stored: nothing is said about that one.
    const lost = open?.typed === true || cells.some(({ phase }) => phase === "error");
    saves.clear();
    close();
    for (const { rowId, columnId } of cells) changed(rowId, columnId);
    for (const set of [waitingMoves, held, toMove, moving, removed]) set.clear();
    if (lost) announce(editingMessage("editing.discarded", {}, context()));
  };

  const filterPatches = (patches: readonly LivePatch<TRow>[]): readonly LivePatch<TRow>[] => {
    const inserted = new Set<string>();
    for (const patch of patches) {
      if (patch.kind !== "row-insert") continue;
      inserted.add(patch.rowId);
      removed.delete(patch.rowId);
    }
    const passed = patches.filter((patch) => {
      if (patch.kind !== "row-move" || !staysPut(patch.rowId)) return true;
      const first = waitingMoves.get(patch.rowId);
      waitingMoves.set(patch.rowId, first ? { ...patch, fromIndex: first.fromIndex } : patch);
      return false;
    });
    for (const patch of patches) {
      ledger.note(patch);
      if (patch.kind === "row-delete" && !inserted.has(patch.rowId)) rowRemoved(patch.rowId);
    }
    return passed;
  };

  /** After every publication: an editor whose cell can no longer be shown is left, as by a click elsewhere. */
  const published = (): void => {
    if (placed && isAtRest()) {
      placed = false;
      for (const [rowId, row] of moving) {
        if (!isShown(rowId) && leavesFilter(row)) {
          announce(editingMessage("editing.leftFilter", {}, context()));
        }
      }
      moving.clear();
    }
    if (open === undefined) return;
    const { rowId, columnId } = open;
    const { visibleStart, visibleMain, visibleEnd } = api.getSnapshot().columnLayout;
    const hasColumn = [visibleStart, visibleMain, visibleEnd].some((columns) =>
      columns.some(({ id }) => id === columnId),
    );
    if (!hasColumn || (isAtRest() && !isShown(rowId))) void commit("blur");
  };

  const nextEditable = (
    from: { readonly rowId: string; readonly columnId: string },
    direction: 1 | -1,
  ): { rowId: string; columnId: string } | undefined => {
    const { visibleStart, visibleMain, visibleEnd } = api.getSnapshot().columnLayout;
    const columns = [...visibleStart, ...visibleMain, ...visibleEnd].map(({ id }) => id);
    const rows = api._displayRows();
    const start = rows.indexOf(from.rowId);
    if (start === undefined) return undefined;
    let column = columns.indexOf(from.columnId) + direction;
    for (let at = start; at >= 0 && at < rows.size(); at += direction) {
      const row = rows.rowAt(at);
      if (row === undefined || row.kind === "placeholder") return undefined; // not loaded
      if (row.kind === "data") {
        for (; column >= 0 && column < columns.length; column += direction) {
          if (seams.canEdit(row.rowId, columns[column]!)) {
            return { rowId: row.rowId, columnId: columns[column]! };
          }
        }
      }
      column = direction === 1 ? 0 : columns.length - 1;
    }
    return undefined;
  };

  const buildView = (): CellEditView<TRow> => {
    const ctx = context();
    const marks: CellMark[] = [];
    for (const save of saves.values()) {
      const { rowId, columnId, phase, text, message } = save;
      if (open?.rowId === rowId && open.columnId === columnId) continue;
      const state = phase === "saving" ? editingMessage("editing.saving", {}, ctx) : message;
      marks.push({ rowId, columnId, phase, text, message, label: `${text}, ${state}` });
    }
    if (open === undefined) return { editor: undefined, marks };
    const { id, rowId, columnId, column, rules, seed, start, trigger, error, hint, checking } =
      open;
    const row = ledger.latest(rowId) ?? open.row;
    const editor: OpenCellEditor<TRow> = {
      id,
      rowId,
      columnId,
      column,
      row,
      kind: rules.kind,
      options: rules.options,
      required: rules.required,
      seed,
      value: start,
      trigger,
      label: labelOf(column, row),
      error,
      hint,
      checking,
    };
    return { editor, marks };
  };

  const session: EditSession<TRow> = {
    mode: "cell",
    get editTriggers() {
      return options.editTriggers ?? [];
    },
    attach() {
      if (detach !== undefined) return detach;
      const attached = seams.attachEditController(controller);
      if (!attached.ok) throw new Error(attached.error.message);
      seams.setRowLockedPredicate(options.isRowLocked);
      const offTap = channel.tap({ filter: filterPatches });
      const offApi = api.subscribe(published);
      const offDiagnostics = api.diagnostics.subscribe((event) => {
        if (!("kind" in event)) {
          const { reason, phase, requestId, outcome } = event;
          if (reason.kind === "aux" || reason.kind === "row-children") return;
          if (phase === "start") {
            ledger.requestStarted(requestId);
            // The rows are read in the order of the server again.
            if (/^(query-changed|refresh|initial)$/.test(reason.kind)) {
              held.clear();
              waitingMoves.clear();
            }
          } else if (phase === "end") {
            ledger.requestEnded(requestId, outcome === "ok");
            if (outcome === "ok" && reason.kind === "refresh" && moving.size > 0) placed = true;
          }
        } else if (event.kind === "adapter-swapped" || event.kind === "destroyed") forgetAll();
      });
      for (const { rowId, columnId } of saves.values()) sync(rowId, columnId);
      const off = (): void => {
        if (detach !== off) return;
        close();
        detach = undefined;
        offTap();
        offApi();
        offDiagnostics();
        attached.value();
      };
      detach = off;
      return off;
    },
    getEditing() {
      const cells: {
        rowId: string;
        columnId: string;
        phase: "editing" | "saving" | "error";
        error?: string;
      }[] = [];
      if (open) {
        const { rowId, columnId, error } = open;
        cells.push({ rowId, columnId, phase: "editing", ...(error ? { error } : {}) });
      }
      for (const { rowId, columnId, phase, message } of saves.values()) {
        if (open?.rowId === rowId && open.columnId === columnId) continue;
        cells.push({ rowId, columnId, phase, ...(message ? { error: message } : {}) });
      }
      return cells;
    },
    isDirty(rowId) {
      if (open?.rowId === rowId && open.dirty) return true;
      return [...saves.values()].some((save) => save.rowId === rowId && !save.answered);
    },
    beginEdit(rowId, { columnId } = {}) {
      if (columnId !== undefined) return seams.startEdit(rowId, columnId);
      const { visibleStart, visibleMain, visibleEnd } = api.getSnapshot().columnLayout;
      const first = [...visibleStart, ...visibleMain, ...visibleEnd].find(({ id }) =>
        seams.canEdit(rowId, id),
      );
      return first === undefined
        ? err(gridError("validation", `No editable cell in row ${rowId}.`))
        : seams.startEdit(rowId, first.id);
    },
    commit: (source = "api") => Promise.resolve(commit(source)),
    commitAndMove(direction) {
      const from = open;
      if (from === undefined) return Promise.resolve(true);
      return Promise.resolve(
        chain(commit("tab"), (committed) => {
          if (!committed || open !== undefined) return committed;
          const next = nextEditable(from, direction);
          if (next === undefined) focusCell(from);
          else seams.activate(next.rowId, next.columnId, "api");
          return committed;
        }),
      );
    },
    cancel() {
      const editor = close();
      if (editor === undefined) return;
      focusCell(editor);
      releaseMoves();
    },
    discard(rowId, columnId) {
      const save = saves.get(keyOf(rowId, columnId));
      if (save?.phase !== "error") return false;
      removeSave(save);
      announce(editingMessage("editing.discarded", {}, context()));
      return true;
    },
    setDraft(value) {
      const editor = open;
      if (editor === undefined) return;
      editor.draft = value;
      editor.dirty = true;
      editor.typed = true;
      editor.run += 1;
      if (editor.error === undefined && !editor.checking) return;
      editor.error = undefined;
      editor.checking = false;
      changed(editor.rowId, editor.columnId);
    },
    getDraft: () => open?.draft,
    getView: () => (view ??= buildView()),
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    onEvent(listener) {
      eventListeners.add(listener);
      return () => void eventListeners.delete(listener);
    },
    destroy() {
      generation += 1;
      for (const controller_ of controllers) controller_.abort();
      controllers.clear();
      detach?.();
      saves.clear();
      for (const set of [waitingMoves, held, toMove, moving, removed]) set.clear();
      view = undefined;
    },
  };
  return session;
};
