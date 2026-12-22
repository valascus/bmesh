/**
 * Cell mode: edit one cell in place and save it (master plan §7.16, §8.11). The session is the
 * `EditController` of the grid's edit seams. It is headless: `CellEditing` of `@bmesh/editing/react`
 * draws what `getView()` says.
 *
 * The rules:
 *
 * - Only an act of the user sends a value: Enter, Tab, a click elsewhere, choosing an option. Whatever
 *   else closes the editor keeps the text as an unsent draft of the cell, and the cell is marked.
 * - The saves of a cell go out one after another. Of several that wait only the newest is sent.
 * - A cell without a mark shows what the server has, as far as the server told. When that is not
 *   sure (an answer was lost, someone else wrote during the save, the row went and came back), the
 *   cell is marked and the row is read again, once.
 *
 * So a cell is a stack of layers, and the mark shows the top one: an unsent draft, the save that
 * waits, the save on its way, the failed save, the saved value that the grid does not show yet, and
 * the doubt. They stay whatever happens to the editor, the row's element, the sort or the filter
 * (INV-20). Editing itself never fetches.
 */
import {
  editSeamsOf,
  err,
  evaluateFilter,
  getColumnValue,
  gridError,
  type GridError,
  type AdapterResult,
  type EditController,
  type EditorBinding,
  type EditTrigger,
  type Field,
  type GridApi,
  type LivePatch,
  type NormalizedColumn,
} from "@bmesh/core";
import { editingMessage } from "../messages";
import {
  cellEditorOf,
  draftText,
  fieldOf,
  sameValue,
  type CellEditor,
  type CellEditorKind,
  type CellEditorOption,
  type CellEditorSpec,
  type TextContext,
} from "./cell-values";
import type { EditChannel } from "./edit-channel";
import { createRowLedger, type SentSave } from "./row-ledger";

export interface CellCommitRequest<TRow> {
  readonly rowId: string;
  readonly columnId: string;
  /** Parsed and exact: a decimal string for money and numbers, `yyyy-mm-dd` for dates, null for empty. */
  readonly value: unknown;
  /** The value the user saw when the editor opened; the server can compare it to find a conflict. */
  readonly previous: unknown;
  readonly row: TRow;
  /** Grows with every save of this session: a server can drop a save that arrives out of order. */
  readonly token: number;
  /** Aborted by `session.destroy()` only: nothing else stops a save that was sent. */
  readonly signal: AbortSignal;
}

/**
 * Resolve with the server's row, or with nothing when the value was saved as sent; reject to fail. The
 * next save of the same cell waits for this one: a request that may hang needs a timeout. Reject with
 * a `GridError` of kind "validation", "forbidden", "auth" or "not-found" when the server refused;
 * after any other error the value may have been stored all the same.
 */
export type OnCellEdit<TRow> = (request: CellCommitRequest<TRow>) => Promise<TRow | void>;

export interface CreateEditSessionOptions<TRow> {
  readonly api: GridApi<TRow>;
  readonly mode: "cell";
  /** The channel whose `connect(adapter)` the grid uses. */
  readonly channel: EditChannel<TRow>;
  readonly onCellEdit: OnCellEdit<TRow>;
  /**
   * Reads one row again when it is not sure what the server has; undefined when there is none.
   * Default: the adapter's `getRows` with an `id-in` filter, and one refresh if it cannot do that.
   */
  readonly readRow?: (rowId: string) => Promise<TRow | undefined>;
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
   * refresh, with its new value, also when it does not match the filter any more (the cell says so).
   * In a grouped view until the editor closes: the grid reads the groups again for every change.
   * "move": the row goes to its new place, by the server's own patch or by one refresh.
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
  readonly multiline: boolean;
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

/**
 * - `draft`: entered, and not sent.
 * - `saving`: committed; on its way, waiting for the save before it, or being checked.
 * - `error`: not valid, or the save failed.
 * - `unknown`: it is not sure what the server has; the row is being read again.
 */
export type CellPhase = "draft" | "saving" | "error" | "unknown";

/** A cell whose value is not the server's, or not for sure. */
export interface CellMark {
  readonly rowId: string;
  readonly columnId: string;
  /**
   * `saved`: the server has the value and the grid does not show it yet; needs no sign.
   * `outside`: saved, and the row does not match the filter any more; it leaves with the next query.
   */
  readonly phase: CellPhase | "saved" | "outside";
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
  /** What is not saved and cannot be seen on its cell: the row or the column is not on display. */
  readonly hidden: readonly HiddenEdit[];
  /** Said about an export that ran while something was not saved. `dismiss("note")` drops it. */
  readonly note: string | undefined;
}

export interface HiddenEdit {
  /** For `dismiss`. */
  readonly id: string;
  readonly rowId: string;
  readonly columnId: string;
  /** "Amount of INV-204". */
  readonly label: string;
  readonly text: string;
  readonly phase: CellPhase;
  readonly message: string | undefined;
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
    readonly phase: "editing" | CellPhase;
    readonly error?: string;
  }[];
  /** The row has a value that is not saved: typed, on its way or failed. */
  isDirty(rowId: string): boolean;
  /** Opens the editor; without `columnId` on the first editable cell of the row. */
  beginEdit(rowId: string, options?: { readonly columnId?: string }): AdapterResult<void>;
  /**
   * Commits the open editor, for an act of the user. False when the value is not valid (the editor
   * stays open). With "blur" the editor always closes, and a value whose cell cannot be seen is kept
   * as a draft instead of being sent.
   */
  commit(source?: CommitSource): Promise<boolean>;
  /** Commits, then opens the next (1) or previous (-1) editable cell. */
  commitAndMove(direction: 1 | -1): Promise<boolean>;
  /** Closes the open editor and drops what was typed in it. */
  cancel(): void;
  /** Closes the open editor and keeps what was typed as an unsent draft of the cell. */
  park(): void;
  /**
   * Drops the draft of a cell, or else its failed save. False when there is neither. If the failed
   * save may have been stored, the row is read again.
   */
  discard(rowId: string, columnId: string): boolean;
  /** Drops an entry of `getView().hidden` that can be dropped (`draft`, `error`). */
  dismiss(id: string): void;
  /** What the open editor holds now. Never re-renders anything, except to clear an error. */
  setDraft(value: unknown): void;
  getDraft(): unknown;
  /** What the cell shows when that is not the grid's value: for a copy of what is on screen. */
  getMarkedText(rowId: string, columnId: string): string | undefined;
  getView(): CellEditView<TRow>;
  subscribe(listener: () => void): () => void;
  onEvent(listener: (event: EditSessionEvent) => void): () => void;
  /** Detaches, forgets everything that is not saved, and aborts the signals of the saves on their way. */
  destroy(): void;
}

