/**
 * Row mode: edit a row of a form as a whole. The source has the values, the errors and the rules; the session
 * has the open rows, each with the row from before and the text as it was typed. Headless: `RowEditing` of
 * `@bmesh/editing/react` draws what `getView`, `getRow` and `getCell` say.
 *
 * Each key goes to the source. A check is remembered by the row that it is about: a row is another object after
 * a change, so an answer counts if the source still has that very object, and the user has not typed, cancelled
 * or asked again. Nothing is counted or locked while a check runs. An answer moves the focus only when the user
 * has done nothing since the question.
 */
import {
  editSeamsOf,
  err,
  gridError,
  ok,
  type AdapterResult,
  type GridApi,
  type NormalizedColumn,
} from "@bmesh/core";
import {
  cellEditorOf,
  columnIn,
  contextOf,
  fieldOf,
  headerOf,
  LocalText,
  sameValue,
  type CellEditor,
  type CellEditorSpec,
} from "../cell/cell-values";
import type { DraftCell, DraftColumn, PasteOutcome } from "../draft/draft-session";
import { rowMessage } from "../messages";
import { parsePasteGrid } from "../paste";
import type { PasteColumn } from "../types";
import { isEditableIn } from "./column-errors";
import type { RowSource } from "./row-source";

export type CommitOutcome =
  | { readonly status: "committed" }
  /** The row stays open. `columnId`: the first field with an error. */
  | { readonly status: "invalid"; readonly columnId: string | undefined }
  /** The same values are being checked already. */
  | { readonly status: "busy" }
  /** Changed or closed while the source was checking it. */
  | { readonly status: "superseded" }
  /** The check ended with an exception; the row stays open and says so. */
  | { readonly status: "failed" }
  /** The row was not open. */
  | { readonly status: "closed" };

export interface RowView<TRow = unknown> {
  /** Open rows, in the order of the source. */
  readonly openIds: readonly string[];
  /** The same array until the layout, the language or the editors change. */
  readonly columns: readonly DraftColumn<TRow>[];
  /** An error of the whole form. */
  readonly formError: string | undefined;
}

export interface RowState {
  /** From 1, in the order of the source. */
  readonly number: number;
  readonly isChecking: boolean;
  /** What is wrong with the row and no field of it shows. */
  readonly message: string | undefined;
}

export type RowSessionEvent =
  /** For a polite live region. `isNotice`: a paste left something out, which has to be seen as well. */
  | { readonly kind: "announce"; readonly message: string; readonly isNotice?: boolean }
  /** The keyboard belongs in this field. */
  | { readonly kind: "focus-field"; readonly rowId: string; readonly columnId: string }
  /** The row closed: the keyboard belongs on its cell. */
  | { readonly kind: "closed"; readonly rowId: string; readonly columnId: string | undefined };

export interface CreateRowSessionOptions<TRow> {
  readonly api: GridApi<TRow>;
  readonly rows: RowSource<TRow>;
  /** Per column id; a column without an entry is edited by its type. */
  readonly editors?: Readonly<Record<string, CellEditorSpec<TRow>>>;
  /** What `addRow` and a paste put into the form. Without it no row can be added. */
  readonly newRow?: () => TRow;
  /** `validateAll` opens the rows with errors. Default true. */
  readonly reopenInvalid?: boolean;
  /** Nothing of a locked row can be edited. */
  readonly isRowLocked?: (row: TRow) => boolean;
}

export interface RowTarget {
  readonly rowId: string;
  readonly columnId: string;
}

