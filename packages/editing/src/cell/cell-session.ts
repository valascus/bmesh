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
 *   sure, the cell is marked and the row is read again. `row-ledger.ts` has the rules (A to D).
 * - The session has a value of its own only while the grid cannot know it: an unsent draft, a save
 *   that waits or is on its way, a failed save, a doubt. A confirmed value goes to the grid as a
 *   patch, and stays on its cell until the grid shows it (the next frame).
 * - Live patches go to the grid at once. The editor keeps its text wherever the row goes.
 *
 * So a cell is a stack of layers, and the mark shows the top one. They stay whatever happens to the
 * editor, the row's element, the sort or the filter (INV-20). Editing itself never fetches.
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
  type EditTrigger,
  type Field,
  type GridApi,
  type LivePatch,
  type NormalizedColumn,
} from "@bmesh/core";
import { resolveGridMessage } from "@bmesh/core/internal";
import { createListeners } from "../listeners";
import { cellMessage } from "../messages";
import {
  cellEditorOf,
  columnIn,
  contextOf,
  sameValue,
  fieldOf,
  headerOf,
  LocalText,
  type CellEditor,
  type CellEditorKind,
  type CellEditorOption,
  type CellEditorSpec,
  type TextContext,
} from "./cell-values";
import type { EditChannel } from "./edit-channel";
import type { HeldRows, Saved, Step } from "./held-rows";
import { createRowLedger, valuesOf, type Disputed } from "./row-ledger";
import { internalOf } from "../internal-api";

export interface CellCommitRequest<TRow> {
  readonly rowId: string;
  readonly columnId: string;
  /** The field of the column; undefined for a column without one. */
  readonly field: Field<TRow> | undefined;
  /** Parsed and exact: a decimal string for money and numbers, `yyyy-mm-dd` for dates, null for empty. */
  readonly value: unknown;
  /** The value the user saw when the editor opened; the server can compare it to find a conflict. */
  readonly previous: unknown;
  readonly row: TRow;
  /** Grows with every save of the page: a server can drop a save that arrives out of order. */
  readonly token: number;
  /** Aborted by `session.destroy()` only: nothing else stops a save that was sent. */
  readonly signal: AbortSignal;
}

/**
 * Resolve with the server's row, or with nothing when the value was saved as sent; reject to fail. The
 * next save of the same cell waits for this one, at most `saveTimeout`. Reject with a `GridError` of kind "validation", "forbidden", "auth" or "not-found" when the server refused;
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
   * Reads one row again when it is not sure what the server has; undefined when there is none. It has
   * to ask the server each time: an answer from a cache can be older than the save it should confirm,
   * and would settle the doubt with it. Default: the adapter's `getRows` with an `id-in` filter, and
   * one refresh if it cannot do that. The same goes for a cache in the adapter.
   */
  readonly readRow?: (rowId: string) => Promise<TRow | undefined>;
  /** Per column id; a column without an entry is edited by its type. */
  readonly editors?: Readonly<Record<string, CellEditorSpec<TRow>>>;
  /** On top of the column's `editable`. */
  readonly isEditable?: (rowId: string, columnId: string) => boolean;
  /**
   * Rows whose cells nobody can edit now. `useCellEditing` also asks `interaction.isRowLocked` of the grid:
   * a row is locked when one of them says so. A session made without the hook knows only this one.
   */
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
   * After a save. "hold" (default): the row stays where it is, with its new value, until the grid has
   * to load more rows of the list or the user sorts, filters, searches or refreshes; then it goes to its
   * real place. A row that is being edited or saved stays until that is over. A row that does not match
   * the filter any more stays too, and its cell says so. In a grouped view it stays
   * only until its groups are read again: at once, when the view uses the field.
   * "move": the row goes to its new place, by the server's own patch or by one refresh.
   */
  readonly afterEdit?: "hold" | "move";
  /**
   * After this many milliseconds without an answer a save counts as failed, and may have been stored
   * all the same: the next one can go, or the value can be dropped. A read of one row is given up
   * after the same time. Default 30,000; 0 or `Infinity` waits forever.
   */
  readonly saveTimeout?: number;
  /** Extra ways to start: typing on a cell, and Delete, which opens the editor empty. Default: none. */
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
  /** `dismiss` can drop it: it is not a request on its way. */
  readonly canDiscard: boolean;
}

export type EditSessionEvent =
  /** For a polite live region. */
  | { readonly kind: "announce"; readonly message: string }
  /** The editor closed and the keyboard belongs back on this cell. */
  | { readonly kind: "focus-cell"; readonly rowId: string; readonly columnId: string }
  /** The row with the focus went to a place that is not loaded: this cell is in its place now. */
  | { readonly kind: "focus-moved"; readonly rowId: string; readonly columnId: string };

export interface EditSession<TRow> {
  readonly mode: "cell";
  readonly editTriggers: readonly ("type" | "delete")[];
  /** Attaches the session to the grid; returns the detach. `CellEditing` does this. */
  attach(): () => void;
  /**
   * Cells with an open editor, a save on its way or a failed one, and what is listed as not saved
   * (`getView().hidden`), also from before the adapter was replaced.
   */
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
   * Drops the draft of a cell, or else the save that waits behind another, or else the failed one.
   * False when there is none. If the failed save may have been stored, the row is read again.
   */
  discard(rowId: string, columnId: string): boolean;
  /** Drops an entry of `getView().hidden` that has `canDiscard`. */
  dismiss(id: string): void;
  /**
   * What the open editor holds now, as a value: a decimal string or a number, `yyyy-mm-dd`, the value
   * of an option. Never re-renders anything, except to clear an error.
   */
  setDraft(value: unknown): void;
  /** The same for typed text, which is read in the locale that the editor was opened with. */
  setText(text: string): void;
  getDraft(): unknown;
  /** What the cell shows when that is not the grid's value: for a copy of what is on screen. */
  getMarkedText(rowId: string, columnId: string): string | undefined;
  getView(): CellEditView<TRow>;
  /** @internal For the session of the next grid. */
  readonly _inside?: Inside<TRow>;
  subscribe(listener: () => void): () => void;
  onEvent(listener: (event: EditSessionEvent) => void): () => void;
  /**
   * Detaches, forgets everything that is not saved, and aborts the signals of the saves on their way. The
   * server can store such a save all the same: without live patches the grid shows it after a refresh.
   */
  destroy(): void;
}

/** Where a value came from: what the cell showed when the editor opened, and what it was based on. */
interface Origin {
  previous: unknown;
  /** The value the user knew when they first typed; a difference to the server's is a conflict. */
  seen: unknown;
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
  readonly locale: string;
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
}

/** A value that was not sent. */
interface Draft {
  readonly draft: unknown;
  seen: unknown;
  readonly message: string | undefined;
  /** Committed, and an async validation decides. */
  readonly checked: Commit | undefined;
}

/** One request that saves a cell. */
interface Flight extends Commit {
  readonly sentAt: number;
  /** Not everything that was said since was heard, so its answer is not sure to be the last word. */
  isUnsure: boolean;
  /** The row went while the save was on its way. */
  isGone: boolean;
  /**
   * A live patch said the same value, and was kept until the save ends: the answer hands it over, or
   * else `failed` does. A refusal does not deny it.
   */
  isEchoed: boolean;
  /** The adapter was replaced: the entry in `lost` that stands for the save. */
  orphan: Lost | undefined;
}

interface Doubt {
  readonly value: unknown;
  /** The user saved this value and waits to hear of it. */
  readonly isOwn: boolean;
}

interface Cell<TRow> {
  readonly key: string;
  readonly rowId: string;
  readonly columnId: string;
  readonly column: NormalizedColumn<TRow>;
  readonly rules: CellEditor<TRow>;
  readonly label: string;
  /** For the text of a value while the row is not loaded. */
  readonly row: TRow | undefined;
  readonly release: () => void;
  draft: Draft | undefined;
  next: Commit | undefined;
  flying: Flight | undefined;
  failed: (Commit & { readonly of: Flight; readonly message: string }) | undefined;
  /** Confirmed, and handed to a grid that does not show it yet. */
  saved: { readonly value: unknown } | undefined;
  doubt: Doubt | undefined;
  /** The requests that may still be stored: `flying`, and those that timed out. */
  readonly out: Set<Flight>;
  /** All requests without an answer, also those that the user does not wait for. */
  pending: number;
  /** What the user sent and nobody refused: not someone else's change when the server has it. */
  mine: readonly { readonly value: unknown }[];
  /** When the last of its requests ended. */
  quietSince: number;
  /** A save ended without a clear answer: it may have been stored. */
  isUnsure: boolean;
}

type Column<TRow> = NormalizedColumn<TRow>;
type Lost = { -readonly [K in keyof HiddenEdit]: HiddenEdit[K] } & {
  readonly value: unknown;
  /** Its text now: a number is written in the locale of today, and of the grid that lists it. */
  readonly textNow: (ctx: TextContext) => string;
  /** A save that failed in a way that may have stored it. */
  isUnsure: boolean;
};