/** Where a value came from: what the cell showed when the editor opened, and what it was based on. */
interface Origin {
  readonly previous: unknown;
  /** The value the user knew when they first typed; a difference to the server's is a conflict. */
  readonly seen: unknown;
}

interface Editor<TRow> extends Origin {
  readonly id: number;
  readonly rowId: string;
  readonly columnId: string;
  readonly column: NormalizedColumn<TRow>;
  readonly rules: CellEditor<TRow>;
  readonly trigger: EditTrigger;
  readonly row: TRow;
  readonly seed: string;
  readonly start: unknown;
  readonly unwatch: () => void;
  draft: unknown;
  /** The user changed the draft since the editor opened. */
  typed: boolean;
  error: string | undefined;
  hint: string | undefined;
  checking: boolean;
  /** Raised by every keystroke and commit: the verdict of an older validation is dropped. */
  run: number;
}

/** A value that the user committed. */
interface Commit extends Origin {
  readonly draft: unknown;
  readonly value: unknown;
  readonly text: string;
}

/** A value that was not sent. */
interface Draft {
  readonly draft: unknown;
  readonly text: string;
  readonly seen: unknown;
  readonly message: string | undefined;
  /** Committed, and an async validation decides. */
  checking: boolean;
}

interface Flight extends Commit {
  /** A live patch took the row away while the save was on its way. */
  gone: boolean;
  /** The adapter was replaced: the entry in `lost` that stands for the save. */
  orphan: Lost | undefined;
}

/**
 * What the server has, for sure. It covers the cell only while the grid shows something else: until
 * the row is handed over, and while a new query loads and older rows show again. It follows the live
 * patches and the later answers, and stays with the cell for as long as the adapter does.
 */
interface Saved {
  value: unknown;
  text: string;
  readonly at: number;
  /** The grid shows this value by itself. */
  isCovered: boolean;
}

interface Doubt {
  readonly since: number;
  readonly text: string;
  /** The user saved this value and waits to hear of it. */
  readonly value: { readonly saved: unknown } | undefined;
}

interface Cell<TRow> {
  readonly key: string;
  readonly rowId: string;
  readonly columnId: string;
  readonly column: NormalizedColumn<TRow>;
  readonly rules: CellEditor<TRow>;
  readonly label: string;
  readonly release: () => void;
  draft: Draft | undefined;
  next: Commit | undefined;
  flying: Flight | undefined;
  failed: (Commit & { readonly message: string; readonly refused: boolean }) | undefined;
  saved: Saved | undefined;
  doubt: Doubt | undefined;
  /** Since when a save that got no clear answer may have been stored. */
  unsureSince: number | undefined;
}

type Lost = { -readonly [K in keyof HiddenEdit]: HiddenEdit[K] } & {
  /** A save that failed in a way that may have stored it. */
  isUnsure?: boolean;
};