export interface RowSession<TRow> {
  readonly source: RowSource<TRow>["source"];
  /** Connects it to the grid; returns the detach. `RowEditing` does this. */
  attach(): () => void;
  /** Focuses the first field that can be edited, or that of `columnId`; not with `focus: false`. */
  openRow(
    rowId: string,
    options?: { readonly columnId?: string | undefined; readonly focus?: boolean },
  ): AdapterResult<void>;
  /** Checks the row, and closes it when it is valid. */
  commitRow(rowId: string, columnId?: string): Promise<CommitOutcome>;
  /** Puts the row back as it was when it was opened, or takes it out when it was only just added. */
  cancelRow(rowId: string, columnId?: string): void;
  /**
   * Checks the whole form. True: it is valid and still the one that was checked, and every row is closed.
   * Otherwise the rows with errors open, with the focus on the first.
   */
  validateAll(): Promise<boolean>;
  /** Opens the rows that have errors now and focuses the first; for a form that was checked by itself. */
  reopenInvalid(): readonly string[];
  /** Adds a row (`newRow` with `seed` over it), at the end or at `index`, and opens it. */
  addRow(seed?: Partial<TRow>, index?: number): AdapterResult<string>;
  duplicateRow(rowId: string): AdapterResult<string>;
  removeRow(rowId: string): AdapterResult<void>;
  canAdd(): boolean;
  canRemove(): boolean;
  /**
   * Spreads the text of a sheet from this cell over the columns to its right and the rows below, and adds rows
   * for the rest. Without a target it adds rows only. `copied`: it is the copy of a grid,
   * `isCopiedCells(event.clipboardData)`, or comes from `csvToPaste`.
   */
  paste(
    target: Partial<RowTarget>,
    text: string,
    options?: { readonly copied?: boolean },
  ): PasteOutcome;
  /** The field before (-1) or after (1) this one, in the open rows. */
  next(rowId: string, columnId: string, step: 1 | -1): RowTarget | undefined;
  focusField(rowId: string, columnId?: string): void;
  /** Typed text, read in the locale of the grid. False when the field cannot be changed. */
  setText(rowId: string, columnId: string, text: string): boolean;
  /** A value, from a custom editor or a list. */
  setValue(rowId: string, columnId: string, value: unknown): boolean;
  isOpen(rowId: string): boolean;
  getView(): RowView<TRow>;
  /** The same object until it changes. */
  getRow(rowId: string): RowState;
  /** The same object until the field changes. */
  getCell(rowId: string, columnId: string): DraftCell;
  /** Rows that open or close, the columns, and the error of the form; never typed text. */
  subscribe(listener: () => void): () => void;
  subscribeRow(rowId: string, listener: () => void): () => void;
  subscribeCell(rowId: string, columnId: string, listener: () => void): () => void;
  onEvent(listener: (event: RowSessionEvent) => void): () => void;
  /** @internal The user went elsewhere: an answer that comes now does not take the focus. */
  _acted(): void;
}

interface OpenRow<TRow> {
  readonly snapshot: TRow;
  /** `getBase` of the source then: another one means that the row was replaced since. */
  readonly base: TRow | undefined;
  /** Added and never committed. */
  readonly isNew: boolean;
  /** By field: what was typed, and the value that it gave. */
  readonly texts: Map<string, { readonly typed: LocalText; readonly written: unknown }>;
  /** What the columns refuse is shown once the row was checked. */
  isTried: boolean;
  /** The check that is running, and the row that it is about. */
  checking: { readonly row: TRow } | undefined;
  /** The row whose check ended with an exception. */
  failed: TRow | undefined;
}

const NOTHING: PasteOutcome = {
  rows: 0,
  truncated: false,
  droppedCells: 0,
  skippedColumns: [],
  errors: [],
};
const NO_ERRORS: Readonly<Record<string, string>> = {};
const sameShape = <T extends object>(a: T | undefined, b: T): a is T =>
  a !== undefined && (Object.keys(b) as (keyof T)[]).every((key) => Object.is(a[key], b[key]));
const listen = <T>(set: Set<T>, listener: T): (() => void) => {
  set.add(listener);
  return () => void set.delete(listener);
};