export const REFUSALS: ReadonlySet<unknown> = /* @__PURE__ */ new Set([
  "validation",
  "forbidden",
  "auth",
  "not-found",
] satisfies GridError["kind"][]);
export const SAVE_TIMEOUT = 30_000;
/** `setTimeout` fires at once for more than this. */
export const MAX_TIMEOUT = 2 ** 31 - 1;
/** The longest pause between two reads of a row that changes all the time. */
const MAX_PAUSE = 30_000;

/** Of all sessions: what is not saved, and the answer of a save, can go on to the next one. */
let lostId = 0;
let token = 0;

/** Saves on their way for data that the grid does not show any more: their answers say nothing here. */
const elsewhere = /* @__PURE__ */ new WeakSet<AbortController>();
/** Development only. */
export const leftBehind = (count: number): string =>
  `[bmesh] ${count} edited cells were not saved and are gone: the grid that is shown now has another source. Ask the user before you change to other data, see getEditing and isDirty of the editing.`;

/** What the session of a grid that is gone needs of the one that takes over (`moveTo`). */
interface Inside<TRow> {
  readonly lost: Map<string, Lost>;
  readonly controllers: Set<AbortController>;
  notify(): void;
  verify(save: Pick<Lost, "rowId" | "columnId" | "label" | "value">): void;
  orphaned(entry: Lost, error: { readonly reason: unknown } | undefined, isUnsure: boolean): void;
  /**
   * The grid is gone, and `next` belongs to another one over the same source. As when the adapter is
   * replaced: what was not saved is listed there, and the answer of a save on its way counts there.
   * `isLate`: that one has read its rows already, so it has to look after the doubts as well.
   */
  moveTo(next: EditSession<TRow>, isLate: boolean): void;
}

/** A cell without an edit. */
const NOTHING = {
  draft: undefined,
  next: undefined,
  flying: undefined,
  failed: undefined,
  saved: undefined,
  doubt: undefined,
  pending: 0,
  isUnsure: false,
};
const keyOf = (rowId: string, columnId: string): string => `${rowId}\u0000${columnId}`;

const isPromise = <T>(value: T | Promise<T>): value is Promise<T> =>
  typeof (value as { then?: unknown } | undefined)?.then === "function";

/** Runs `next` now for a value and later for a promise: a commit that can be synchronous is. */
const chain = <T, U>(value: T | Promise<T>, next: (value: T) => U | Promise<U>): U | Promise<U> =>
  isPromise(value) ? value.then(next) : next(value);

export const messageOf = (error: unknown): string | undefined => {
  const text =
    typeof error === "string" ? error : (error as { message?: unknown } | undefined)?.message;
  return typeof text === "string" && text !== "" ? text : undefined;
};

export const createEditSession = <TRow>(
  options: CreateEditSessionOptions<TRow>,
): EditSession<TRow> => createSession(options, () => options);