const REFUSALS: ReadonlySet<unknown> = /* @__PURE__ */ new Set([
  "validation",
  "forbidden",
  "auth",
  "not-found",
] satisfies GridError["kind"][]);
/** More live patches than this are not kept while an editor is open: the grid reads its rows again. */
const MAX_WAITING_PATCHES = 1_000;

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
  const cells = new Map<string, Cell<TRow>>();
  /** What was left when the adapter was replaced: there is no cell for it any more. */
  const lost = new Map<string, Lost>();
  const controllers = new Set<AbortController>();
  const listeners = new Set<() => void>();
  const eventListeners = new Set<(event: EditSessionEvent) => void>();
  /** Live patches that would move or replace rows under an open editor, in the server's order. */
  let waiting: LivePatch<TRow>[] = [];
  /** So many that they were dropped: the rows have to be read again. */
  let overflow = false;
  /** "hold": rows that were edited since the query was last answered as a whole. */
  const held = new Set<string>();
  /** "hold": saved rows that do not match the filter any more, and the cell that says so. */
  const outside = new Map<string, string>();
  /** "move": saved rows whose new place has to be asked for. */
  const toMove = new Map<string, TRow>();
  const moving = new Map<string, TRow>();
  /** The refresh for `moving` was answered; its rows are in the next publication. */
  let placed = false;
  const toRead = new Set<string>();
  let open: Editor<TRow> | undefined;
  let view: CellEditView<TRow> | undefined;
  let hiddenKeys = "";
  let note: string | undefined;
  let token = 0;
  let editorId = 0;
  let lostId = 0;
  /** Raised when the adapter is replaced: what the old one says means nothing for these rows. */
  let generation = 0;
  let detach: (() => void) | undefined;

  const context = (): TextContext => {
    const { locale, messages } = api.getSnapshot();
    return { locale: locale ?? "en-US", messages: messages ?? {} };
  };
  const emit = (event: EditSessionEvent): void => {
    for (const listener of Array.from(eventListeners)) listener(event);
  };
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
  const failureText = (error: unknown): string => {
    const ctx = context();
    const message = messageOf(error) ?? editingMessage("editing.saveFailedUnknown", {}, ctx);
    return editingMessage("editing.saveFailed", { message }, ctx);
  };

  // ── What is on display ──

  const isAtRest = (): boolean => /^(success|error)$/.test(api.getSnapshot().queryState.kind);
  const isShown = (rowId: string, columnId?: string): boolean => {
    // While a new query loads, the rows of the last one are still on screen.
    if (
      api._displayRows().indexOf(rowId) === undefined &&
      (isAtRest() || !api.getSnapshot().rowIdByIndex.includes(rowId))
    ) {
      return false;
    }
    if (columnId === undefined) return true;
    const { visibleStart, visibleMain, visibleEnd } = api.getSnapshot().columnLayout;
    return [visibleStart, visibleMain, visibleEnd].some((columns) =>
      columns.some(({ id }) => id === columnId),
    );
  };
  const isGrouped = (): boolean => (api.getState().groupBy?.length ?? 0) > 0;
  const leavesFilter = (row: TRow): boolean => {
    const filter = api.getEffectiveFilter();
    if (filter === undefined) return false;
    const columns = api
      .getNormalizedColumns()
      .flatMap((column) => (column.kind === "schema" ? [column.column] : []));
    const capabilities = api.getCapabilities();
    return !evaluateFilter(filter, row, { columns, capabilities, getRowId: api.getRowId });
  };

  // ── Cells ──

  type Layer = Omit<CellMark, "rowId" | "columnId" | "label"> & { readonly draft: unknown };
  const topOf = (cell: Cell<TRow>): Layer | undefined => {
    const { rowId, columnId, draft, next, flying, failed, saved, doubt } = cell;
    if (draft !== undefined) {
      const { text, message, checking } = draft;
      const phase = checking ? "saving" : message === undefined ? "draft" : "error";
      return { phase, text, message, draft: draft.draft };
    }
    const saving = next ?? flying;
    if (saving !== undefined) return { ...saving, phase: "saving", message: undefined };
    if (failed !== undefined) return { ...failed, phase: "error" };
    if (doubt !== undefined) {
      return { phase: "unknown", text: doubt.text, message: undefined, draft: undefined };
    }
    if (saved === undefined) return undefined;
    if (outside.get(rowId) === columnId) {
      const message = editingMessage("editing.leftFilter", {}, context());
      return { phase: "outside", text: saved.text, message, draft: undefined };
    }
    if (saved.isCovered) return undefined;
    return { phase: "saved", text: saved.text, message: undefined, draft: undefined };
  };

  /** Nothing left to do for the user: the server has the value. */
  const isSettled = (layer: Layer | undefined): boolean =>
    layer === undefined || layer.phase === "saved" || layer.phase === "outside";

  /** Writes the state of one cell to the grid's seams, which keep the rows it needs in the cache. */
  const sync = (rowId: string, columnId: string): void => {
    const cell = cells.get(keyOf(rowId, columnId));
    const layer = cell && topOf(cell);
    const top = layer?.phase === "outside" ? undefined : layer;
    const editing = open?.rowId === rowId && open.columnId === columnId ? open : undefined;
    const error = editing ? editing.error : top?.message;
    seams.setCellEditState(
      rowId,
      columnId,
      editing === undefined && top === undefined
        ? undefined
        : {
            phase: editing
              ? "editing"
              : top!.phase === "draft" || top!.phase === "error"
                ? "error"
                : "saving",
            draft: editing ? editing.draft : top!.draft,
            token,
            ...(error !== undefined ? { error } : {}),
          },
    );
  };
  const notify = (): void => {
    view = undefined;
    if (note !== undefined && session.getEditing().length === 0) note = undefined;
    for (const listener of Array.from(listeners)) listener();
  };
  const changed = (rowId: string, columnId: string): void => {
    const key = keyOf(rowId, columnId);
    const cell = cells.get(key);
    if (cell !== undefined && cell.saved === undefined && topOf(cell) === undefined) {
      cells.delete(key);
      cell.release();
    }
    sync(rowId, columnId);
    notify();
  };
  const cellFor = (
    rowId: string,
    column: NormalizedColumn<TRow>,
    rules: CellEditor<TRow>,
    row: TRow | undefined,
    label = row === undefined ? column.id : labelOf(column, row),
  ): Cell<TRow> => {
    const key = keyOf(rowId, column.id);
    let cell = cells.get(key);
    if (cell === undefined) {
      const untrack = ledger.track(rowId);
      const off = api.subscribeRow(rowId, () => settleShown(rowId));
      cell = {
        key,
        rowId,
        columnId: column.id,
        column,
        rules,
        label,
        release() {
          off();
          untrack();
        },
        draft: undefined,
        next: undefined,
        flying: undefined,
        failed: undefined,
        saved: undefined,
        doubt: undefined,
        unsureSince: undefined,
      };
      cells.set(key, cell);
    }
    return cell;
  };
  const cellsOf = (rowId: string): Cell<TRow>[] =>
    [...cells.values()].filter((cell) => cell.rowId === rowId);
  const valueIn = (cell: Pick<Cell<TRow>, "column">, row: TRow): unknown => {
    const { column } = cell;
    if (column.kind !== "schema") return undefined;
    return getColumnValue(column.column, row);
  };

  const textIn = (cell: Pick<Cell<TRow>, "column" | "rules">, row: TRow): string =>
    cell.rules.format(valueIn(cell, row), row, context());

  // ── What the server has ──

  const setSaved = (cell: Cell<TRow>, value: unknown, text: string): void => {
    cell.saved = { value, text, at: ledger.tick(), isCovered: false };
  };
  /** Compares a saved value with what the grid shows now. */
  const settleCell = (cell: Cell<TRow>): void => {
    const { saved, rowId, columnId } = cell;
    if (saved === undefined) return;
    const row = api.getRow(rowId);
    // A row can be on screen that is not loaded (any more): it may show an older value.
    const isCovered =
      row === undefined
        ? !api.getSnapshot().rowIdByIndex.includes(rowId)
        : cell.rules.same(valueIn(cell, row), saved.value);
    if (isCovered === saved.isCovered) return;
    saved.isCovered = isCovered;
    changed(rowId, columnId);
  };
  const setOutside = (rowId: string, columnId: string | undefined): void => {
    const before = outside.get(rowId);
    if (before === columnId) return;
    if (columnId === undefined) outside.delete(rowId);
    else outside.set(rowId, columnId);
    for (const each of [before, columnId]) if (each !== undefined) changed(rowId, each);
  };
  const settleShown = (rowId: string): void => cellsOf(rowId).forEach(settleCell);

  /** Hands rows to the grid; in a grouped view, where that reads the groups again, not under an editor. */
  const push = (rowId: string, row: TRow, field?: string): void => {
    // What the grid has: it reads from the difference which fields changed (counts, matches).
    const previousRow = api.getRow(rowId) ?? row;
    const valueOf = (from: TRow): unknown => (from as Record<string, unknown>)[field!];
    const patch: LivePatch<TRow> =
      field === undefined
        ? { kind: "row-update", rowId, row, previousRow }
        : {
            kind: "cell-update",
            rowId,
            field: field as Field<TRow>,
            value: valueOf(row),
            previousValue: valueOf(previousRow),
          };
    if (isGrouped()) {
      waiting.push(patch);
      return; // `release` follows
    }
    channel.push([patch]);
    settleShown(rowId);
  };

  const doubt = (cell: Cell<TRow>, text: string, value: Doubt["value"]): void => {
    cell.saved = undefined;
    cell.doubt = { since: ledger.tick(), text, value };
    changed(cell.rowId, cell.columnId);
    // A grid that starts again reads its rows by itself.
    if (channel.isConnected()) readAgain(cell.rowId);
  };

  /** The server said what a row is; `startedAt` is when it was asked. */
  const rowKnown = (rowId: string, read: TRow, startedAt: number, isOwnRead: boolean): void => {
    ledger.rowRead(rowId, read, startedAt);
    const row = ledger.absorb(rowId, read, startedAt);
    let isPushNeeded = false;
    for (const cell of cellsOf(rowId)) {
      const { saved, doubt: doubted } = cell;
      if (cell.unsureSince !== undefined && cell.unsureSince < startedAt) {
        cell.unsureSince = undefined;
        if (cell.failed !== undefined) cell.failed = { ...cell.failed, refused: true };
        // The grid may drop this answer; the session keeps what it said.
        if (cell.doubt === undefined) setSaved(cell, valueIn(cell, row), textIn(cell, row));
      }
      const value = valueIn(cell, row);
      const text = cell.rules.format(value, row, context());
      if (saved !== undefined && saved.at < startedAt) {
        saved.value = value;
        saved.text = text;
        settleCell(cell);
      }
      if (doubted === undefined || doubted.since > startedAt) continue;
      isPushNeeded = true;
      cell.doubt = undefined;
      const isTop = topOf(cell) === undefined;
      setSaved(cell, value, text);
      if (isTop && doubted.value !== undefined && isShown(rowId, cell.columnId)) {
        const isKept = cell.rules.same(value, doubted.value.saved);
        announce(
          editingMessage(
            isKept ? "editing.saved" : "editing.serverHas",
            { value: text },
            context(),
          ),
        );
      }
      changed(rowId, cell.columnId);
    }
    if (isPushNeeded && isOwnRead) {
      push(rowId, row);
      release();
    }
  };

  const readAgain = (rowId: string): void => {
    if (toRead.size === 0) {
      queueMicrotask(() => {
        const rowIds = [...toRead];
        toRead.clear();
        let isRefreshNeeded = false;
        const from = generation;
        const reads = rowIds.map(async (id) => {
          const startedAt = ledger.tick();
          let row: TRow | undefined;
          let isAnswered = true;
          try {
            row = await (options.readRow?.(id) ?? channel.readRow(id, api.getRowId));
          } catch {
            isAnswered = false;
          }
          if (from !== generation) return;
          if (row !== undefined) {
            rowKnown(id, row, startedAt, true);
            return;
          }
          for (const cell of cellsOf(id)) {
            if (cell.doubt === undefined) continue;
            // The server has no such row and the grid shows none: nothing is left to find out.
            if (isAnswered && !isShown(id)) {
              cell.doubt = undefined;
              changed(id, cell.columnId);
            } else isRefreshNeeded = true; // The next answer that has the row ends the doubt.
          }
        });
        void Promise.all(reads).then(() => {
          if (isRefreshNeeded && from === generation) api.refresh();
        });
      });
    }
    toRead.add(rowId);
  };

  // ── Where the row stays (OD-6) ──

  const isSaving = (rowId?: string): boolean => {
    for (const cell of cells.values()) {
      if (rowId !== undefined && cell.rowId !== rowId) continue;
      if (cell.flying !== undefined || cell.draft?.checking === true) return true;
    }
    return false;
  };
  const rowOfPatch = (patch: LivePatch<TRow>): string | undefined =>
    patch.kind === "group-update" ? undefined : patch.rowId;
  /** Whether a patch has to wait: it would move or replace what the user is working on. */
  const hasToWait = (patch: LivePatch<TRow>): boolean => {
    const rowId = rowOfPatch(patch);
    if (isGrouped()) {
      // There every patch reads the groups again, in the server's order.
      return open !== undefined || (rowId !== undefined && isSaving(rowId));
    }
    if (patch.kind === "cell-update" || patch.kind === "row-update") return false;
    if (open !== undefined) return true;
    return patch.kind === "row-move" && (held.has(patch.rowId) || isSaving(patch.rowId));
  };
  /** The editor closed or a save was answered: what waited for that happens now, in its order. */
  const release = (): void => {
    if (open !== undefined) return;
    const rest: LivePatch<TRow>[] = [];
    const ready: LivePatch<TRow>[] = [];
    for (const patch of waiting) {
      // A row that was saved keeps its place; the next answer for its block puts it right.
      if (patch.kind === "row-move" && held.has(patch.rowId)) continue;
      (hasToWait(patch) ? rest : ready).push(patch);
    }
    waiting = rest;
    if (ready.length > 0) channel.push(ready);
    if (overflow) {
      overflow = false;
      api.refresh();
    }
    // One refresh for all of them.
    if (toMove.size === 0 || isSaving()) return;
    for (const [rowId, row] of toMove) moving.set(rowId, row);
    toMove.clear();
    placed = false;
    api.refresh();
  };

  // ── Saving ──

  const enqueue = (cell: Cell<TRow>, commit: Commit): void => {
    announce(editingMessage("editing.saving", {}, context()));
    cell.draft = undefined;
    if (cell.flying === undefined) fly(cell, commit);
    else {
      // The value that waited is never sent: this one starts from what that one started from.
      const { next } = cell;
      const isAfter = next !== undefined && cell.rules.same(commit.previous, next.value);
      cell.next = isAfter ? { ...commit, previous: next.previous } : commit;
      changed(cell.rowId, cell.columnId);
    }
  };

  const isRefusal = (error: unknown): boolean =>
    REFUSALS.has((error as { kind?: unknown } | undefined)?.kind);

  /**
   * A save of the adapter before was stored, or may have been. The new one may ask the same server,
   * and may have read the row before it had this value.
   */
  const verify = ({ rowId, columnId, label, text }: Lost): void => {
    if (api.status === "destroyed") return;
    const row = api.getRow(rowId);
    const column = columnOf(columnId);
    const rules = column && cellEditorOf(column, options.editors?.[columnId]);
    if (column === undefined || rules === undefined) return;
    // The row may still be loading, asked for before the server had the value.
    const cell = cellFor(rowId, column, rules, row, label);
    if (cell.flying !== undefined) return; // its answer tells
    doubt(cell, row === undefined ? text : textIn(cell, row), undefined);
  };

  const fly = (cell: Cell<TRow>, commit: Commit): void => {
    const { rowId, columnId, rules, column } = cell;
    const flight: Flight = { ...commit, gone: false, orphan: undefined };
    cell.flying = flight;
    cell.next = undefined;
    cell.failed = undefined;
    // `saved` and `doubt` stay below it: they count again when this save is refused.
    const base = ledger.latest(rowId) ?? ({} as TRow);
    const sent: SentSave<TRow> = {
      rowId,
      field: fieldOf(column),
      value: commit.value,
      seq: (token += 1),
      sentAt: ledger.tick(),
      base,
      same: rules.same,
    };
    const from = generation;
    const controller = new AbortController();
    controllers.add(controller);
    changed(rowId, columnId);

    /** The next save of the cell started from this one. */
    const next = (previous: unknown): Commit | undefined => {
      const { next: commit_ } = cell;
      if (commit_ === undefined) return undefined;
      return rules.same(commit_.previous, commit.value) ? { ...commit_, previous } : commit_;
    };

    const succeeded = (answer: TRow | undefined): void => {
      const { row, doubts } = ledger.merge(sent, answer);
      const isOwnField = sent.field !== undefined;
      // Without a field and without a row nobody knows what the column shows now.
      const isTold = isOwnField || answer !== undefined;
      const value = isTold ? valueIn(cell, row) : commit.value;
      const text = isTold ? rules.format(value, row, context()) : commit.text;
      const isKept = rules.same(value, commit.value);
      const inDoubt = flight.gone || !isTold || !channel.isConnected();
      cell.flying = undefined;
      const follower = next(value);
      const isRepeat =
        follower !== undefined &&
        isKept &&
        !inDoubt &&
        !doubts.includes(sent.field ?? "") &&
        rules.same(follower.value, value);
      if (isRepeat) cell.next = undefined;

      const isLeaving = leavesFilter(row);
      const isVisible = isShown(rowId, columnId);
      if (options.afterEdit !== "move") {
        held.add(rowId);
      } else if (!channel.isLive()) toMove.set(rowId, row);
      cell.doubt = undefined;
      cell.unsureSince = undefined;
      setSaved(cell, value, text);
      if (options.afterEdit !== "move") setOutside(rowId, isLeaving ? columnId : undefined);
      // Without a row in the answer only the field is known: the others may have newer patches in the
      // queue of the grid.
      push(rowId, row, answer === undefined ? sent.field : undefined);
      for (const field of doubts) {
        if (field === sent.field) continue;
        const other = api.getNormalizedColumns().find((each) => fieldOf(each) === field);
        const otherRules = other && cellEditorOf(other, options.editors?.[other.id]);
        if (other === undefined || otherRules === undefined) continue;
        const { [field]: shown } = row as Record<string, unknown>;
        const otherCell = cellFor(rowId, other, otherRules, row);
        if (otherCell.flying === undefined) {
          doubt(otherCell, otherRules.format(shown, row, context()), undefined);
        }
      }
      if (follower !== undefined && !isRepeat) {
        fly(cell, follower);
        return;
      }
      if (inDoubt || doubts.includes(sent.field ?? "")) {
        if (flight.gone && !isShown(rowId)) {
          // A live patch took the row out of the view: because of this edit, or because it is gone.
          announce(
            editingMessage(isLeaving ? "editing.leftFilter" : "editing.rowRemoved", {}, context()),
          );
          // If the row comes back, the patch or the answer that brings it is compared with `saved`.
          changed(rowId, columnId);
          return;
        }
        doubt(cell, commit.text, { saved: commit.value });
        return;
      }
      if (cell.draft === undefined && isVisible) {
        const said = isKept ? "editing.saved" : "editing.serverHas";
        const message = editingMessage(said, { value: text }, context());
        const isOutside = isLeaving && outside.has(rowId);
        announce(
          isOutside
            ? `${message}. ${editingMessage("editing.leftFilter", {}, context())}`
            : message,
        );
      }
      changed(rowId, columnId);
    };

    const failed = (error: unknown): void => {
      cell.flying = undefined;
      if (!isRefusal(error)) cell.unsureSince = ledger.tick();
      const follower = next(commit.previous);
      if (follower !== undefined) {
        fly(cell, follower); // the newer value decides
        return;
      }
      const message = failureText(error);
      cell.failed = { ...commit, message, refused: cell.unsureSince === undefined };
      announce(isShown(rowId, columnId) ? message : `${cell.label}: ${message}`);
      changed(rowId, columnId);
    };

    /** The adapter was replaced meanwhile. */
    const orphaned = (entry: Lost, error: { readonly reason: unknown } | undefined): void => {
      if (error !== undefined) {
        entry.phase = "error";
        entry.message = failureText(error.reason);
        entry.isUnsure = cell.unsureSince !== undefined || !isRefusal(error.reason);
        announce(`${entry.label}: ${entry.message}`);
        notify();
        return;
      }
      lost.delete(entry.id);
      notify();
      verify(entry);
    };

    const settle = (error?: { readonly reason: unknown }, answer?: TRow): void => {
      controllers.delete(controller);
      if (flight.orphan !== undefined) orphaned(flight.orphan, error);
      if (from !== generation) return;
      if (error === undefined) succeeded(answer);
      else failed(error.reason);
      release();
    };

    let answer: Promise<TRow | void>;
    try {
      answer = Promise.resolve(
        options.onCellEdit({
          rowId,
          columnId,
          value: commit.value,
          previous: commit.previous,
          row: base,
          token: sent.seq,
          signal: controller.signal,
        }),
      );
    } catch (error) {
      answer = Promise.reject(error as Error);
    }
    answer.then(
      (row) => settle(undefined, row ?? undefined),
      (reason: unknown) => settle({ reason }),
    );
  };

  // ── Closing the editor ──

  const close = (): Editor<TRow> | undefined => {
    const editor = open;
    if (editor === undefined) return undefined;
    open = undefined;
    changed(editor.rowId, editor.columnId);
    editor.unwatch();
    return editor;
  };
  const focusCell = ({ rowId, columnId }: Editor<TRow>): void =>
    emit({ kind: "focus-cell", rowId, columnId });
  const cellOf = (editor: Editor<TRow>): Cell<TRow> =>
    cellFor(editor.rowId, editor.column, editor.rules, ledger.latest(editor.rowId) ?? editor.row);

  /** Closes the editor for a reason that is not the user's: what was typed becomes a draft. */
  const park = (message?: string): void => {
    const editor = open;
    if (editor === undefined) return;
    if (editor.typed) {
      cellOf(editor).draft = {
        draft: editor.draft,
        text: draftText(editor.draft),
        seen: editor.seen,
        message,
        checking: false,
      };
    }
    close();
    release();
  };

  const verdictOf = (
    editor: Editor<TRow>,
    value: unknown,
  ): string | undefined | Promise<string | undefined> => {
    try {
      const row = ledger.latest(editor.rowId) ?? editor.row;
      const verdict = options.validateCell?.(value, row, editor.columnId);
      return isPromise(verdict) ? verdict.catch(failureText) : verdict;
    } catch (error) {
      return failureText(error); // a check that breaks is not a pass
    }
  };

  /** Commits the open editor, for an act of the user. Resolves false when it stays open. */
  const commit = (source: CommitSource): boolean | Promise<boolean> => {
    const editor = open;
    if (editor === undefined) return true;
    const { rowId, columnId, rules } = editor;
    const byBlur = source === "blur";
    const before = cells.get(keyOf(rowId, columnId));
    const finish = (): boolean => {
      close();
      // After Tab the next editor takes the focus, see `commitAndMove`.
      if (source === "enter" || source === "api") focusCell(editor);
      release();
      return true;
    };
    if (byBlur && !isShown(rowId, columnId)) {
      park(); // nobody sees what would be sent
      return true;
    }
    // Nothing typed: nothing to save. Only an explicit commit sends a draft or a failed value.
    const isUnsent = before?.draft !== undefined || before?.failed !== undefined;
    if (!editor.typed && (byBlur || !isUnsent)) return finish();

    editor.run += 1;
    const { run } = editor;
    const toDraft = (message: string | undefined, checking: boolean): Draft => ({
      draft: editor.draft,
      text: draftText(editor.draft),
      seen: editor.seen,
      message,
      checking,
    });
    const reject = (message: string): boolean => {
      if (byBlur) {
        cellOf(editor).draft = toDraft(message, false);
        announce(message);
        return finish();
      }
      editor.error = message;
      editor.checking = false;
      changed(rowId, columnId);
      return false;
    };

    const row = ledger.latest(rowId) ?? editor.row;
    const ctx = context();
    const parsed = rules.parse(editor.draft, row, ctx);
    if (!parsed.ok) return reject(parsed.message);
    const { value } = parsed;
    // The value the server has, or is about to have. After a failure or in doubt nobody knows it, so
    // then even the old value is sent.
    const pending = before?.next ?? before?.flying;
    const last = pending ?? before?.saved;
    const isKnown = pending !== undefined || !(before?.failed ?? before?.doubt);
    if (isKnown && rules.same(value, last ? last.value : valueIn(editor, row))) {
      if (before !== undefined) before.draft = undefined;
      return finish();
    }

    const done: Commit = {
      draft: editor.draft,
      value,
      text: rules.format(value, row, ctx),
      previous: editor.previous,
      seen: editor.seen,
    };
    const save = (): boolean => {
      const cell = cellOf(editor);
      cell.draft = toDraft(undefined, true); // holds the cell until it is sent
      close();
      enqueue(cell, done);
      if (source === "enter" || source === "api") focusCell(editor);
      release();
      return true;
    };
    const verdict = verdictOf(editor, value);
    if (!isPromise(verdict)) return verdict === undefined ? save() : reject(verdict);

    if (byBlur) {
      // The editor closes now; the cell shows the value while it is checked.
      const cell = cellOf(editor);
      const draft = { ...toDraft(undefined, true), text: done.text };
      cell.draft = draft;
      finish();
      return verdict.then((message) => {
        // Edited again, taken back, deleted, or another adapter: this verdict is about nothing.
        if (cells.get(cell.key) !== cell || cell.draft !== draft || !draft.checking) return true;
        if (message === undefined) enqueue(cell, done);
        else {
          cell.draft = { ...draft, text: draftText(draft.draft), message, checking: false };
          announce(message);
          changed(rowId, columnId);
        }
        release();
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

  /** What the user should know: the server's value is not the one they started from. */
  const hintOf = (editor: Editor<TRow>): string | undefined => {
    const { rowId, columnId, rules, seen, previous, column } = editor;
    const cell = cells.get(keyOf(rowId, columnId));
    if (cell?.flying !== undefined) return undefined; // the answer tells
    const row = ledger.latest(rowId);
    if (row === undefined) return undefined;
    const now = cell?.saved ? cell.saved.value : valueIn({ column }, row);
    // The user's own value, stored after all, is not someone else's change.
    const isOwn = cell?.failed !== undefined && rules.same(now, cell.failed.value);
    if (isOwn || rules.same(now, seen)) return undefined;
    // Shown already when the editor opened, as the value of the cell.
    if (cell?.failed === undefined && cell?.draft === undefined && rules.same(now, previous)) {
      return undefined;
    }
    const ctx = context();
    return editingMessage(
      "editing.changedRemotely",
      { value: rules.format(now, row, ctx) || "\u2013" },
      ctx,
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
    const cell = cells.get(keyOf(rowId, columnId));
    // The user takes the value back: an async check of it does not send it any more.
    if (cell?.draft?.checking === true) cell.draft = { ...cell.draft, checking: false };
    const pending = cell?.next ?? cell?.flying;
    const kept = cell?.draft ?? pending ?? cell?.failed;
    const previous = (pending ?? cell?.saved)?.value ?? valueIn({ column }, row);
    const start = typed ?? (kept ? kept.draft : previous);
    const isText = typed !== undefined || (kept !== undefined && typeof start === "string");
    const seed = isText ? String(start) : kept ? draftText(start) : rules.seed(start, context());
    const untrack = ledger.track(rowId);
    const off = api.subscribeRow(rowId, () => rowChanged());
    open = {
      id: (editorId += 1),
      rowId,
      columnId,
      column,
      rules,
      trigger,
      row,
      previous: pending ? pending.value : previous,
      seen: cell?.draft?.seen ?? (pending ? pending.value : (cell?.failed?.seen ?? previous)),
      seed,
      start,
      unwatch() {
        off();
        untrack();
      },
      draft: kept ? start : seed,
      typed: typed !== undefined,
      error: cell && (cell.draft ?? cell.failed)?.message,
      hint: undefined,
      checking: false,
      run: 0,
    };
    open.hint = hintOf(open);
    if (open.hint !== undefined) announce(open.hint);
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
      // One editor at a time; it always closes. The app does not commit for the user.
      if (trigger === "api") park();
      else void commit("blur");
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

  // ── What happens around the edits ──

  const rowChanged = (): void => {
    const editor = open;
    if (editor === undefined) return;
    const { rowId, columnId } = editor;
    const row = ledger.latest(rowId);
    const reason = seams.rejectReason(rowId, columnId);
    if (
      reason === "row-locked" ||
      reason === "column-not-editable" ||
      (row !== undefined && options.isRowLocked?.(row) === true)
    ) {
      const message = editingMessage("editing.rowLocked", {}, context());
      park(message);
      announce(message);
      return;
    }
    const hint = hintOf(editor);
    if (hint === editor.hint) return;
    editor.hint = hint;
    if (hint !== undefined) announce(hint);
    changed(rowId, columnId);
  };

  /** A live patch deleted the row. What was entered there stays, and shows if the row comes back. */
  const rowRemoved = (rowId: string): void => {
    held.delete(rowId);
    setOutside(rowId, undefined);
    toMove.delete(rowId);
    const message = editingMessage("editing.rowRemoved", {}, context());
    let isLoss = open?.rowId === rowId;
    if (isLoss) park(message);
    for (const cell of cellsOf(rowId)) {
      if (cell.flying !== undefined) cell.flying.gone = true;
      if (cell.draft === undefined && cell.failed === undefined) continue;
      isLoss = true;
      // Not checked any further: there is nothing to save it to.
      if (cell.draft?.checking === true) cell.draft = { ...cell.draft, message, checking: false };
      changed(rowId, cell.columnId);
    }
    if (isLoss) announce(message);
  };

  /** The adapter was replaced, or the grid was destroyed: no value here belongs to its rows. */
  const forgetRows = (): void => {
    const unsent = (cell: Cell<TRow>, layer: Layer): Lost => ({
      id: `lost:${(lostId += 1)}`,
      rowId: cell.rowId,
      columnId: cell.columnId,
      label: cell.label,
      text: layer.text,
      phase: isSettled(layer) ? "unknown" : (layer.phase as CellPhase),
      message: layer.message,
    });
    park();
    generation += 1;
    let isLoss = false;
    for (const cell of cells.values()) {
      const { flying } = cell;
      const top = topOf(cell);
      if (flying !== undefined) {
        flying.orphan = unsent(cell, { ...flying, phase: "saving", message: undefined });
        lost.set(flying.orphan.id, flying.orphan);
      }
      if (top && (cell.draft ?? cell.next ?? cell.failed) !== undefined) {
        const entry = unsent(cell, top);
        entry.isUnsure = cell.unsureSince !== undefined;
        if (entry.phase === "saving") entry.phase = "draft"; // it waited, and is not sent any more
        lost.set(entry.id, entry);
        isLoss = true;
      }
      Object.assign(cell, {
        draft: undefined,
        next: undefined,
        flying: undefined,
        failed: undefined,
        saved: undefined,
        doubt: undefined,
        unsureSince: undefined,
      });
      changed(cell.rowId, cell.columnId);
    }
    waiting = [];
    overflow = false;
    for (const set of [held, outside, toMove, moving, toRead]) set.clear();
    if (isLoss) announce(editingMessage("editing.discarded", {}, context()));
  };

  const filterPatches = (patches: readonly LivePatch<TRow>[]): readonly LivePatch<TRow>[] => {
    const inserted = new Set<string>();
    for (const patch of patches) if (patch.kind === "row-insert") inserted.add(patch.rowId);
    const passed: LivePatch<TRow>[] = [];
    for (const patch of patches) {
      ledger.note(patch);
      const rowId = rowOfPatch(patch);
      if (patch.kind === "row-delete" && !inserted.has(patch.rowId)) rowRemoved(patch.rowId);
      else if (rowId !== undefined && ledger.isTracked(rowId)) valueSaid(patch);
      if (isGrouped() && isKnown(patch)) continue;
      // A new value of a row that waits to be inserted comes after the row.
      const isBehind = waiting.some(
        (other) => other.kind === "row-insert" && other.rowId === rowId,
      );
      if (!isBehind && !hasToWait(patch)) passed.push(patch);
      else if (waiting.length < MAX_WAITING_PATCHES) waiting.push(patch);
      else overflow = true;
    }
    return passed;
  };

  /** A patch came for a row with edits: what is known of a saved cell follows it. */
  const valueSaid = (patch: LivePatch<TRow>): void => {
    if (
      patch.kind !== "cell-update" &&
      patch.kind !== "row-update" &&
      patch.kind !== "row-insert"
    ) {
      return;
    }
    const { rowId } = patch;
    for (const cell of cellsOf(rowId)) {
      const { saved, rules } = cell;
      if (saved === undefined) continue;
      // Only what the patch changes: the rest of its row can be from before the save.
      let row: TRow | undefined;
      if (patch.kind === "row-insert") row = patch.row;
      else if (patch.kind === "row-update") {
        const isSame = rules.same(valueIn(cell, patch.previousRow), valueIn(cell, patch.row));
        if (!isSame) row = patch.row;
      } else if (patch.field === fieldOf(cell.column)) {
        row = { ...ledger.latest(rowId), [patch.field]: patch.value } as TRow;
      }
      if (row === undefined || rules.same(valueIn(cell, row), saved.value)) continue;
      saved.value = valueIn(cell, row);
      saved.text = textIn(cell, row);
      settleCell(cell);
      changed(rowId, cell.columnId);
    }
    if (outside.has(rowId)) {
      const row = ledger.latest(rowId);
      if (row !== undefined && !leavesFilter(row)) setOutside(rowId, undefined);
    }
    if (open?.rowId === rowId) rowChanged();
  };

  /** A patch says what the answer of a save said already: in a grouped view it would read again. */
  const isKnown = (patch: LivePatch<TRow>): boolean => {
    if (patch.kind !== "cell-update" && patch.kind !== "row-update") return false;
    const saved = new Map(
      cellsOf(patch.rowId).flatMap((cell) =>
        cell.saved === undefined ? [] : [[fieldOf(cell.column), cell] as const],
      ),
    );
    const isSaid = (field: string, value: unknown): boolean => {
      const cell = saved.get(field);
      return cell?.saved !== undefined && cell.rules.same(cell.saved.value, value);
    };
    if (saved.size === 0) return false;
    if (patch.kind === "cell-update") return isSaid(patch.field, patch.value);
    const before = patch.previousRow as Record<string, unknown>;
    return Object.entries(patch.row as Record<string, unknown>).every(
      ([field, value]) => sameValue(before[field], value) || isSaid(field, value),
    );
  };

  // ── What the user sees ──

  const hiddenOf = (): HiddenEdit[] => {
    const hidden: HiddenEdit[] = [];
    if (open?.typed === true && !isShown(open.rowId, open.columnId)) {
      const { rowId, columnId, column, row, draft } = open;
      const label = labelOf(column, row);
      const text = draftText(draft);
      hidden.push({
        id: keyOf(rowId, columnId),
        rowId,
        columnId,
        label,
        text,
        phase: "draft",
        message: undefined,
      });
    }
    for (const cell of cells.values()) {
      const { rowId, columnId, key, label } = cell;
      const top = topOf(cell);
      if (top === undefined || isSettled(top)) continue;
      if (open !== undefined && keyOf(open.rowId, open.columnId) === key) continue;
      const { text, message } = top;
      const phase = top.phase as CellPhase;
      if (!isShown(rowId, columnId)) {
        hidden.push({ id: key, rowId, columnId, label, text, phase, message });
      }
    }
    hidden.push(...lost.values());
    return hidden;
  };

  /** After every publication. */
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
    if (cells.size === 0 && open === undefined && lost.size === 0) return;
    for (const cell of cells.values()) settleCell(cell);
    if (!isAtRest()) return;
    const hidden = hiddenOf();
    const keys = hidden.map(({ id, phase }) => id + phase).join();
    if (keys === hiddenKeys) return;
    const isMore = hidden.length > (view?.hidden.length ?? 0);
    hiddenKeys = keys;
    notify();
    if (isMore) {
      const count = hidden.length;
      announce(editingMessage("editing.hidden", { count }, context(), count));
    }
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

  const phaseText = (phase: CellMark["phase"], message: string | undefined): string | undefined => {
    if (message !== undefined || phase === "saved" || phase === "error") return message;
    const ctx = context();
    if (phase === "draft") return editingMessage("editing.draft", {}, ctx);
    return phase === "saving"
      ? editingMessage("editing.saving", {}, ctx)
      : editingMessage("editing.unknown", {}, ctx);
  };

  const buildView = (): CellEditView<TRow> => {
    const marks: CellMark[] = [];
    for (const cell of cells.values()) {
      const { rowId, columnId } = cell;
      if (open?.rowId === rowId && open.columnId === columnId) continue;
      const top = topOf(cell);
      if (top === undefined) continue;
      const { phase, text, message } = top;
      const state = phaseText(phase, message);
      marks.push({
        rowId,
        columnId,
        phase,
        text,
        message: phase === "saving" ? undefined : state,
        label: state === undefined ? text : `${text}, ${state}`,
      });
    }
    const hidden = hiddenOf().map((edit) => ({
      ...edit,
      message: phaseText(edit.phase, edit.message),
    }));
    if (open === undefined) return { editor: undefined, marks, hidden, note };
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
      multiline: rules.multiline,
      seed,
      value: start,
      trigger,
      label: labelOf(column, row),
      error,
      hint,
      checking,
    };
    return { editor, marks, hidden, note };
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
      const offTap = channel.tap({
        filter: filterPatches,
        reading() {
          const startedAt = ledger.tick();
          const from = generation;
          return (rows) => {
            if (from !== generation || (cells.size === 0 && open === undefined)) return;
            for (const row of rows) {
              const rowId = api.getRowId(row);
              if (ledger.isTracked(rowId)) rowKnown(rowId, row, startedAt, false);
            }
          };
        },
      });
      const offApi = api.subscribe(published);
      // An export takes the rows of the server, or of the grid: never a value that is not saved.
      const { exportData } = api;
      const exportSaved: typeof exportData = (request) => {
        const count = session.getEditing().length;
        if (count > 0) {
          note = editingMessage("editing.unsavedExport", { count }, context(), count);
          announce(note);
          notify();
        }
        return exportData(request);
      };
      api.exportData = exportSaved;
      const offDiagnostics = api.diagnostics.subscribe((event) => {
        if (!("kind" in event)) {
          const { reason, phase, outcome } = event;
          if (phase === "start" && /^(query-changed|refresh|initial)$/.test(reason.kind)) {
            // The rows are read in the order of the server again, with all that waited.
            held.clear();
            for (const rowId of outside.keys()) setOutside(rowId, undefined);
            waiting = [];
          }
          if (phase === "end" && outcome === "ok" && reason.kind === "refresh") {
            if (moving.size > 0) placed = true;
          }
        } else if (event.kind === "adapter-swapped" || event.kind === "destroyed") forgetRows();
      });
      for (const { rowId, columnId } of cells.values()) sync(rowId, columnId);
      const off = (): void => {
        if (detach !== off) return;
        park();
        detach = undefined;
        if (api.exportData === exportSaved) api.exportData = exportData;
        offTap();
        offApi();
        offDiagnostics();
        attached.value();
      };
      detach = off;
      return off;
    },
    getEditing() {
      const found: {
        rowId: string;
        columnId: string;
        phase: "editing" | CellPhase;
        error?: string;
      }[] = [];
      if (open) {
        const { rowId, columnId, error } = open;
        found.push({ rowId, columnId, phase: "editing", ...(error ? { error } : {}) });
      }
      for (const cell of cells.values()) {
        const { rowId, columnId } = cell;
        if (open?.rowId === rowId && open.columnId === columnId) continue;
        const top = topOf(cell);
        if (top === undefined || isSettled(top)) continue;
        const { message } = top;
        const phase = top.phase as CellPhase;
        found.push({ rowId, columnId, phase, ...(message ? { error: message } : {}) });
      }
      return found;
    },
    isDirty(rowId) {
      if (open?.rowId === rowId && open.typed) return true;
      return session.getEditing().some((cell) => cell.rowId === rowId && cell.phase !== "editing");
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
      release();
    },
    park: () => park(),
    discard(rowId, columnId) {
      const cell = cells.get(keyOf(rowId, columnId));
      if (cell === undefined) return false;
      if (cell.draft !== undefined && !cell.draft.checking) cell.draft = undefined;
      else if (cell.draft === undefined && cell.failed !== undefined) {
        const { refused } = cell.failed;
        cell.failed = undefined;
        announce(editingMessage("editing.discarded", {}, context()));
        const row = ledger.latest(rowId);
        if (refused || row === undefined) changed(rowId, columnId);
        else doubt(cell, cell.rules.format(valueIn(cell, row), row, context()), undefined);
        return true;
      } else return false;
      announce(editingMessage("editing.discarded", {}, context()));
      changed(rowId, columnId);
      return true;
    },
    dismiss(id) {
      if (id === "note") {
        note = undefined;
        notify();
        return;
      }
      const entry = lost.get(id);
      if (entry !== undefined) {
        if (entry.phase === "saving") return; // its answer is still to come
        lost.delete(id);
        notify();
        if (entry.isUnsure) verify(entry);
        return;
      }
      if (open !== undefined && keyOf(open.rowId, open.columnId) === id) session.cancel();
      const cell = cells.get(id);
      if (cell !== undefined) session.discard(cell.rowId, cell.columnId);
    },
    setDraft(value) {
      const editor = open;
      if (editor === undefined) return;
      editor.draft = value;
      editor.typed = true;
      editor.run += 1;
      if (editor.error === undefined && !editor.checking) return;
      editor.error = undefined;
      editor.checking = false;
      changed(editor.rowId, editor.columnId);
    },
    getDraft: () => open?.draft,
    getMarkedText(rowId, columnId) {
      const cell = cells.get(keyOf(rowId, columnId));
      return cell && topOf(cell)?.text;
    },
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
      detach?.();
      generation += 1;
      for (const each of controllers) each.abort();
      controllers.clear();
      for (const cell of cells.values()) cell.release();
      cells.clear();
      lost.clear();
      waiting = [];
      for (const set of [held, outside, toMove, moving, toRead]) set.clear();
      view = undefined;
    },
  };
  return session;
};