export const createRowSession = <TRow extends object>(
  options: CreateRowSessionOptions<TRow>,
): RowSession<TRow> => {
  const { api, rows } = options;
  const { source } = rows;
  const seams = editSeamsOf(api);
  const open = new Map<string, OpenRow<TRow>>();
  const listeners = new Set<() => void>();
  const rowListeners = new Map<string, Set<() => void>>();
  const eventListeners = new Set<(event: RowSessionEvent) => void>();
  const knownCells = new Map<string, DraftCell>();
  const knownRows = new Map<string, RowState>();
  let view: RowView<TRow> | undefined;
  let detach: (() => void) | undefined;
  /** Counts what the user does: an answer moves the focus only when nothing came after the question. */
  let acts = 0;
  /** The newest submit; an older one can no longer say "valid". */
  let submit: object | undefined;
  /** The check of the whole form ended with an exception. */
  let failure: string | undefined;
  let ids = source.getRowIds();

  const context = () => contextOf(api);
  const text = (
    key: Parameters<typeof rowMessage>[0],
    vars: Parameters<typeof rowMessage>[1] = {},
    count?: number,
  ): string => rowMessage(key, count === undefined ? vars : { count, ...vars }, context(), count);
  const emit = (event: RowSessionEvent): void => {
    for (const listener of Array.from(eventListeners)) listener(event);
  };
  const announce = (message: string, isNotice = false): void =>
    emit({ kind: "announce", message, ...(isNotice && { isNotice }) });
  const refuse = (message: string) => {
    announce(message);
    return err(gridError("validation", message));
  };

  // ── Who hears of what ──

  /** Rows that changed inside of a batch, which tells of them once. */
  let waiting: Set<string> | undefined;
  let isViewWaiting = false;
  const rowChanged = (rowId: string): void => {
    if (waiting) waiting.add(rowId);
    else for (const listener of Array.from(rowListeners.get(rowId) ?? [])) listener();
  };
  const viewChanged = (): void => {
    view = undefined;
    isViewWaiting = waiting !== undefined;
    if (!isViewWaiting) for (const listener of Array.from(listeners)) listener();
  };
  const batch = (run: () => void): void => {
    waiting = new Set();
    try {
      rows._batch(run);
    } finally {
      const changed = waiting;
      waiting = undefined;
      if (isViewWaiting) viewChanged();
      changed.forEach(rowChanged);
    }
  };

  // ── Columns ──

  /** What the columns and the texts were made with. */
  let looks: readonly unknown[] = [];
  let columns: readonly DraftColumn<TRow>[] = [];
  let rules = new Map<string, CellEditor<TRow> | undefined>();
  const look = (): void => {
    const { columnLayout, locale, messages } = api.getSnapshot();
    const next = [columnLayout, api.getNormalizedColumns(), options.editors, locale, messages];
    if (next.every((each, at) => each === looks[at]) && looks.length > 0) return;
    looks = next;
    rules = new Map(
      api
        .getNormalizedColumns()
        .map((column) => [
          column.id,
          column.kind !== "schema" ||
          (column.column.editable ?? false) === false ||
          fieldOf(column) === undefined
            ? undefined
            : cellEditorOf(column, options.editors?.[column.id], messages),
        ]),
    );
    const { visibleStart, visibleMain, visibleEnd } = columnLayout;
    const panes = { start: visibleStart, main: visibleMain, end: visibleEnd };
    columns = (["start", "main", "end"] as const).flatMap((pane) =>
      panes[pane].map((column): DraftColumn<TRow> => {
        const rule = rules.get(column.id);
        return {
          id: column.id,
          header: headerOf(column),
          pane,
          column,
          field: rule && fieldOf(column),
          kind: rule?.kind ?? "text",
          options: rule?.options ?? [],
          required: rule?.required === true,
          multiline: rule?.multiline === true,
        };
      }),
    );
  };
  const ruleOf = (column: NormalizedColumn<TRow>): CellEditor<TRow> | undefined => {
    look();
    return rules.get(column.id);
  };
  const isEditable = (column: NormalizedColumn<TRow>, row: TRow | undefined): boolean =>
    ruleOf(column) !== undefined &&
    isEditableIn(column, row) &&
    options.isRowLocked?.(row!) !== true;
  const getView = (): RowView<TRow> => {
    look();
    if (view?.columns !== columns) {
      view = {
        openIds: source.getRowIds().filter((id) => open.has(id)),
        formError: source.getRootError?.() ?? failure,
        columns,
      };
    }
    return view;
  };
  const fieldsOf = (rowId: string): readonly DraftColumn<TRow>[] => {
    const row = source.getRow(rowId);
    return getView().columns.filter(({ column }) => isEditable(column, row));
  };

  // ── What the user sees ──

  const valueOf = (rowId: string, field: string): unknown =>
    (source.getRow(rowId) as Record<string, unknown> | undefined)?.[field];
  const typedIn = (rowId: string, field: string): LocalText | undefined => {
    const entry = open.get(rowId)?.texts.get(field);
    // Whatever else wrote the value (a field that depends on another, a reset) wins over the text.
    return entry && Object.is(entry.written, valueOf(rowId, field)) ? entry.typed : undefined;
  };
  /** What the column says of the value. Asked again each time, so it is never about an older one. */
  const refusalOf = (rowId: string, column: NormalizedColumn<TRow>): string | undefined => {
    const row = source.getRow(rowId);
    const rule = ruleOf(column);
    const field = fieldOf(column);
    if (row === undefined || rule === undefined || field === undefined) return undefined;
    const typed = typedIn(rowId, field);
    // A field that is locked meanwhile has no rules any more, but text that is no value does not go out.
    const parsed = isEditable(column, row)
      ? rule.parse(typed ?? valueOf(rowId, field), row, context())
      : typed && rule.read(typed, context());
    return parsed?.ok === false ? parsed.message : undefined;
  };
  const isRefused = (rowId: string): boolean =>
    api.getNormalizedColumns().some((column) => refusalOf(rowId, column) !== undefined);
  const errorsOf = (rowId: string): Readonly<Record<string, string>> =>
    source.getRow(rowId) === undefined ? NO_ERRORS : source.getErrors(rowId);
  const errorOf = (rowId: string, column: NormalizedColumn<TRow>): string | undefined =>
    (open.get(rowId)?.isTried ? refusalOf(rowId, column) : undefined) ??
    errorsOf(rowId)[fieldOf(column) ?? ""];
  const getCell = (rowId: string, columnId: string): DraftCell => {
    const column = columnIn(api, columnId);
    const rule = column && ruleOf(column);
    const field = (column && fieldOf(column)) ?? "";
    const value = valueOf(rowId, field);
    const shown = typedIn(rowId, field) ?? value;
    const ctx = context();
    const next: DraftCell = {
      value,
      text: rule?.textOf(shown, ctx) ?? "",
      isBroken: rule?.read(shown, ctx).ok === false,
      error: column && errorOf(rowId, column),
      isLocked: column === undefined || !isEditable(column, source.getRow(rowId)),
    };
    const key = `${rowId}\u0000${columnId}`;
    const known = knownCells.get(key);
    if (sameShape(known, next)) return known;
    knownCells.set(key, next);
    return next;
  };
  const getRow = (rowId: string): RowState => {
    const state = open.get(rowId);
    const row = source.getRow(rowId);
    const shown = new Set(fieldsOf(rowId).map(({ field }) => field));
    const hidden = new Map(Object.entries(errorsOf(rowId)));
    const headers = new Map<string, string>();
    for (const column of api.getNormalizedColumns()) {
      const field = fieldOf(column);
      if (field === undefined || shown.has(field)) continue;
      headers.set(field, headerOf(column));
      const refusal = state?.isTried ? refusalOf(rowId, column) : undefined;
      if (refusal !== undefined) hidden.set(field, refusal);
    }
    const parts = [...hidden].flatMap(([field, message]) => {
      const header = headers.get(field);
      return shown.has(field) ? [] : [header === undefined ? message : `${header}: ${message}`];
    });
    if (state?.failed !== undefined && state.failed === row) {
      parts.push(text("editing.row.checkFailed"));
    }
    const next: RowState = {
      number: source.getRowIds().indexOf(rowId) + 1,
      isChecking: state?.checking !== undefined && state.checking.row === row,
      message: parts.length === 0 ? undefined : parts.join(". "),
    };
    const known = knownRows.get(rowId);
    if (sameShape(known, next)) return known;
    knownRows.set(rowId, next);
    return next;
  };

  const allChanged = (): void => {
    for (const id of Array.from(rowListeners.keys())) rowChanged(id);
  };
  const sourceChanged = (): void => {
    const now = source.getRowIds();
    const isMoved = now !== ids;
    failure = undefined;
    if (isMoved) {
      ids = now;
      const left = new Set(now);
      for (const id of Array.from(open.keys())) if (!left.has(id)) forget(id);
    }
    if (isMoved || view?.formError !== source.getRootError?.()) viewChanged();
    // Every row has another number, or the source cannot say which row changed: each compares its own.
    if (isMoved || source.subscribeRow === undefined) allChanged();
  };
  const apiChanged = (): void => {
    const before = looks;
    look();
    if (before === looks) return;
    viewChanged();
    allChanged();
  };

  // ── Open, commit, cancel ──

  /** One state for the row: the grid keeps it, and knows that it is being edited. */
  const mark = (rowId: string, isOpen: boolean): void =>
    seams.setCellEditState(rowId, "", isOpen ? { phase: "editing", token: 0 } : undefined);
  const forget = (rowId: string): void => {
    const state = open.get(rowId);
    if (state === undefined) return;
    state.checking = undefined;
    open.delete(rowId);
    knownRows.delete(rowId);
    for (const { id } of columns) knownCells.delete(`${rowId}\u0000${id}`);
    mark(rowId, false);
    rowChanged(rowId);
  };
  const close = (rowId: string): void => {
    forget(rowId);
    viewChanged();
  };
  const focusField = (rowId: string, columnId?: string): void => {
    const fields = fieldsOf(rowId);
    const to = fields.find(({ id }) => id === columnId) ?? fields[0];
    if (to !== undefined) emit({ kind: "focus-field", rowId, columnId: to.id });
  };
  const start = (rowId: string, isNew = false): OpenRow<TRow> => {
    let state = open.get(rowId);
    if (state !== undefined) return state;
    state = {
      snapshot: source.getRow(rowId),
      base: source.getBase?.(rowId),
      isNew,
      texts: new Map(),
      isTried: false,
      checking: undefined,
      failed: undefined,
    };
    open.set(rowId, state);
    mark(rowId, true);
    viewChanged();
    return state;
  };
  const firstError = (rowId: string): string | undefined =>
    fieldsOf(rowId).find(({ column }) => errorOf(rowId, column) !== undefined)?.id;

  const commitRow = async (rowId: string, columnId?: string): Promise<CommitOutcome> => {
    const state = open.get(rowId);
    if (state === undefined) return { status: "closed" };
    const row = source.getRow(rowId);
    if (state.checking?.row === row) return { status: "busy" };
    const asked = (acts += 1);
    const own = (state.checking = { row });
    state.isTried = true;
    state.failed = undefined;
    rowChanged(rowId);
    let isValid: boolean | undefined;
    try {
      const answer = source.validateRow(rowId);
      isValid = typeof answer === "boolean" ? answer : await answer;
    } catch {
      // Said below.
    }
    // Typed in, closed, checked again, or changed by the form since: the answer is about something else.
    if (state.checking !== own || source.getRow(rowId) !== row) {
      rowChanged(rowId);
      return { status: "superseded" };
    }
    state.checking = undefined;
    if (isValid === true && !isRefused(rowId)) {
      close(rowId);
      if (asked === acts) emit({ kind: "closed", rowId, columnId });
      return { status: "committed" };
    }
    if (isValid === undefined) state.failed = row;
    rowChanged(rowId);
    announce(getRow(rowId).message ?? text("editing.row.invalid", {}, 1));
    if (isValid === undefined) return { status: "failed" };
    const at = firstError(rowId);
    if (asked === acts) focusField(rowId, at ?? columnId);
    return { status: "invalid", columnId: at };
  };

  const near = (at: number): string | undefined => {
    const now = source.getRowIds();
    return now[Math.min(at, now.length - 1)];
  };
  const takeOut = (rowId: string, columnId?: string): void => {
    const at = source.getRowIds().indexOf(rowId);
    source.remove!(rowId);
    if (open.has(rowId)) close(rowId); // a session that is not attached did not hear of it
    const other = near(at);
    if (other !== undefined) emit({ kind: "closed", rowId: other, columnId });
  };
  const cancelRow = (rowId: string, columnId?: string): void => {
    const state = open.get(rowId);
    if (state === undefined) return;
    acts += 1;
    // A row that was replaced from outside, as by a reset with what the server has, goes back to that.
    const base = source.getBase?.(rowId);
    const isReplaced = base !== undefined && base !== state.base;
    if (state.isNew && !isReplaced && canRemove()) {
      takeOut(rowId, columnId);
      return;
    }
    source.restoreRow(rowId, isReplaced ? base : state.snapshot);
    close(rowId);
    emit({ kind: "closed", rowId, columnId });
  };

  /** An alert, until the form changes; an error of the form's own comes first. */
  const fail = (message: string): void => {
    failure = message;
    viewChanged();
  };
  const openInvalid = (takesFocus: boolean, opens = true): readonly string[] => {
    const wrong = source
      .getRowIds()
      .filter((id) => Object.keys(source.getErrors(id)).length > 0 || isRefused(id));
    const [first] = wrong;
    if (first === undefined) return wrong;
    announce(text("editing.row.invalid", {}, wrong.length));
    if (!opens) return wrong;
    for (const id of wrong) {
      start(id).isTried = true;
      rowChanged(id);
    }
    if (takesFocus) focusField(first, firstError(first));
    // Nothing in it can have the focus, so nothing leads the user there.
    const { number, message } = getRow(first);
    if (fieldsOf(first).length === 0 && message !== undefined) {
      fail(`${text("editing.row.label", { number })}: ${message}`);
    }
    return wrong;
  };
  const validateAll = async (): Promise<boolean> => {
    const asked = (acts += 1);
    const own = (submit = {});
    for (const [id, state] of open) {
      state.isTried = true;
      rowChanged(id);
    }
    const order = source.getRowIds();
    const before = order.map((id) => source.getRow(id));
    let isValid: boolean | undefined;
    try {
      isValid =
        source.validateAll === undefined
          ? (await Promise.all(order.map((id) => source.validateRow(id)))).every(Boolean)
          : await source.validateAll();
    } catch {
      // Said below.
    }
    const isSame =
      submit === own &&
      source.getRowIds() === order &&
      order.every((id, at) => source.getRow(id) === before[at]);
    if (!isSame) return false;
    if (isValid === undefined) {
      fail(text("editing.row.checkFailed"));
      return false;
    }
    if (isValid && !order.some(isRefused)) {
      for (const id of Array.from(open.keys())) forget(id);
      viewChanged();
      return true;
    }
    const wrong = openInvalid(asked === acts, options.reopenInvalid !== false);
    // The user pressed a button and nothing was sent: something has to say so.
    if (wrong.length === 0) fail(text("editing.row.refused"));
    return false;
  };

  // ── Rows ──

  const insert = source.insert !== undefined && options.newRow !== undefined;
  const limits = () => ({ min: source.limits?.min ?? 0, max: source.limits?.max ?? Infinity });
  const isFull = (): boolean => source.getRowIds().length >= limits().max;
  const canAdd = (): boolean => insert && !isFull();
  const canRemove = (): boolean =>
    source.remove !== undefined && source.getRowIds().length > limits().min;
  const added = (add: (() => string) | undefined): AdapterResult<string> => {
    acts += 1;
    if (add === undefined) return err(gridError("validation", "The form cannot add a row."));
    const rowId = isFull() ? "" : add();
    if (rowId === "") {
      const { max } = limits();
      return refuse(text("editing.row.max", { max }, max));
    }
    start(rowId, true);
    focusField(rowId);
    return ok(rowId);
  };

  const write = (rowId: string, columnId: string, run: (field: string) => void): boolean => {
    const column = columnIn(api, columnId);
    const state = open.get(rowId);
    if (column === undefined || state === undefined) return false;
    if (!isEditable(column, source.getRow(rowId))) return false;
    acts += 1;
    state.checking = undefined; // who types on does not wait for the answer
    state.failed = undefined;
    run(fieldOf(column)!);
    rowChanged(rowId);
    return true;
  };
  const setText = (rowId: string, columnId: string, typedText: string): boolean =>
    write(rowId, columnId, (field) => {
      const ctx = context();
      const typed = new LocalText(typedText, ctx.locale);
      const rule = rules.get(columnId)!;
      const read = rule.read(typed, ctx);
      // What is no value goes to the form as it was typed: its own rules refuse it as well. "1.50" is none for a
      // German user and would be one for the form: the question mark keeps it from that.
      const isValueThere = !read.ok && rule.read(typedText, ctx).ok;
      const written = read.ok ? read.value : isValueThere ? `?${typedText}` : typedText;
      open.get(rowId)!.texts.set(field, { typed, written });
      source.setField(rowId, field, written);
    });
  const setValue = (rowId: string, columnId: string, value: unknown): boolean =>
    write(rowId, columnId, (field) => {
      open.get(rowId)!.texts.delete(field);
      source.setField(rowId, field, value);
    });

  const paste: RowSession<TRow>["paste"] = (
    { rowId, columnId },
    pasted,
    { copied = false } = {},
  ) => {
    const now = source.getRowIds();
    const first = rowId === undefined ? now.length : now.indexOf(rowId);
    if (first < 0) return NOTHING;
    acts += 1;
    getView();
    const { locale, messages } = context();
    const result = parsePasteGrid(pasted, {
      columns: columns.map(
        ({ id, kind, field, options: choices }): PasteColumn => ({
          id,
          kind,
          creatable: field !== undefined,
          options: choices.map(({ label }) => label),
        }),
      ),
      startColumnId: columnId ?? columns.find(({ field }) => field !== undefined)?.id ?? "",
      locale,
      messages,
      copied,
      maxCellChars: Number.MAX_SAFE_INTEGER, // a text that is too long is told, not cut
    });
    const whole = result.errors.find((error) => error.row === null);
    if (whole !== undefined) {
      announce(whole.message, true);
      return { ...NOTHING, errors: [whole] };
    }
    const broken = new Map(
      result.errors.map((error) => [`${error.row}\u0000${error.columnId}`, error.value!]),
    );
    const targets = result.columnIds.map((id) => columns.find((each) => each.id === id)!);
    let done = 0;
    let refused = 0;
    batch(() => {
      for (const [at, cells] of result.rows.entries()) {
        let id = source.getRowIds()[first + at];
        if (id === undefined) {
          id = canAdd() ? source.insert!(first + at, options.newRow!()) : "";
          if (id === "") break;
          start(id, true); // so Escape takes it out again
        }
        const written = new Map<number, unknown>();
        // Twice: what the form fills in for one cell can go over another that was pasted before it.
        for (const isAgain of [false, true]) {
          for (const [index, value] of cells.entries()) {
            const { id: target, column, field, kind, options: choices } = targets[index]!;
            if (isAgain) {
              if (!written.has(index)) continue;
              if (sameValue(valueOf(id, field!), written.get(index))) continue;
            } else if (!isEditable(column, source.getRow(id))) {
              refused += 1;
              continue;
            }
            start(id);
            const wrong = broken.get(`${at}\u0000${target}`);
            if (wrong !== undefined) setText(id, target, wrong);
            else if (kind !== "select") setValue(id, target, value);
            else setValue(id, target, choices.find(({ label }) => label === value)?.value ?? null);
            written.set(index, valueOf(id, field!));
          }
        }
        done += 1;
      }
    });
    const truncated = result.truncated || done < result.rows.length;
    const { skippedColumns, droppedCells } = result;
    const parts = [text(truncated ? "editing.pasteTruncated" : "editing.pasted", {}, done)];
    if (droppedCells > 0) parts.push(text("editing.pasteDropped", {}, droppedCells));
    if (refused > 0) parts.push(text("editing.row.pasteRefused", {}, refused));
    if (skippedColumns.length > 0) {
      const names = skippedColumns.map((id) => columns.find((each) => each.id === id)!.header);
      parts.push(text("editing.pasteSkipped", { columns: names.join(", ") }));
    }
    const errors = result.errors.filter((error) => error.row! < done);
    if (errors.length > 0) parts.push(text("editing.pasteProblems", {}, errors.length));
    announce(parts.join(". "), truncated || parts.length > 1);
    return { rows: done, truncated, droppedCells: droppedCells + refused, skippedColumns, errors };
  };

  const subscribeRow = (rowId: string, listener: () => void): (() => void) => {
    let set = rowListeners.get(rowId);
    if (set === undefined) rowListeners.set(rowId, (set = new Set()));
    const own = (): void => listener();
    set.add(own);
    const off = source.subscribeRow?.(rowId, () => {
      if (waiting) waiting.add(rowId);
      else own();
    });
    return () => {
      off?.();
      set.delete(own);
      if (set.size === 0 && rowListeners.get(rowId) === set) rowListeners.delete(rowId);
    };
  };

  return {
    source,
    attach() {
      if (detach !== undefined) return detach;
      const attached = seams.attachEditController({
        canEdit: (rowId) => !open.has(rowId),
        activate(rowId, columnId) {
          acts += 1;
          start(rowId);
          focusField(rowId, columnId);
          return true;
        },
      });
      if (!attached.ok) throw new Error(attached.error.message);
      look();
      const stops = [source.subscribe(sourceChanged), api.subscribe(apiChanged), attached.value];
      for (const id of open.keys()) mark(id, true);
      sourceChanged();
      detach = () => {
        detach = undefined;
        // No answer counts any more.
        submit = undefined;
        for (const [id, state] of open) {
          state.checking = undefined;
          rowChanged(id);
        }
        for (const stop of stops) stop();
      };
      return detach;
    },
    openRow(rowId, { columnId, focus = true } = {}) {
      if (!source.getRowIds().includes(rowId)) {
        return err(gridError("validation", `There is no row "${rowId}".`));
      }
      acts += 1;
      start(rowId);
      if (focus) focusField(rowId, columnId);
      return ok(undefined);
    },
    commitRow,
    cancelRow,
    validateAll,
    reopenInvalid() {
      acts += 1;
      return openInvalid(true);
    },
    addRow: (seed, index = source.getRowIds().length) =>
      added(insert ? () => source.insert!(index, { ...options.newRow!(), ...seed }) : undefined),
    duplicateRow: (rowId) => added(source.duplicate && (() => source.duplicate!(rowId))),
    removeRow(rowId) {
      acts += 1;
      if (!source.getRowIds().includes(rowId) || !source.remove) {
        return err(gridError("validation", `Row "${rowId}" cannot be removed.`));
      }
      if (!canRemove()) {
        const { min } = limits();
        return refuse(text("editing.row.min", { min }, min));
      }
      takeOut(rowId);
      announce(text("editing.row.removed"));
      return ok(undefined);
    },
    canAdd,
    canRemove,
    paste,
    next(rowId, columnId, step) {
      const fields = fieldsOf(rowId);
      const to = fields[fields.findIndex(({ id }) => id === columnId) + step];
      if (to !== undefined) return { rowId, columnId: to.id };
      const { openIds } = getView();
      for (let at = openIds.indexOf(rowId) + step; openIds[at] !== undefined; at += step) {
        const field = fieldsOf(openIds[at]!).at(step === 1 ? 0 : -1);
        if (field !== undefined) return { rowId: openIds[at]!, columnId: field.id };
      }
      return undefined;
    },
    focusField,
    setText,
    setValue,
    isOpen: (rowId) => open.has(rowId),
    getView,
    getRow,
    getCell,
    subscribe: (listener) => listen(listeners, listener),
    subscribeRow,
    subscribeCell: (rowId, _columnId, listener) => subscribeRow(rowId, listener),
    onEvent: (listener) => listen(eventListeners, listener),
    _acted: () => void (acts += 1),
  };
};