/** `given` has the options of now: those of a hook change with each render. */
export const createSession = <TRow>(
  {
    api,
    channel,
    isRowLocked,
  }: Pick<CreateEditSessionOptions<TRow>, "api" | "channel" | "isRowLocked">,
  given: () => Omit<CreateEditSessionOptions<TRow>, "api" | "channel" | "mode">,
): EditSession<TRow> => {
  const seams = editSeamsOf(api);
  const ledger = createRowLedger(api, (field, a, b) => {
    const column = api.getNormalizedColumns().find((each) => fieldOf(each) === field);
    return (column && rulesOf(column))?.same(a, b) === true;
  });
  const cells = new Map<string, Cell<TRow>>();
  /** What was left when the adapter was replaced: there is no cell for it any more. */
  const lost = new Map<string, Lost>();
  const controllers = new Set<AbortController>();
  const views = createListeners();
  const events = createListeners<[EditSessionEvent]>();
  /** "hold": rows that were saved since rows had to be loaded last, and when. They keep their place. */
  const held = new Map<string, number>();
  /** "hold": saved rows that do not match the filter any more, and the cell that says so. */
  const outside = new Map<string, string>();
  /** "move": a saved row has to go to its new place, which only a refresh can tell. */
  let needsMove = false;
  /** Rows that are being read again, or wait for that; the value tells one read from the next. */
  const reading = new Map<string, object>();
  /** How often in a row a read did not count. */
  const tries = new Map<string, number>();
  /** The ledger follows no more rows than those that are edited. */
  let isTrimmed = true;
  /** Rows that have another id now, by the one that they are edited, saved or focused under. */
  const newIds = new Map<string, string>();
  const noteId = (rowId: string, row: TRow): void => {
    const id = api.getRowId(row);
    if (id !== rowId) newIds.set(rowId, id);
  };
  /** Rows whose delete waits until the user applies it. */
  const leaving = new Set<string>();
  /** Rows that a read did not find on the server. */
  const missing = new Set<string>();
  /** Rows with a doubt about a field that no cell can be marked for. */
  const doubted = new Set<string>();
  let open: Editor<TRow> | undefined;
  let view: CellEditView<TRow> | undefined;
  let hiddenKeys = "";
  let editorId = 0;
  /** Raised when the adapter is replaced: what the old one says means nothing for these rows. */
  let generation = 0;
  let detach: (() => void) | undefined;
  /** The session of the grid that came after this one. */
  let heir: Inside<TRow> | undefined;
  /** The locale of the texts in `view`. */
  let viewLocale = "";

  const context = (): TextContext => contextOf(api);
  const say = (
    key: Parameters<typeof cellMessage>[0],
    vars: Parameters<typeof cellMessage>[1] = {},
    count?: number,
  ): string => cellMessage(key, vars, context(), count);
  const announce = (message: string): void => events.tell({ kind: "announce", message });
  const columnOf = (columnId: string) => columnIn(api, columnId);
  const rulesOf = (column: NormalizedColumn<TRow>): CellEditor<TRow> | undefined =>
    cellEditorOf(column, given().editors?.[column.id], context().messages);
  const nameOf = (row: TRow | undefined): string => {
    const { messages, locale } = context();
    const own = row === undefined ? undefined : given().rowName?.(row);
    return own ?? resolveGridMessage(messages, "grid.rowNameFallback", locale);
  };
  const labelOf = (column: NormalizedColumn<TRow>, row: TRow): string =>
    say("editing.cellLabel", { header: headerOf(column), row: nameOf(row) });
  const failureText = (error: unknown): string => {
    const message = messageOf(error) ?? say("editing.saveFailedUnknown");
    return say("editing.saveFailed", { message });
  };

  /** The editor, when it is open on this cell. */
  const editorOn = ({ rowId, columnId }: Pick<CellMark, "rowId" | "columnId">) =>
    open?.rowId === rowId && open.columnId === columnId ? open : undefined;

  // ── What is on display ──

  /** The columns on display, from the first one to the last one. */
  const visibleIds = (): string[] => {
    const { visibleStart, visibleMain, visibleEnd } = api.getSnapshot().columnLayout;
    return [...visibleStart, ...visibleMain, ...visibleEnd].map(({ id }) => id);
  };
  const isAtRest = (): boolean => /^(success|error)$/.test(api.getSnapshot().queryState.kind);
  const isListed = (rowId: string): boolean =>
    internalOf(api)._displayRows().indexOf(rowId) !== undefined;
  const isDrawn = (rowId: string): boolean => api.getSnapshot().rowIdByIndex.includes(rowId);
  /** While a new query loads, the rows of the last one are still on screen. */
  const isShown = (rowId: string, columnId?: string): boolean =>
    (isListed(rowId) || (!isAtRest() && isDrawn(rowId))) &&
    (columnId === undefined || visibleIds().includes(columnId));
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

  type Layer = Pick<CellMark, "phase" | "message"> & {
    readonly draft: unknown;
    readonly value?: unknown;
  };
  const topOf = (cell: Cell<TRow>): Layer | undefined => {
    const { draft, next, flying, failed, saved, doubt } = cell;
    if (draft !== undefined) {
      const { message, checked } = draft;
      if (checked !== undefined) return { ...checked, phase: "saving", message };
      return { phase: message === undefined ? "draft" : "error", message, draft: draft.draft };
    }
    const saving = next ?? flying;
    if (saving !== undefined) return { ...saving, phase: "saving", message: undefined };
    if (failed !== undefined) return { ...failed, phase: "error" };
    const rest = { message: undefined, draft: undefined };
    if (doubt !== undefined) return { ...rest, phase: "unknown", value: doubt.value };
    if (outside.get(cell.rowId) === cell.columnId) {
      const message = say("editing.leftFilter");
      return {
        ...rest,
        phase: "outside",
        message,
        value: shownIn(cell),
      };
    }
    return saved && { ...rest, phase: "saved", value: saved.value };
  };
  const textOf = (cell: Cell<TRow>, layer: Layer, ctx = context()): string =>
    "value" in layer ? formatted(cell, layer.value, ctx) : cell.rules.textOf(layer.draft, ctx);

  /** Nothing left to do for the user: the server has the value. */
  const isSettled = (layer: Layer | undefined): boolean =>
    layer === undefined || layer.phase === "saved" || layer.phase === "outside";

  /** Writes the state of one cell to the grid's seams, which keep the rows it needs in the cache. */
  const sync = (rowId: string, columnId: string): void => {
    const cell = cells.get(keyOf(rowId, columnId));
    const layer = cell && topOf(cell);
    const top = layer?.phase === "outside" ? undefined : layer;
    const editing = editorOn({ rowId, columnId });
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
    views.tell();
  };
  const changed = (rowId: string, columnId: string): void => {
    const key = keyOf(rowId, columnId);
    const cell = cells.get(key);
    if (cell !== undefined && topOf(cell) === undefined && cell.pending === 0) {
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
      ledger.follow(rowId);
      const release = api.subscribeRow(rowId, () => {
        cellsOf(rowId).forEach(settleCell);
        // The grid writes every row again after `setLocale`, and tells nobody else.
        if (view !== undefined && viewLocale !== context().locale) notify();
      });
      cell = {
        key,
        rowId,
        columnId: column.id,
        column,
        rules,
        label,
        row,
        release,
        ...NOTHING,
        out: new Set(),
        quietSince: 0,
        mine: [],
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

  const formatted = (cell: Cell<TRow>, value: unknown, ctx = context()): string =>
    cell.rules.format(value, ledger.latest(cell.rowId) ?? cell.row ?? ({} as TRow), ctx);
  /** What the user sees in a cell when nothing of theirs is over it. */
  const shownIn = (cell: Cell<TRow>): unknown => {
    const row = api.getRow(cell.rowId) ?? cell.row;
    return cell.saved ? cell.saved.value : row && valueIn(cell, row);
  };
  /** Listed, or still on screen from the query before. */
  const isOnScreen = (rowId: string): boolean => isListed(rowId) || isDrawn(rowId);
  /** The last read of the groups failed, perhaps the one after a save: an echo reads them again. */
  const hasFailedGroups = (): boolean => {
    const { queryState } = api.getSnapshot();
    return isGrouped() && (queryState.kind === "error" || "blockError" in queryState);
  };
  /** Live changes wait until the user applies them: until then the list stays as it is. */
  const isDeferred = (): boolean => api.getSnapshot().live?.mode === "defer";

  // ── What the server has: rules A to D of `row-ledger.ts` ──

  /** The grid shows what was handed to it: from here on its row is the only truth. */
  const settleCell = (cell: Cell<TRow>): void => {
    if (cell.saved === undefined) return;
    const row = api.getRow(cell.rowId) ?? cell.row ?? ({} as TRow);
    const fields = [...fieldsIn(cell.column, row)];
    if (fields.some((field) => ledger.isQueued(cell.rowId, field))) return;
    cell.saved = undefined;
    changed(cell.rowId, cell.columnId);
  };
  const setOutside = (rowId: string, columnId: string | undefined): void => {
    const before = outside.get(rowId);
    if (before === columnId) return;
    if (columnId === undefined) outside.delete(rowId);
    else outside.set(rowId, columnId);
    for (const each of [before, columnId]) if (each !== undefined) changed(rowId, each);
  };

  /** "hold": the cell says that its row stays although it does not match the filter any more. */
  const noteFilter = ({ rowId, columnId }: Cell<TRow>, row: TRow): void => {
    if (given().afterEdit !== "move") setOutside(rowId, leavesFilter(row) ? columnId : undefined);
  };

  /**
   * Hands a row to the grid, which shows it with the next frame; at once when changes wait. `own`: the
   * fields that the user saved. Of the others a change that waits and says the same goes on waiting.
   */
  const push = (
    knownAs: string,
    row: Partial<TRow>,
    own: ReadonlySet<string>,
    since = ledger.tick(),
  ): void => {
    // Under its new id too, and only under that once the old one is gone.
    const there = [newIds.get(knownAs), knownAs].filter(
      (id) => id !== undefined && api.getRow(id) !== undefined,
    ) as string[];
    for (const rowId of there.length > 0 ? there : [knownAs]) {
      // What the grid has: it reads from the difference which fields changed (counts, matches).
      const previousRow = (api.getRow(rowId) ?? row) as Record<string, unknown>;
      const fields = Object.entries(row).filter(
        ([field, value]) =>
          !isDeferred() || own.has(field) || !ledger.isWaiting(rowId, field, value),
      );
      ledger.queue(rowId, Object.fromEntries(fields) as Partial<TRow>, since);
      const isWhole = fields.length > 1 && !isDeferred();
      channel.push(
        isWhole
          ? [{ kind: "row-update", rowId, row, previousRow, origin: "save" } as LivePatch<TRow>]
          : fields.map(([field, value]) => ({
              kind: "cell-update",
              rowId,
              field: field as Field<TRow>,
              value,
              previousValue: previousRow[field],
              origin: "save",
            })),
      );
    }
  };

  const doubt = (cell: Cell<TRow>, value: unknown, isOwn = false): void => {
    cell.saved = undefined;
    cell.doubt = { value, isOwn };
    changed(cell.rowId, cell.columnId);
    readAgain(cell.rowId);
  };
  /** The fields that a column shows: a `valueGetter` is watched while it reads the row. */
  const fieldsIn = (column: Column<TRow>, row: TRow): ReadonlySet<string> => {
    const field = fieldOf(column);
    if (field !== undefined) return new Set([field]);
    const used = new Set<string>();
    const get = (target: object, key: PropertyKey): unknown => {
      used.add(String(key));
      return Reflect.get(target, key);
    };
    try {
      valueIn({ column }, new Proxy(row as object, { get }) as TRow);
      return used;
    } catch {
      return new Set(Object.keys(row as object)); // it does not say: any of them
    }
  };
  /** The row as it was known, with these values for the fields in doubt. */
  const rowWith = (rowId: string, fields: Disputed): TRow =>
    ({ ...ledger.latest(rowId), ...Object.fromEntries(fields) }) as TRow;
  /** The columns that show one of these fields. */
  const showing = (rowId: string, fields: Disputed): Column<TRow>[] => {
    if (fields.size === 0) return [];
    const row = rowWith(rowId, fields);
    return api
      .getNormalizedColumns()
      .filter((column) => [...fieldsIn(column, row)].some((field) => fields.has(field)));
  };
  /** D: marks the cells of these fields, below a draft or a save that they have. */
  const dispute = (rowId: string, fields: Disputed, columns = showing(rowId, fields)): void => {
    if (fields.size === 0) return;
    const row = rowWith(rowId, fields);
    let isMarked = false;
    for (const column of columns) {
      const rules = rulesOf(column);
      if (rules === undefined) continue;
      isMarked = true;
      doubt(cellFor(rowId, column, rules, row), valueIn({ column }, row));
    }
    if (isMarked) return;
    doubted.add(rowId);
    readAgain(rowId);
  };
  const endDoubt = (cell: Cell<TRow>): void => {
    cell.doubt = undefined;
    cell.isUnsure = false;
    changed(cell.rowId, cell.columnId);
  };

  /** The server said what a row is; `startedAt` is when it was asked. True when it ended a doubt. */
  const rowRead = (rowId: string, read: TRow, startedAt: number): boolean => {
    missing.delete(rowId);
    const waiting = cellsOf(rowId).filter(
      ({ doubt: each, out, quietSince }) => each && out.size === 0 && quietSince < startedAt, // B, C
    );
    const isNeeded = waiting.length > 0 || doubted.has(rowId);
    const doubts = new Set(waiting.flatMap(({ column }) => [...fieldsIn(column, read)]));
    const { row, disputed, isOpen } = ledger.read(
      rowId,
      read,
      startedAt,
      isNeeded ? doubts : undefined,
    );
    if (!isNeeded) return false;
    const left = new Set(showing(rowId, disputed).map(({ id }) => id));
    const ending = waiting.filter(({ columnId }) => !left.has(columnId)); // B
    if (!isOpen) doubted.delete(rowId);
    const inList = (cell: Cell<TRow>): unknown => valueIn(cell, api.getRow(rowId) ?? row);
    const own = new Set(
      ending
        // Or the list does not have the save yet that this read is newer than.
        .filter(
          (cell) =>
            isMine(cell, valueIn(cell, row)) ||
            (isMine(cell, cell.doubt!.value) && !cell.rules.same(cell.doubt!.value, inList(cell))),
        )
        .flatMap(({ column }) => [...fieldsIn(column, row)]),
    );
    const isLater = (cell: Cell<TRow>): boolean =>
      isDeferred() &&
      [...fieldsIn(cell.column, row)].some(
        (field) =>
          !own.has(field) &&
          ledger.isWaiting(rowId, field, (row as Record<string, unknown>)[field]),
      );
    // Known before the grid has it.
    const later = new Set(ending.filter(isLater));
    // The grid may drop this answer, or have an older patch to come.
    push(rowId, row, own, startedAt);
    for (const cell of ending) {
      const { isOwn, value: wanted } = cell.doubt!;
      const value = valueIn(cell, row);
      const isTop = topOf(cell)?.phase === "unknown";
      cell.doubt = undefined;
      if (cell.failed === undefined) cell.isUnsure = false; // else the user decides first: C
      cell.saved = later.has(cell) ? undefined : { value };
      const now = { previous: value, seen: value };
      if (isMine(cell, value)) startFrom(cell, now);
      else if (!isOwn && isMine(cell, wanted)) startFrom(cell, now, { value: wanted }); // it was not stored
      if (isOwn) {
        noteFilter(cell, row);
        const isKept = cell.rules.same(value, wanted);
        if (isTop) announceSaved(cell, value, isKept);
      }
      changed(rowId, cell.columnId);
    }
    for (const cell of ending) settleCell(cell); // the grid has it already
    if (open?.rowId === rowId) rowChanged();
    return ending.length > 0;
  };

  /** Without a connection when the grid starts again, see `resume`. One read at a time for a row. */
  const readAgain = (rowId: string): void => {
    const inDoubt = cellsOf(rowId).filter((cell) => cell.doubt !== undefined);
    if (inDoubt.length === 0 && !doubted.has(rowId)) tries.delete(rowId);
    const isUseful = doubted.has(rowId) || inDoubt.some(({ out }) => out.size === 0); // C
    if (!isUseful || !channel.isConnected() || reading.has(rowId)) return;
    const read = {};
    reading.set(rowId, read);
    // A row that changes faster than it can be read is asked for less and less often.
    const count = tries.get(rowId) ?? 0;
    if (count < 2) queueMicrotask(() => void readRow(rowId, read));
    else setTimeout(() => void readRow(rowId, read), Math.min(250 * 2 ** count, MAX_PAUSE));
  };
  const readRow = async (rowId: string, read: object): Promise<void> => {
    // Given up by the user, or of another adapter.
    const isOver = (): boolean => reading.get(rowId) !== read;
    if (isOver()) return;
    const startedAt = ledger.tick();
    const id = newIds.get(rowId) ?? rowId; // the server knows no other
    let row: TRow | undefined;
    let isAnswered = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      row = await Promise.race([
        given().readRow?.(id) ?? channel.readRow(id, api.getRowId),
        new Promise<never>((_, reject) => {
          timer = afterTimeout(reject);
        }),
      ]);
    } catch {
      isAnswered = false;
    }
    clearTimeout(timer);
    if (isOver()) return;
    reading.delete(rowId);
    if (row !== undefined) {
      if (rowRead(rowId, row, startedAt)) tries.delete(rowId);
      else tries.set(rowId, (tries.get(rowId) ?? 0) + 1);
      readAgain(rowId); // what did not count
      return;
    }
    if (isAnswered) missing.add(rowId);
    const isLeft = doubted.has(rowId) || cellsOf(rowId).some((cell) => cell.doubt !== undefined);
    if (!isLeft || (isAnswered && !isShown(rowId))) forgetMissing();
    else if (!isAnswered && (isDeferred() || !isShown(rowId))) {
      // No list that is read has the row, or it would show what waits.
      tries.set(rowId, (tries.get(rowId) ?? 1) + 1);
      readAgain(rowId);
    } else if (isDeferred()) api.markStale(); // a refresh would show what waits: the user decides
    else api.refresh(); // the next answer that has the row ends the doubt
  };
  /** The server has no such row and the grid shows none: nothing is left to find out. */
  const forgetMissing = (): void => {
    for (const rowId of missing) {
      if (isShown(rowId)) continue;
      missing.delete(rowId);
      doubted.delete(rowId);
      for (const cell of cellsOf(rowId)) if (cell.doubt !== undefined) endDoubt(cell);
    }
  };
  /** Runs `then` when a request takes longer than `saveTimeout`. */
  const afterTimeout = (then: () => void): ReturnType<typeof setTimeout> | undefined => {
    const { saveTimeout = SAVE_TIMEOUT } = given();
    const isLimited = saveTimeout > 0 && saveTimeout <= MAX_TIMEOUT;
    return isLimited ? setTimeout(then, saveTimeout) : undefined;
  };
  /** The grid runs, and the session listens: what was answered before is looked after now. */
  const resume = (): void => {
    for (const cell of cells.values()) {
      // What was handed over in the last frame before a stop never got to the grid.
      if (ledger.isQueued(cell.rowId)) doubted.add(cell.rowId);
      if (cell.saved !== undefined) doubt(cell, cell.saved.value);
      readAgain(cell.rowId);
    }
  };

  /**
   * What is typed or waits in a cell started from a value, and that has changed for a reason that is
   * the user's own: a save of theirs was stored or refused. `was`: only what started from this value.
   */
  const startFrom = (cell: Cell<TRow>, to: Origin, was?: { readonly value: unknown }): void => {
    const isFrom = (value: unknown): boolean =>
      was === undefined || cell.rules.same(value, was.value);
    const { draft } = cell;
    const editor = editorOn(cell);
    for (const each of [was && cell.next, draft?.checked, editor]) {
      if (each && isFrom(each.previous)) each.previous = to.previous;
    }
    for (const each of [was && cell.next, draft?.checked, draft, editor]) {
      if (each && isFrom(each.seen)) each.seen = to.seen;
    }
  };
  const isMine = (cell: Cell<TRow>, value: unknown): boolean =>
    cell.mine.some((sent) => cell.rules.same(value, sent.value));
  /** Says what became of a save, when the user can see it. */
  const announceSaved = (cell: Cell<TRow>, value: unknown, isKept: boolean): void => {
    const { rowId, columnId } = cell;
    if (!isShown(rowId, columnId) || editorOn(cell)) return;
    const said = isKept ? "editing.saved" : "editing.serverHas";
    const message = say(said, { value: formatted(cell, value) });
    const row = ledger.latest(rowId);
    announce(
      row !== undefined && leavesFilter(row) ? `${message}. ${say("editing.leftFilter")}` : message,
    );
  };

  // ── Where the row goes (OD-6) ──

  const isSaving = (rowId?: string): boolean => {
    for (const cell of cells.values()) {
      if (rowId !== undefined && cell.rowId !== rowId) continue;
      if (cell.flying !== undefined || cell.draft?.checked !== undefined) return true;
    }
    return false;
  };
  /** Of a grid that was made with `channel.connect`: else nothing can stay anywhere. */
  const list = (): HeldRows<TRow> | undefined => channel.heldRows(api);
  const isHolding = (): boolean =>
    given().afterEdit !== "move" && !isGrouped() && list() !== undefined;
  const isBusy = (rowId: string): boolean => open?.rowId === rowId || isSaving(rowId);
  const saveOf = ({ rowId, column }: Cell<TRow>): Saved => {
    const field = fieldOf(column);
    return { rowId, fields: field === undefined ? undefined : [field] };
  };
  /** A value of this row was saved, or may have been. Without live patches nobody says where it is then. */
  const mayHaveMoved = (save: Saved): void => {
    if (isHolding() && !channel.isLive()) list()!.mayHaveMoved(save);
  };
  /** The row with the focus is about to go, and these come after and before it. */
  let leaves:
    | { readonly rowId: string; readonly beside: readonly string[]; readonly name: string }
    | undefined;
  const watchFocus = (): void => {
    const rowId = api.getSnapshot().focusedCell?.rowId;
    const rows = internalOf(api)._displayRows();
    const at = rowId === undefined ? undefined : rows.indexOf(rowId);
    if (rowId === undefined || at === undefined) return;
    const beside = [1, -1, 2, -2].flatMap((by) => {
      const row = rows.rowAt(at + by);
      return row?.kind === "data" ? row.rowId : [];
    });
    leaves = { rowId, beside, name: nameOf(api.getRow(rowId)) };
  };
  /** INV-12: the focus goes with the row, or else to the row that is in its place now. No scroll. */
  const keepFocus = (): void => {
    const { focusedCell } = api.getSnapshot();
    if (focusedCell === undefined) return;
    const { rowId, columnId } = focusedCell;
    const own = newIds.get(rowId);
    const move = (next: string): void => {
      api.focusCell(next, columnId, true); // `CellEditing` moves the DOM focus: the grid would scroll to it
      events.tell({ kind: "focus-moved", rowId: next, columnId });
      notify(); // drawn in one commit with the rows
    };
    if (own !== undefined && !isShown(rowId) && isShown(own)) {
      leaves = undefined;
      move(own); // the same row: nothing to say
      return;
    }
    if (leaves === undefined) return;
    if (focusedCell.rowId !== leaves.rowId) leaves = undefined;
    else if (!isShown(leaves.rowId)) {
      const { beside, name } = leaves;
      const next = beside.find((id) => isShown(id));
      leaves = undefined;
      announce(say("editing.rowWent", { row: name }));
      if (next !== undefined) move(next);
    }
  };
  /** "move" without live patches: one refresh for all saves, and not under an editor. */
  const moveRows = (): void => {
    if (!needsMove || open !== undefined || isSaving()) return;
    needsMove = false;
    api.refresh();
  };

  // ── Saving ──

  const enqueue = (cell: Cell<TRow>, commit: Commit): void => {
    announce(say("editing.saving"));
    cell.draft = undefined;
    if (cell.flying === undefined) fly(cell, commit);
    else {
      // The value that waited is never sent: this one starts from what that one started from.
      const { next, rules } = cell;
      if (next && rules.same(commit.previous, next.value)) commit.previous = next.previous;
      if (next && rules.same(commit.seen, next.value)) commit.seen = next.seen;
      cell.next = commit;
      changed(cell.rowId, cell.columnId);
    }
  };

  const isRefusal = (error: unknown): boolean =>
    REFUSALS.has((error as { kind?: unknown } | undefined)?.kind);

  /**
   * A save of the adapter before was stored, or may have been. The new one may ask the same server,
   * and may have read the row before it had this value.
   */
  const verify = (save: Pick<Lost, "rowId" | "columnId" | "label" | "value">): void => {
    if (heir !== undefined) return heir.verify(save);
    const { rowId, columnId, label, value } = save;
    if (api.status === "destroyed") return;
    const column = columnOf(columnId);
    const rules = column && rulesOf(column);
    if (column === undefined || rules === undefined) return;
    // The row may still be loading, asked for before the server had the value.
    const cell = cellFor(rowId, column, rules, api.getRow(rowId), label);
    if (cell.flying !== undefined) cell.flying.isUnsure = true;
    cell.quietSince = ledger.tick();
    cell.mine = [...cell.mine, { value }];
    doubt(cell, value);
  };

  /** The answer of a save whose adapter, or whose grid, was replaced meanwhile. */
  const orphaned: Inside<TRow>["orphaned"] = (entry, error, isUnsure) => {
    if (heir !== undefined) return heir.orphaned(entry, error, isUnsure);
    const isRefused = error !== undefined && isRefusal(error.reason);
    const isListed = lost.has(entry.id);
    if (error !== undefined && isListed) {
      entry.phase = "error";
      entry.canDiscard = true;
      entry.message = failureText(error.reason);
      entry.isUnsure = isUnsure || !isRefused;
      announce(`${entry.label}: ${entry.message}`);
      notify();
      return;
    }
    lost.delete(entry.id);
    if (isListed) notify();
    if (!isRefused) verify(entry); // also when the user dropped it while it was out
  };

  /** The echo that was kept for the answer goes to the grid as a change of the server: it can wait. */
  const passEcho = ({ rowId, column }: Cell<TRow>, flight: Flight): void => {
    const field = fieldOf(column);
    if (!flight.isEchoed || field === undefined) return;
    flight.isEchoed = false;
    const previousValue = (api.getRow(rowId) as Record<string, unknown> | undefined)?.[field];
    const { value } = flight;
    ledger.queue(rowId, { [field]: value } as Partial<TRow>, ledger.tick());
    channel.push([
      { kind: "cell-update", rowId, field: field as Field<TRow>, value, previousValue },
    ]);
  };

  const fly = (cell: Cell<TRow>, commit: Commit): void => {
    const { rowId, columnId, rules, column } = cell;
    const flight: Flight = {
      ...commit,
      sentAt: ledger.tick(),
      isUnsure: detach === undefined,
      isGone: false,
      isEchoed: false,
      orphan: undefined,
    };
    cell.out.add(flight);
    cell.mine = [...cell.mine, commit];
    cell.pending += 1;
    cell.flying = flight;
    cell.next = undefined;
    cell.failed = undefined;
    // `doubt` stays below it: it counts again when this save is refused.
    const base = ledger.latest(rowId) ?? cell.row ?? ({} as TRow);
    const seq = (token += 1);
    const from = generation;
    const controller = new AbortController();
    controllers.add(controller);
    changed(rowId, columnId);

    /** It is not the one the cell waits for any more: it was given up, and the user went on. */
    const isPast = (): boolean => cell.flying !== flight && cell.failed?.of !== flight;

    const succeeded = (answer: TRow | undefined): void => {
      const field = fieldOf(column);
      const said = answer ?? ((field === undefined ? {} : { [field]: commit.value }) as TRow);
      if (answer !== undefined) noteId(rowId, answer);
      const { row, disputed } = ledger.answer(rowId, said, flight.sentAt, base, field);
      const inDispute = showing(rowId, disputed);
      // Without a field and without a row nobody knows what the column shows now.
      const wasPast = isPast();
      const wanted = wasPast ? cell.doubt : { value: commit.value, isOwn: true };
      const isTold = field !== undefined || answer !== undefined;
      const value = isTold ? valueIn(cell, said) : commit.value;
      const isKept = rules.same(value, commit.value);
      const isGone = flight.isGone && !isShown(rowId);
      const inDoubt =
        !isGone &&
        (inDispute.some(({ id }) => id === columnId) ||
          flight.isGone ||
          flight.isUnsure ||
          cell.out.size > 0 || // C
          (wasPast && cell.isUnsure) || // C: a later save was lost
          !isTold ||
          !channel.isConnected());
      const stored = { previous: value, seen: isKept ? value : commit.value };
      startFrom(cell, stored, commit);
      if (isKept) startFrom(cell, stored);
      const follower = cell.flying === flight ? cell.next : undefined;
      const isRepeat = isKept && !inDoubt && follower && rules.same(follower.value, value);
      if (cell.flying === flight) cell.flying = undefined;
      if (cell.failed?.of === flight) cell.failed = undefined;
      if (isRepeat) cell.next = undefined;
      if (!wasPast) cell.isUnsure = false;

      if (given().afterEdit === "move") needsMove ||= !channel.isLive();
      else {
        held.set(rowId, flight.sentAt);
        // The field that was saved counts always: what is known of a row that is not loaded can be old.
        const isNews = ([name, now]: [string, unknown]): boolean =>
          name === field ||
          [base, api.getRow(rowId) ?? base].some(
            (each) => !sameValue((each as Record<string, unknown>)[name], now),
          );
        const news = Object.entries(said as object).filter(isNews);
        mayHaveMoved(isTold ? { rowId, fields: news.map(([name]) => name) } : saveOf(cell));
      }
      if (!inDoubt) {
        cell.doubt = undefined;
        cell.saved = isGone ? undefined : { value };
        if (!isGone) noteFilter(cell, row);
      }
      const isLast = follower === undefined || isRepeat === true;
      if (inDoubt) {
        // The user may have dropped it before this answer: it was stored, and the list does not have it.
        const isLost = wanted === undefined || !isMine(cell, wanted.value);
        doubt(cell, (isLost ? commit : wanted).value, isLast && wanted?.isOwn);
      }
      // A. Without a row in the answer only the field is known.
      if (isGone) settleCell(cell);
      else {
        push(rowId, answer !== undefined ? row : said, fieldsIn(column, row));
      }
      dispute(
        rowId,
        disputed,
        inDispute.filter(({ id }) => id !== columnId),
      );
      if (!isLast) fly(cell, follower!);
      else if (!inDoubt) {
        if (isGone) {
          // A live patch took the row out of the view: because of this edit, or because it is gone.
          const key = leavesFilter(row) ? "editing.leftFilter" : "editing.rowRemoved";
          announce(say(key));
        } else if (isSettled(topOf(cell))) announceSaved(cell, value, isKept);
        changed(rowId, columnId);
      }
    };

    const failed = (error: unknown): void => {
      const isUnclear = !isRefusal(error) || flight.isEchoed;
      if (flight.isEchoed) cell.isUnsure = true;
      passEcho(cell, flight);
      if (!isUnclear) cell.mine = cell.mine.filter((each) => each !== commit);
      const wasPast = isPast();
      if (isUnclear) mayHaveMoved(saveOf(cell));
      if (isUnclear && !cell.out.has(flight)) {
        cell.isUnsure = true;
        // The user went on, and it may have been stored after all.
        if (cell.flying !== undefined && cell.flying !== flight) cell.flying.isUnsure = true;
        if (wasPast) doubt(cell, cell.doubt?.value ?? shownIn(cell));
      }
      if (wasPast) return;
      startFrom(cell, commit, commit);
      const follower = cell.flying === flight ? cell.next : undefined;
      if (cell.flying === flight) cell.flying = undefined;
      if (follower !== undefined) {
        fly(cell, follower); // the newer value decides
        return;
      }
      const message = failureText(error);
      cell.failed = { ...commit, of: flight, message };
      announce(isShown(rowId, columnId) ? message : `${cell.label}: ${message}`);
      changed(rowId, columnId);
      rowChanged();
    };

    const settle = (error?: { readonly reason: unknown }, answer?: TRow): void => {
      // The session was destroyed, or shows other data.
      if (controller.signal.aborted || elsewhere.has(controller)) return;
      if (flight.orphan !== undefined) orphaned(flight.orphan, error, cell.isUnsure);
      if (from !== generation) {
        // Given up before the adapter was replaced, and perhaps stored after all.
        const { label } = cell;
        const isStored = error === undefined || !isRefusal(error.reason);
        const { value } = commit;
        if (!flight.orphan && isStored) verify({ rowId, columnId, label, value });
        // The save gave the row another id: the new list may have it under that one.
        const newId = answer && api.getRowId(answer);
        if (newId && newId !== rowId) verify({ rowId: newId, columnId, label, value });
        return;
      }
      if (error === undefined) succeeded(answer);
      else failed(error.reason);
      moveRows();
    };
    const timer = afterTimeout(() => settle({ reason: say("editing.noAnswer") }));
    const answered = (error?: { readonly reason: unknown }, row?: TRow): void => {
      clearTimeout(timer);
      controllers.delete(controller);
      cell.out.delete(flight);
      if (from === generation) cell.pending -= 1;
      cell.quietSince = ledger.tick();
      settle(error, row);
      readAgain(rowId); // C: what waited for the end of this request
    };

    let answer: Promise<TRow | void>;
    try {
      answer = Promise.resolve(
        given().onCellEdit({
          rowId,
          columnId,
          field: fieldOf(column) as Field<TRow> | undefined,
          value: commit.value,
          previous: commit.previous,
          row: base,
          token: seq,
          signal: controller.signal,
        }),
      );
    } catch (error) {
      answer = Promise.reject(error as Error);
    }
    answer.then(
      (row) => answered(undefined, row ?? undefined),
      (reason: unknown) => answered({ reason }),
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
    events.tell({ kind: "focus-cell", rowId, columnId });
  const cellOf = (editor: Editor<TRow>): Cell<TRow> =>
    cellFor(editor.rowId, editor.column, editor.rules, ledger.latest(editor.rowId) ?? editor.row);

  const draftOf = (editor: Editor<TRow>, message?: string, checked?: Commit): Draft => ({
    draft: editor.draft,
    seen: editor.seen,
    message,
    checked,
  });
  /** Closes the editor for a reason that is not the user's: what was typed becomes a draft. */
  const park = (message?: string): void => {
    const editor = open;
    if (editor === undefined) return;
    if (editor.typed) cellOf(editor).draft = draftOf(editor, message);
    close();
    moveRows();
  };

  /** Why a cell cannot be saved now, whoever locked it. */
  const lockOf = (rowId: string, columnId: string): string | undefined => {
    const row = isDeferred() ? api.getRow(rowId) : ledger.latest(rowId);
    const isLocked =
      /^(row-locked|column-not-editable)$/.test(String(seams.rejectReason(rowId, columnId))) ||
      (row !== undefined && isRowLocked?.(row) === true);
    return isLocked ? say("editing.rowLocked") : undefined;
  };

  const verdictOf = (
    editor: Editor<TRow>,
    value: unknown,
  ): string | undefined | Promise<string | undefined> => {
    try {
      const row = ledger.latest(editor.rowId) ?? editor.row;
      const verdict = given().validateCell?.(value, row, editor.columnId);
      // The row may be locked by the time the check is done.
      return chain(
        isPromise(verdict) ? verdict.catch(failureText) : verdict,
        (message) => message ?? lockOf(editor.rowId, editor.columnId),
      );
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
    const finish = (then?: () => void): boolean => {
      close();
      then?.();
      // After Tab the next editor takes the focus, see `commitAndMove`.
      if (source === "enter" || source === "api") focusCell(editor);
      moveRows();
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
    const reject = (message: string): boolean => {
      if (byBlur) {
        cellOf(editor).draft = draftOf(editor, message);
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
    const pending = before?.next ?? before?.flying ?? before?.saved;
    const isKnown = pending !== undefined || !(before?.failed ?? before?.doubt);
    // What waits for the apply is not on screen: the user who enters the same value means a save.
    const shown = (isDeferred() ? api.getRow(rowId) : undefined) ?? row;
    const last = pending ? pending.value : valueIn(editor, shown);
    if (isKnown && rules.same(value, last)) {
      if (before !== undefined) before.draft = undefined;
      return finish();
    }

    const done: Commit = {
      draft: editor.draft,
      value,
      previous: editor.previous,
      seen: editor.seen,
    };
    const save = (): boolean => {
      const cell = cellOf(editor);
      cell.draft = draftOf(editor, undefined, done); // holds the cell until it is sent
      return finish(() => enqueue(cell, done));
    };
    const verdict = verdictOf(editor, value);
    if (!isPromise(verdict)) return verdict === undefined ? save() : reject(verdict);

    if (byBlur) {
      // The editor closes now; the cell shows the value while it is checked.
      const cell = cellOf(editor);
      const draft = draftOf(editor, undefined, done);
      cell.draft = draft;
      finish();
      return verdict.then((message) => {
        // Edited again, taken back, deleted, or another adapter: this verdict is about nothing.
        if (cells.get(cell.key) !== cell || cell.draft !== draft) return true;
        if (message === undefined) enqueue(cell, done);
        else {
          cell.draft = draftOf(editor, message);
          announce(message);
          changed(rowId, columnId);
        }
        moveRows();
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
    const rules = column && rulesOf(column);
    return (
      rules !== undefined &&
      rules.accepts(api.getCellValue(rowId, columnId)) &&
      given().isEditable?.(rowId, columnId) !== false
    );
  };

  /** What the user should know: the server's value is not the one they started from. */
  const hintOf = (editor: Editor<TRow>): string | undefined => {
    const { rowId, columnId, rules, seen, previous, column } = editor;
    const cell = cells.get(keyOf(rowId, columnId));
    if ((cell?.flying ?? cell?.doubt) !== undefined) return undefined; // the answer tells
    const row = ledger.latest(rowId);
    if (row === undefined) return undefined;
    const now = valueIn({ column }, row);
    // The user's own value, stored after all, is not someone else's change.
    const isOwn = cell !== undefined && isMine(cell, now);
    if (isOwn || rules.same(now, seen)) return undefined;
    // Shown already when the editor opened, as the value of the cell.
    if (cell?.failed === undefined && cell?.draft === undefined && rules.same(now, previous)) {
      return undefined;
    }
    return say("editing.changedRemotely", { value: rules.format(now, row, context()) || "\u2013" });
  };

  const openEditor = (
    rowId: string,
    columnId: string,
    trigger: EditTrigger,
    typed: string | undefined,
  ): boolean => {
    const column = columnOf(columnId);
    const rules = column && rulesOf(column);
    const row = ledger.latest(rowId);
    if (column === undefined || rules === undefined || row === undefined) return false;
    const cell = cells.get(keyOf(rowId, columnId));
    // The user takes the value back: an async check of it does not send it any more.
    if (cell?.draft?.checked) cell.draft = { ...cell.draft, checked: undefined };
    const pending = cell?.next ?? cell?.flying;
    const kept = cell?.draft ?? pending ?? cell?.failed;
    // What the user sees on the cell.
    const shown = pending ?? cell?.doubt ?? cell?.saved;
    const previous = shown ? shown.value : valueIn({ column }, api.getRow(rowId) ?? row);
    const ctx = context();
    const start =
      typed !== undefined ? new LocalText(typed, ctx.locale) : (kept?.draft ?? previous);
    const seed = typed ?? (kept ? rules.textOf(start, ctx) : rules.seed(start, ctx));
    ledger.follow(rowId);
    open = {
      id: (editorId += 1),
      rowId,
      columnId,
      column,
      rules,
      trigger,
      row,
      previous,
      seen: cell?.draft?.seen ?? (pending ? previous : (cell?.failed?.seen ?? previous)),
      seed,
      start,
      locale: ctx.locale,
      unwatch: api.subscribeRow(rowId, () => rowChanged()),
      draft: kept ? start : new LocalText(seed, ctx.locale),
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
        !given().editTriggers?.includes(trigger)
      ) {
        return false;
      }
      if (editorOn({ rowId, columnId })) return true;
      // One editor at a time; it always closes. The app does not commit for the user.
      if (trigger === "api") park();
      else void commit("blur");
      // Delete opens the editor empty. Like typed text, it is sent by Enter, Tab or a press elsewhere.
      return openEditor(rowId, columnId, trigger, trigger === "delete" ? "" : seed);
    },
  };

  // ── What happens around the edits ──

  const rowChanged = (): void => {
    const editor = open;
    if (editor === undefined) return;
    const { rowId, columnId } = editor;
    const message = lockOf(rowId, columnId);
    if (message !== undefined) {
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
    list()?.drop(rowId);
    setOutside(rowId, undefined);
    const message = say("editing.rowRemoved");
    let isLoss = open?.rowId === rowId;
    if (isLoss) park(message);
    for (const cell of cellsOf(rowId)) {
      if (cell.flying !== undefined) cell.flying.isGone = true;
      if (cell.draft === undefined && cell.failed === undefined) continue;
      isLoss = true;
      // Not checked any further: there is nothing to save it to.
      if (cell.draft?.checked) cell.draft = { ...cell.draft, message, checked: undefined };
      changed(rowId, cell.columnId);
    }
    if (isLoss) announce(message);
  };

  /** What is known of the rows. */
  const clearRows = (): void => {
    needsMove = false;
    for (const set of [held, outside, reading, doubted, tries, leaving, missing, newIds, ledger])
      set.clear();
  };
  /**
   * The adapter was replaced, or the grid was destroyed: no value here belongs to its rows. `isOther`:
   * the new adapter says that it has other data, so nothing goes along, not even into the list.
   */
  const forgetRows = (isOther = false): void => {
    const unsent = (cell: Cell<TRow>, layer: Layer): Lost => ({
      ...listedAs(`lost:${(lostId += 1)}`, cell, isSettled(layer) ? "unknown" : layer.phase),
      message: layer.message,
      textNow: (ctx) => textOf(cell, layer, ctx),
      value: layer.value,
      isUnsure: false,
    });
    park();
    generation += 1;
    let isLoss = false;
    for (const cell of cells.values()) {
      const { flying } = cell;
      const top = topOf(cell);
      if (flying !== undefined) {
        flying.orphan = unsent(cell, { ...flying, phase: "saving", message: undefined });
        flying.orphan.canDiscard = false; // its answer is still to come
        lost.set(flying.orphan.id, flying.orphan);
      }
      if (top && (cell.draft ?? cell.next ?? cell.failed) !== undefined) {
        const entry = unsent(cell, top);
        entry.isUnsure = cell.isUnsure || cell.out.size > 0;
        if (entry.phase === "saving") entry.phase = "draft"; // it waited, and is not sent any more
        lost.set(entry.id, entry);
        isLoss = true;
      }
      Object.assign(cell, NOTHING);
      cell.out.clear();
      changed(cell.rowId, cell.columnId);
    }
    clearRows();
    if (isOther) {
      // A dev server puts the value in place and defines no `process`: so not asked for first.
      try {
        if (process.env.NODE_ENV !== "production") {
          const count = [...lost.values()].filter(({ canDiscard }) => canDiscard).length;
          if (count > 0) console.warn(leftBehind(count));
        }
      } catch {
        // Neither a bundler nor Node: no warnings.
      }
      lost.clear();
      for (const each of controllers) elsewhere.add(each);
      notify();
    }
    if (isLoss) announce(say("editing.discarded"));
  };

  /** When the saves were sent that may have moved this row, or taken it out of the filter. */
  const sentOf = (rowId: string): readonly number[] =>
    [held.get(rowId), ...cellsOf(rowId).map(({ flying }) => flying?.sentAt)].filter(
      (at) => at !== undefined,
    );
  /** "hold" (OD-6): the server moves a saved row, or takes it out of the filter, and it stays where it is. */
  const stepOf = (patch: Step<TRow>, isExit: boolean): readonly LivePatch<TRow>[] => {
    const { rowId } = patch;
    const rows = isHolding() && !isDeferred() ? list() : undefined;
    const sentAt = sentOf(rowId);
    const isOwn = sentAt.length > 0 || isSaving(rowId);
    return rows?.step(patch, isOwn ? sentAt : undefined, isExit) ?? [patch];
  };
  /** The server's row does not match the filter, with what the user saved: it is not deleted. */
  const isExitOf = ({ rowId, row }: { readonly rowId: string; readonly row: TRow }): boolean => {
    const saved = { ...row, ...ledger.latest(rowId) } as Record<string, unknown>;
    for (const { flying, column } of cellsOf(rowId)) {
      const field = fieldOf(column);
      if (flying && field !== undefined) saved[field] = flying.value;
    }
    return sentOf(rowId).length > 0 && isHolding() && !isDeferred() && leavesFilter(saved as TRow);
  };
  /** Listens to the patches. They all go on to the grid, but for the steps above. */
  const hear = (patches: readonly LivePatch<TRow>[]): readonly LivePatch<TRow>[] => {
    const removed = new Set<string>();
    const hearOne = (patch: LivePatch<TRow>): readonly LivePatch<TRow>[] => {
      // What waits has to be known when the user edits the row later.
      if (isDeferred() && patch.kind !== "group-update") {
        ledger.follow(patch.rowId);
        isTrimmed = false;
      }
      const isLate = patch.kind === "row-insert" && !isAtRest();
      const before = isLate ? ledger.latest(patch.rowId) : undefined;
      // It costs nothing in a flat list that shows changes at once. In a grouped one it can have the groups
      // read again (ADR-0003), and where changes wait it would be counted.
      const isCostly = isGrouped() || isDeferred();
      const flight = isCostly ? echoed(patch) : undefined;
      const isEcho = isCostly && !hasFailedGroups() && ledger.isEcho(patch, flight?.field);
      if (isEcho && flight) flight.flying.isEchoed = true;
      let disputed = ledger.patch(patch, isEcho);
      if (patch.kind === "group-update") return [patch];
      if (patch.kind === "row-update") noteId(patch.rowId, patch.row);
      else if (patch.kind === "cell-update") {
        const known = api.getRow(patch.rowId);
        if (known) noteId(patch.rowId, { ...known, [patch.field]: patch.value });
      }
      // While a query loads core shows a row that went and came back as it was: read it.
      if (isLate && before !== undefined && ledger.isFollowed(patch.rowId)) {
        const isNews = ([field, value]: [string, unknown]): boolean =>
          !sameValue((before as Record<string, unknown>)[field], value);
        disputed = new Map(Object.entries(patch.row as object).filter(isNews));
      }
      const { rowId } = patch;
      if (patch.kind === "row-move") return stepOf(patch, false);
      // Of several in one batch the last one counts.
      const isExit = patch.kind === "row-delete" && isExitOf(patch);
      if (patch.kind === "row-delete") {
        if (!isExit) removed.add(rowId);
      } else {
        if (patch.kind === "row-insert") {
          removed.delete(rowId);
          leaving.delete(rowId);
          for (const { flying } of cellsOf(rowId)) {
            if (flying !== undefined) flying.isGone = false; // it is back
          }
        }
        dispute(rowId, disputed);
        const row = ledger.latest(rowId);
        if (outside.has(rowId) && row && !leavesFilter(row)) setOutside(rowId, undefined);
        if (open?.rowId === rowId) rowChanged();
      }
      if (isEcho) return [];
      return patch.kind === "row-insert" || patch.kind === "row-delete"
        ? stepOf(patch, isExit)
        : [patch];
    };
    const passed = patches.flatMap((patch) => {
      // A row that is edited or saved under its old id: what is said of the new one is about it.
      const old = isDeferred() ? undefined : list()?.oldId((patch as { rowId?: string }).rowId);
      const own = old === undefined ? patch : ({ ...patch, rowId: old } as LivePatch<TRow>);
      return hearOne(own).map((each) => (each === own ? patch : each));
    });
    // A delete that waits is not in the list yet: see `published`.
    for (const rowId of removed) {
      if (isDeferred() && isOnScreen(rowId)) leaving.add(rowId);
      else rowRemoved(rowId);
    }
    return isDeferred() ? passed.map((patch) => ledger.withSaved(patch)) : passed;
  };
  /** The save on its way that this patch can be the echo of: its answer hands the row over (A). */
  const echoed = (
    patch: LivePatch<TRow>,
  ): { readonly flying: Flight; readonly field: string } | undefined => {
    if (patch.kind !== "cell-update" && patch.kind !== "row-update") return undefined;
    const values = valuesOf(patch);
    for (const { flying, column, rules } of cellsOf(patch.rowId)) {
      const field = fieldOf(column);
      if (flying === undefined || field === undefined || !(field in values)) continue;
      // Another column that shows the field has no mark: it gets the value now.
      const isAlone = showing(patch.rowId, new Map([[field, undefined]])).length === 1;
      if (isAlone && rules.same(flying.value, values[field])) return { flying, field };
    }
    return undefined;
  };

  // ── What the user sees ──

  /** The cells with a mark of their own. */
  const marked = (): { readonly cell: Cell<TRow>; readonly top: Layer }[] =>
    [...cells.values()].flatMap((cell) => {
      const top = editorOn(cell) ? undefined : topOf(cell);
      return top ? [{ cell, top }] : [];
    });
  /** An entry of the list of what is not saved. */
  const listedAs = (
    id: string,
    { rowId, columnId, label }: Pick<HiddenEdit, "rowId" | "columnId" | "label">,
    phase: Layer["phase"],
    text = "",
  ): { -readonly [K in keyof HiddenEdit]: HiddenEdit[K] } => ({
    id,
    rowId,
    columnId,
    label,
    text,
    phase: phase as CellPhase,
    message: undefined,
    canDiscard: true,
  });
  const hiddenOf = (): HiddenEdit[] => {
    const hidden: HiddenEdit[] = [];
    if (open?.typed === true && !isShown(open.rowId, open.columnId)) {
      const { rowId, columnId, column, rules, row, draft } = open;
      const cell = { rowId, columnId, label: labelOf(column, row) };
      hidden.push(listedAs(keyOf(rowId, columnId), cell, "draft", rules.textOf(draft, context())));
    }
    for (const { cell, top } of marked()) {
      if (isSettled(top) || isShown(cell.rowId, cell.columnId)) continue;
      hidden.push({
        ...listedAs(cell.key, cell, top.phase, textOf(cell, top)),
        message: top.message,
        canDiscard: top.phase !== "saving" || (cell.draft ?? cell.next) !== undefined,
      });
    }
    for (const entry of lost.values()) hidden.push({ ...entry, text: entry.textNow(context()) });
    return hidden;
  };

  /** After every publication. */
  const published = (): void => {
    keepFocus();
    for (const rowId of isAtRest() ? outside.keys() : []) {
      const row = ledger.latest(rowId);
      if (!isShown(rowId) || (row && !leavesFilter(row))) setOutside(rowId, undefined);
    }
    if (!isTrimmed && api.getSnapshot().live?.stale !== true) {
      isTrimmed = true;
      ledger.trim((rowId) => open?.rowId === rowId || cellsOf(rowId).length > 0);
    }
    if (cells.size === 0 && open === undefined && lost.size === 0) return;
    for (const cell of cells.values()) settleCell(cell);
    if (!isAtRest()) return;
    for (const rowId of leaving) {
      if (isOnScreen(rowId)) continue;
      leaving.delete(rowId);
      rowRemoved(rowId);
    }
    forgetMissing();
    const hidden = hiddenOf();
    const keys = hidden.map(({ id, phase }) => id + phase).join();
    if (keys === hiddenKeys) return;
    const isMore = hidden.length > (view?.hidden.length ?? 0);
    hiddenKeys = keys;
    notify();
    if (isMore) {
      const count = hidden.length;
      announce(say("editing.hidden", { count }, count));
    }
  };

  const nextEditable = (
    from: { readonly rowId: string; readonly columnId: string },
    direction: 1 | -1,
  ): { rowId: string; columnId: string } | undefined => {
    const columns = visibleIds();
    const rows = internalOf(api)._displayRows();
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
    if (phase === "draft") return say("editing.draft");
    return phase === "saving" ? say("editing.saving") : say("editing.unknown");
  };

  const buildView = (): CellEditView<TRow> => {
    const marks = marked().map(({ cell, top }): CellMark => {
      const { rowId, columnId } = cell;
      const { phase, message } = top;
      const text = textOf(cell, top);
      const state = phaseText(phase, message);
      return {
        rowId,
        columnId,
        phase,
        text,
        message: phase === "saving" ? undefined : state,
        label: state === undefined ? text : `${text}, ${state}`,
      };
    });
    const hidden = hiddenOf().map((edit) => ({
      ...edit,
      message: phaseText(edit.phase, edit.message),
    }));
    if (open === undefined) return { editor: undefined, marks, hidden };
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
      value: start instanceof LocalText ? start.text : start,
      trigger,
      label: labelOf(column, row),
      error,
      hint,
      checking,
    };
    return { editor, marks, hidden };
  };

  const inside: Inside<TRow> = {
    lost,
    controllers,
    notify,
    verify,
    orphaned,
    moveTo(next, isLate) {
      detach?.();
      const doubts = [...cells.values()].flatMap(({ rowId, columnId, label, doubt: each }) =>
        isLate && each ? [{ rowId, columnId, label, value: each.value }] : [],
      );
      forgetRows();
      heir = next._inside!;
      for (const [id, entry] of lost) heir.lost.set(id, entry);
      for (const each of controllers) heir.controllers.add(each); // `destroy` aborts them
      lost.clear();
      doubts.forEach(heir.verify);
      heir.notify();
    },
  };
  const session: EditSession<TRow> = {
    mode: "cell",
    _inside: inside,
    get editTriggers() {
      return given().editTriggers ?? [];
    },
    attach() {
      if (detach !== undefined) return detach;
      const attached = seams.attachEditController(controller);
      if (!attached.ok) throw new Error(attached.error.message);
      seams.setRowLockedPredicate(isRowLocked);
      const offRows = list()?.own({
        isBusy,
        *saving() {
          if (channel.isLive() || !isHolding()) return;
          for (const cell of cells.values()) {
            if (cell.flying !== undefined) yield saveOf(cell);
          }
        },
        viewport: () => api.getSnapshot().viewport,
        loads(isNeeded) {
          for (const rowId of held.keys()) if (isNeeded && !isBusy(rowId)) held.delete(rowId);
        },
        now: ledger.tick,
        leaving: watchFocus,
        left: () => published(),
      });
      const offTap = channel.tap({
        filter: hear,
        reading() {
          const startedAt = ledger.tick();
          const from = generation;
          return (rows) => {
            if (from !== generation) return;
            for (const row of rows) {
              const rowId = api.getRowId(row);
              if (ledger.isFollowed(rowId)) rowRead(rowId, row, startedAt);
            }
          };
        },
      });
      const offApi = api.subscribe(published);
      const offDiagnostics = api.diagnostics.subscribe((event) => {
        if (!("kind" in event)) {
          const { reason, phase } = event;
          const isRead =
            reason.kind === "invalidate"
              ? reason.source !== "row"
              : /^(query-changed|refresh|initial|apply-pending)$/.test(reason.kind);
          if (phase === "start" && isRead) {
            held.clear(); // the rows are read in the order of the server again
            needsMove = false;
          }
        } else if (event.kind === "started") {
          leaving.clear(); // the list is read again; nobody told whether the row came back meanwhile
          queueMicrotask(resume);
        } else if (event.kind === "adapter-swapped") {
          const { from, to } = event;
          forgetRows(from !== undefined && to !== undefined && from !== to);
        } else if (event.kind === "destroyed") forgetRows();
      });
      for (const { rowId, columnId } of cells.values()) sync(rowId, columnId);
      const off = (): void => {
        if (detach !== off) return;
        park();
        offRows?.(); // nobody hears where they are from here on
        detach = undefined;
        // From here on nobody hears what else is said about their rows.
        for (const { flying } of cells.values()) if (flying !== undefined) flying.isUnsure = true;
        offTap();
        offApi();
        offDiagnostics();
        attached.value();
      };
      detach = off;
      if (channel.isConnected()) resume();
      return off;
    },
    getEditing() {
      const found: ReturnType<EditSession<TRow>["getEditing"]>[number][] = [];
      const add = (
        { rowId, columnId }: Pick<CellMark, "rowId" | "columnId">,
        phase: Layer["phase"] | "editing",
        error: string | undefined,
      ): void =>
        void found.push({
          rowId,
          columnId,
          phase: phase as CellPhase,
          ...(error ? { error } : {}),
        });
      if (open) add(open, "editing", open.error);
      for (const { cell, top } of marked()) if (!isSettled(top)) add(cell, top.phase, top.message);
      for (const entry of lost.values()) add(entry, entry.phase, entry.message);
      return found;
    },
    isDirty(rowId) {
      if (open?.rowId === rowId && open.typed) return true;
      return session.getEditing().some((cell) => cell.rowId === rowId && cell.phase !== "editing");
    },
    beginEdit(rowId, { columnId } = {}) {
      if (columnId !== undefined) return seams.startEdit(rowId, columnId);
      const first = visibleIds().find((id) => seams.canEdit(rowId, id));
      return first === undefined
        ? err(gridError("validation", `No editable cell in row ${rowId}.`))
        : seams.startEdit(rowId, first);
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
      moveRows();
    },
    park: () => park(),
    discard(rowId, columnId) {
      const cell = cells.get(keyOf(rowId, columnId));
      if (cell === undefined) return false;
      const { draft, next, failed, out } = cell;
      // C: the user decides not to wait any longer, for a request that was given up or for a read.
      const isWaiting = cell.doubt !== undefined && cell.flying === undefined;
      if ((draft ?? next ?? failed) === undefined && !isWaiting) return false;
      const isDropped = (draft ?? next ?? failed) !== undefined;
      announce(say(isDropped ? "editing.discarded" : "editing.unknown"));
      if (draft !== undefined) cell.draft = undefined;
      else if (next !== undefined) {
        cell.next = undefined;
        startFrom(cell, next, next);
      } else if (failed !== undefined) {
        cell.failed = undefined;
        if (cell.isUnsure || out.size > 0) cell.doubt ??= { value: shownIn(cell), isOwn: false };
      } else {
        out.clear();
        reading.delete(rowId);
        tries.delete(rowId);
      }
      changed(rowId, columnId);
      readAgain(rowId);
      return true;
    },
    dismiss(id) {
      const entry = lost.get(id);
      if (entry !== undefined) {
        if (!entry.canDiscard) return;
        lost.delete(id);
        notify();
        if (entry.isUnsure) verify(entry);
        return;
      }
      if (open !== undefined && keyOf(open.rowId, open.columnId) === id) {
        session.cancel(); // only what was typed: what is under it is another entry
        return;
      }
      const cell = cells.get(id);
      if (cell === undefined) return;
      if (topOf(cell)?.phase !== "unknown") session.discard(cell.rowId, cell.columnId);
      else {
        // Checking, and perhaps nobody answers: the row is not on screen, and is read when it is.
        cell.out.clear();
        endDoubt(cell);
      }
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
    setText(text) {
      if (open !== undefined) session.setDraft(new LocalText(text, open.locale));
    },
    getDraft: () => (open?.draft instanceof LocalText ? open.draft.text : open?.draft),
    getMarkedText(rowId, columnId) {
      const cell = cells.get(keyOf(rowId, columnId));
      const top = cell && topOf(cell);
      return top && textOf(cell, top);
    },
    getView() {
      const { locale } = context();
      if (view === undefined || viewLocale !== locale) view = buildView();
      viewLocale = locale;
      return view;
    },
    subscribe: views.add,
    onEvent: events.add,
    destroy() {
      detach?.();
      // No answer is heard from here on.
      for (const cell of cells.values()) if (cell.flying) passEcho(cell, cell.flying);
      generation += 1;
      for (const each of controllers) each.abort();
      controllers.clear();
      for (const cell of cells.values()) cell.release();
      cells.clear();
      lost.clear();
      clearRows();
      view = undefined;
    },
  };
  return session;
};
