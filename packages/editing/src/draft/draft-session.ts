/**
 * Draft mode: create items in rows above the list, by typing or by pasting from a sheet, and save them
 * together (master plan §7.16, §8.12). Headless: `DraftBand` of `@bmesh/editing/react` draws what
 * `getView`, `getRow` and `getCell` say.
 *
 * The life of a create:
 *
 * 1. `idle`: drafts can be changed. `create()` checks every draft that is not empty; if one has an error
 *    nothing is sent.
 * 2. `sending`: the drafts of the request are locked, others are not. A second `create()` is `busy`.
 * 3. `answered`: a draft without an error of its own is created and leaves; its row goes to the grid. A
 *    draft with one stays, with its errors. When fewer rows come back than that, no draft leaves.
 * 4. `failed`: a refusal keeps every draft. After any other failure they may have been created all the same,
 *    and each says so.
 * 5. `given up`, after `createTimeout`: like a failure of the second kind. An answer that comes later still
 *    counts: what it created leaves, except a draft that was changed or sent again since.
 *
 * What was typed goes by an act of the user only, or because its item was created. Only `create()` sends
 * anything; the only other request is one `refresh()` when the created rows cannot be put on top.
 */
import {
  err,
  gridError,
  ok,
  type AdapterResult,
  type GridApi,
  type GridError,
  type NormalizedColumn,
} from "@bmesh/core";
import {
  columnIn,
  contextOf,
  headerOf,
  cellEditorOf,
  fieldOf,
  LocalText,
  type CellEditor,
  type CellEditorKind,
  type CellEditorOption,
  type CellEditorSpec,
  type TextContext,
} from "../cell/cell-values";
import { MAX_TIMEOUT, messageOf, REFUSALS, SAVE_TIMEOUT } from "../cell/cell-session";
import type { DraftStore, PasteApplyResult } from "../draft-store";
import { draftMessage } from "../messages";
import { DEFAULT_MAX_CELL_CHARS } from "../normalise";
import { parsePasteGrid } from "../paste";
import type { PasteColumn, PasteError } from "../types";
import {
  deskOf,
  type CreateFlight,
  type DraftHost,
  type FieldErrors,
  type TypedText,
} from "./draft-desk";
import { internalOf } from "../internal-api";

export interface CreateRequest<TRow> {
  /** The drafts to create, in the order of the band. */
  readonly drafts: readonly {
    readonly id: string;
    readonly row: TRow;
    /**
     * Stays the same as long as the draft exists, also when it is sent again: a server that remembers it
     * does not create an item twice after an answer that got lost.
     */
    readonly key: string;
  }[];
  /** Aborted by `session.destroy()` only. */
  readonly signal: AbortSignal;
}

export interface CreateResult<TRow> {
  /**
   * The created items as the server has them, in the order of the drafts. As many as there are drafts
   * without an error; a row that comes twice is one.
   */
  readonly created: readonly TRow[];
  /** Every draft that was not created; `field` is a field of the row or a column id. */
  readonly errors: readonly {
    readonly draftId: string;
    readonly field?: string;
    readonly message: string;
  }[];
}

/**
 * Creates the items. Reject with a `GridError` of kind "validation", "forbidden", "auth" or "not-found"
 * when the server created none; after any other error they may have been created all the same.
 */
export type OnCreate<TRow> = (request: CreateRequest<TRow>) => Promise<CreateResult<TRow>>;

export type CreateOutcome =
  /** There are only empty drafts. */
  | { readonly status: "empty" }
  /** A create is running already. */
  | { readonly status: "busy" }
  /** Nothing was sent. `columnId` is undefined for an error that belongs to no column. */
  | {
      readonly status: "invalid";
      readonly invalidCount: number;
      readonly firstInvalid: { readonly rowId: string; readonly columnId: string | undefined };
    }
  /** `hiddenByQuery`: how many of them the search and the filters hide; undefined when nobody can say. */
  | {
      readonly status: "created";
      readonly createdIds: readonly string[];
      readonly hiddenByQuery: number | undefined;
    }
  /** `failed` drafts are still there, with their errors. */
  | {
      readonly status: "partial";
      readonly createdIds: readonly string[];
      readonly failed: number;
      readonly hiddenByQuery: number | undefined;
    }
  /** Every draft is still there. */
  | { readonly status: "error"; readonly error: GridError };

export interface PasteOutcome {
  /** Pasted rows that were written. */
  readonly rows: number;
  /** There were more rows than one paste may have, or than drafts may exist: the rest was dropped. */
  readonly truncated: boolean;
  /** Cells to the right of the last column, dropped. */
  readonly droppedCells: number;
  /** Columns in between that cannot be filled in. */
  readonly skippedColumns: readonly string[];
  /** Cells whose text is not a valid value: each keeps it, with an error. */
  readonly errors: readonly PasteError[];
}

/** A column of the band, in display order. */
export interface DraftColumn<TRow = unknown> {
  readonly id: string;
  readonly header: string;
  readonly pane: "start" | "main" | "end";
  readonly column: NormalizedColumn<TRow>;
  /** Undefined for a column that cannot be filled in. */
  readonly field: string | undefined;
  readonly kind: CellEditorKind;
  readonly options: readonly CellEditorOption[];
  readonly required: boolean;
  readonly multiline: boolean;
}

export interface DraftView<TRow = unknown> {
  readonly draftIds: readonly string[];
  readonly columns: readonly DraftColumn<TRow>[];
  /** Columns that the view hides and that show now, because an item needs a value there. */
  readonly forcedColumns: readonly string[];
  readonly isCreating: boolean;
}

export interface DraftRow {
  /** From 1, in the order of the band. */
  readonly number: number;
  /** It is being created and cannot be changed. */
  readonly isLocked: boolean;
  /** What is wrong with the item as a whole, or with a value that has no column on display. */
  readonly message: string | undefined;
}

export interface DraftCell {
  /** What the field shows: the text as it was typed, or the value in the locale of the grid. */
  readonly text: string;
  readonly value: unknown;
  /** The text is not a value yet. */
  readonly isBroken: boolean;
  readonly error: string | undefined;
  readonly isLocked: boolean;
}

export type DraftSessionEvent<TRow = unknown> =
  /** For a polite live region. `isNotice`: a paste left something out, which has to be seen as well. */
  | { readonly kind: "announce"; readonly message: string; readonly isNotice?: boolean }
  /** The keyboard belongs in this field; without a column in the first one of the draft. */
  | { readonly kind: "focus-draft"; readonly draftId: string; readonly columnId?: string }
  /** Items were created. `isLate`: by a request that `create()` had given up. */
  | {
      readonly kind: "created";
      readonly rows: readonly TRow[];
      /** The drafts that left because of it. */
      readonly draftIds: readonly string[];
      readonly isLate: boolean;
    };

export interface CreateDraftSessionOptions<TRow> {
  readonly api: GridApi<TRow>;
  /** Has the drafts. Make it outside of the grid: it outlives the grid and the session. */
  readonly source: DraftStore<TRow>;
  readonly onCreate: OnCreate<TRow>;
  /** Per column id; a column without an entry is edited by its type. */
  readonly editors?: Readonly<Record<string, CellEditorSpec<TRow>>>;
  /** Asked by `discard()` when a draft is not empty. Default: discards without asking. */
  readonly confirmDiscard?: (draftIds: readonly string[]) => boolean | Promise<boolean>;
  /**
   * After this many milliseconds without an answer a create is given up; the items may have been created
   * all the same. Default 30,000; 0 or `Infinity` waits forever.
   */
  readonly createTimeout?: number;
}

export interface DraftSession<TRow> {
  readonly mode: "draft";
  readonly source: DraftStore<TRow>;
  /** Shows the drafts in the grid; returns the detach. `DraftBand` does this. */
  attach(): () => void;
  /** Adds a draft at the end and puts the keyboard there. An error at the limit of the store. */
  addDraft(seed?: Partial<TRow>, options?: { readonly focus?: boolean }): AdapterResult<string>;
  /** Adds a copy below it, also of text that is not a value yet. */
  duplicateDraft(draftId: string): AdapterResult<string>;
  /** False for one that is being created. */
  removeDraft(draftId: string): boolean;
  /** Checks the drafts that are not empty and sends them together. */
  create(): Promise<CreateOutcome>;
  /**
   * Spreads the text of a sheet from this field over the columns to its right and the drafts below, and adds
   * drafts for the rest. `copied`: it is the copy of a grid, `isCopiedCells(event.clipboardData)`.
   */
  paste(
    target: { readonly rowId: string; readonly columnId: string },
    text: string,
    options?: { readonly copied?: boolean },
  ): PasteOutcome;
  /** Removes all drafts, after `confirmDiscard`. False when it said no, or while some are being created. */
  discard(): Promise<boolean>;
  /** Typed text, read in the locale of the grid. False when the field cannot be changed. */
  setText(draftId: string, columnId: string, text: string): boolean;
  /** A value, from a custom editor or a list. */
  setValue(draftId: string, columnId: string, value: unknown): boolean;
  /** What a field holds now; the returned function puts it back, and says whether that changed it. */
  remember(draftId: string, columnId: string): () => boolean;
  isEmpty(draftId: string): boolean;
  getView(): DraftView<TRow>;
  getRow(draftId: string): DraftRow;
  /** The same object until the field changes. */
  getCell(draftId: string, columnId: string): DraftCell;
  /** Only when drafts come or go, or the columns change; never for typed text. */
  subscribe(listener: () => void): () => void;
  subscribeRow(draftId: string, listener: () => void): () => void;
  subscribeCell(draftId: string, columnId: string, listener: () => void): () => void;
  onEvent(listener: (event: DraftSessionEvent<TRow>) => void): () => void;
  /** Detaches, and aborts the signal of a create on its way. The drafts stay in the store. */
  destroy(): void;
}

/** The class of a row that was just created, while it is on top. */
export const CREATED_CLASS = "bmesh-row-created";
/** The hint about hidden items is not worth a longer wait. */
const HIDDEN_TIMEOUT = 5_000;
/** How long live changes are kept for a create that nobody answers. They cost memory. */
const WAIT_FOR_ANSWER = 10 * 60_000;
const NO_ERRORS: FieldErrors = {};
const NOBODY: ReadonlySet<string> = new Set();
const NOTHING_PASTED: PasteOutcome = {
  rows: 0,
  truncated: false,
  droppedCells: 0,
  skippedColumns: [],
  errors: [],
};
const NO_CELL: DraftCell = {
  text: "",
  value: undefined,
  isBroken: false,
  error: undefined,
  isLocked: false,
};

const marks = new WeakMap<object, { mark: object }>();
/** Stands for the adapter that a grid has now; heard for as long as the grid lives. */
const adapterOf = <TRow>(api: GridApi<TRow>): object => {
  let known = marks.get(api);
  if (known === undefined) {
    const own = { mark: {} };
    marks.set(api, (known = own));
    api.diagnostics.subscribe((event) => {
      if ("kind" in event && event.kind === "adapter-swapped") own.mark = {};
    });
  }
  return known.mark;
};

let keys = 0;
const newKey = (): string =>
  globalThis.crypto?.randomUUID?.() ??
  `${Date.now().toString(36)}-${(keys += 1).toString(36)}-${Math.random().toString(36).slice(2)}`;

const sameShape = <T extends object>(a: T | undefined, b: T): a is T =>
  a !== undefined && (Object.keys(b) as (keyof T)[]).every((key) => Object.is(a[key], b[key]));

export const createDraftSession = <TRow>(
  options: CreateDraftSessionOptions<TRow>,
): DraftSession<TRow> => {
  const { api, source } = options;
  const inner = internalOf(api);
  const desk = deskOf(source);
  adapterOf(api);
  const listeners = new Set<() => void>();
  const eventListeners = new Set<(event: DraftSessionEvent<TRow>) => void>();
  /** A field of a draft by its column, or the draft as a whole. */
  type Part = string | undefined;
  /** What was read last, by draft: the same object until it changes. */
  const known = new Map<string, Map<Part, DraftCell | DraftRow>>();
  interface Spot {
    readonly listeners: Set<() => void>;
    told: DraftCell | DraftRow;
  }
  /** The drafts that are listened to, here and in the store: the app may write into it as well. */
  const watched = new Map<
    string,
    { readonly spots: Map<Part, Spot>; readonly unwatch: () => void }
  >();
  /**
   * The drafts that an act of this session changes now. They are told once, when the store and the desk both
   * have what is new: one act is one message.
   */
  let writing: ReadonlySet<string> = NOBODY;
  let view: DraftView<TRow> | undefined;
  let detach: (() => void) | undefined;
  let isDestroyed = false;
  /** Created rows that only a refresh can show, and the grid did not run. */
  let needsRefresh = false;
  /** Rows with the highlight. */
  let marked: readonly string[] = [];

  const context = (): TextContext => contextOf(api);
  const text = (
    key: Parameters<typeof draftMessage>[0],
    vars: Parameters<typeof draftMessage>[1] = {},
    count?: number,
  ): string => draftMessage(key, count === undefined ? vars : { count, ...vars }, context(), count);
  const emit = (event: DraftSessionEvent<TRow>): void => {
    for (const listener of Array.from(eventListeners)) {
      try {
        listener(event);
      } catch (error) {
        // A listener of the app must not cost the user their drafts, nor hide its own error.
        queueMicrotask(() => {
          throw error;
        });
      }
    }
  };
  const announce = (message: string, isNotice = false): void =>
    emit({ kind: "announce", message, ...(isNotice && { isNotice }) });

  // ── Columns ──

  interface Editable {
    readonly field: string;
    readonly rules: CellEditor<TRow>;
  }
  let editables = new Map<string, Editable | undefined>();
  let editablesOf: readonly unknown[] = [];
  /** How a column is filled in; undefined when it cannot be. */
  const editableOf = (column: NormalizedColumn<TRow>): Editable | undefined => {
    const all = api.getNormalizedColumns();
    const { messages } = api.getSnapshot();
    const { editors } = options;
    // Asked for each field of a paste: compared without making anything.
    const [ofColumns, ofEditors, ofMessages] = editablesOf;
    if (all !== ofColumns || editors !== ofEditors || messages !== ofMessages) {
      editablesOf = [all, editors, messages];
      editables = new Map();
    }
    if (editables.has(column.id)) return editables.get(column.id);
    const field = fieldOf(column);
    const creatable = column.kind === "schema" ? column.column.creatable : false;
    let editable: Editable | undefined;
    if (field !== undefined && creatable !== false && creatable?.fixedBy === undefined) {
      const spec = editors?.[column.id];
      const required = creatable?.required === true || spec?.required === true;
      const rules = cellEditorOf(column, { ...spec, required }, messages);
      if (rules !== undefined) editable = { field, rules };
    }
    editables.set(column.id, editable);
    return editable;
  };
  const columnOf = (columnId: string) => columnIn(api, columnId);
  const editableAt = (columnId: string): Editable | undefined => {
    const column = columnOf(columnId);
    return column && editableOf(column);
  };
  const requiredIds = (): string[] =>
    api
      .getNormalizedColumns()
      .filter((column) => editableOf(column)?.rules.required)
      .map(({ id }) => id);
  const isLocked = (draftId: string): boolean => desk.flight?.rows.has(draftId) === true;

  // ── What the user sees ──

  const typedIn = (draftId: string, field: string): TypedText | undefined => {
    const entry = desk.texts.get(draftId)?.get(field);
    const value = (source.get(draftId) as Record<string, unknown> | undefined)?.[field];
    // Whatever else wrote the value (a dependency, a paste, the app) wins over the old text.
    return entry && Object.is(entry.written, value) ? entry : undefined;
  };
  const errorOf = (draftId: string, field: string): string | undefined =>
    desk.checked.get(draftId)?.[field] ??
    desk.refused.get(draftId)?.[field] ??
    source.getErrors(draftId)[field];

  const readCell = (draftId: string, columnId: string): DraftCell => {
    const column = columnOf(columnId);
    const row = source.get(draftId);
    if (column === undefined || row === undefined) return NO_CELL;
    const ctx = context();
    const editable = editableOf(column);
    if (editable === undefined) {
      const field = fieldOf(column);
      const value = field === undefined ? undefined : (row as Record<string, unknown>)[field];
      return { ...NO_CELL, value, text: value == null ? "" : String(value) };
    }
    const { field, rules } = editable;
    const value = (row as Record<string, unknown>)[field];
    const entry = typedIn(draftId, field);
    return {
      value,
      text: entry ? rules.textOf(entry.typed, ctx) : rules.seed(value, ctx),
      isBroken: entry?.isBroken === true,
      error: errorOf(draftId, field),
      isLocked: isLocked(draftId),
    };
  };
  const keep = <T extends DraftCell | DraftRow>(draftId: string, part: Part, next: T): T => {
    let parts = known.get(draftId);
    if (parts === undefined) known.set(draftId, (parts = new Map()));
    const last = parts.get(part) as T | undefined;
    if (sameShape(last, next)) return last;
    parts.set(part, next);
    return next;
  };
  const getCell = (draftId: string, columnId: string): DraftCell =>
    keep(draftId, columnId, readCell(draftId, columnId));

  const readView = (): DraftView<TRow> => {
    const draftIds = source.getRowIds();
    const { visibleStart, visibleMain, visibleEnd } = api.getSnapshot().columnLayout;
    const columns = (
      [
        ["start", visibleStart],
        ["main", visibleMain],
        ["end", visibleEnd],
      ] as const
    ).flatMap(([pane, list]) =>
      list.map((column): DraftColumn<TRow> => {
        const editable = editableOf(column);
        return {
          id: column.id,
          header: headerOf(column),
          pane,
          column,
          field: editable?.field,
          kind: editable?.rules.kind ?? "text",
          options: editable?.rules.options ?? [],
          required: editable?.rules.required === true,
          multiline: editable?.rules.multiline === true,
        };
      }),
    );
    const hidden = new Set(api.getState().columns.hidden);
    return {
      draftIds,
      columns,
      forcedColumns: columns.flatMap(({ id }) => (hidden.has(id) ? [id] : [])),
      isCreating: desk.flight !== undefined,
    };
  };
  const getView = (): DraftView<TRow> => (view ??= readView());
  /** What the columns and the texts were made with. */
  const looksNow = (): readonly unknown[] => {
    const { columnLayout, locale, messages } = api.getSnapshot();
    return [columnLayout, locale, messages];
  };
  let looks: readonly unknown[] = [];

  /** Errors of fields that have no column on display, in words. */
  const hiddenErrors = (draftId: string): string[] => {
    const all = Object.entries({
      ...source.getErrors(draftId),
      ...desk.refused.get(draftId),
      ...desk.checked.get(draftId),
    });
    if (all.length === 0) return [];
    const shown = new Set(getView().columns.map(({ field }) => field));
    return all.flatMap(([field, message]) => {
      if (shown.has(field)) return [];
      const column = api.getNormalizedColumns().find((each) => fieldOf(each) === field);
      return [`${column ? headerOf(column) : field}: ${message}`];
    });
  };
  let numbers = new Map<string, number>();
  let numbered: readonly string[] = [];
  const numberOf = (draftId: string): number => {
    const ids = source.getRowIds();
    if (ids !== numbered) {
      numbered = ids;
      numbers = new Map(ids.map((id, at) => [id, at + 1]));
    }
    return numbers.get(draftId) ?? 0;
  };
  const getRow = (draftId: string): DraftRow => {
    const parts = [...hiddenErrors(draftId)];
    const own = desk.messages.get(draftId);
    if (own !== undefined) parts.unshift(own);
    return keep(draftId, undefined, {
      number: numberOf(draftId),
      isLocked: isLocked(draftId),
      message: parts.length === 0 ? undefined : parts.join(". "),
    });
  };
  const read = (draftId: string, part: Part): DraftCell | DraftRow =>
    part === undefined ? getRow(draftId) : getCell(draftId, part);

  /** Tells the fields and the row of a draft that changed. */
  const draftChanged = (draftId: string): void => {
    if (writing.has(draftId)) return;
    for (const [part, spot] of watched.get(draftId)?.spots ?? []) {
      const next = read(draftId, part);
      if (spot.told === next) continue;
      spot.told = next;
      for (const listener of Array.from(spot.listeners)) listener();
    }
  };
  const subscribePart = (draftId: string, part: Part, listener: () => void): (() => void) => {
    let draft = watched.get(draftId);
    if (draft === undefined) {
      const unwatch = source.subscribeRow(draftId, () => {
        if (!writing.has(draftId) && desk.checked.has(draftId))
          desk.checked.set(draftId, check(draftId));
        draftChanged(draftId);
      });
      watched.set(draftId, (draft = { spots: new Map(), unwatch }));
    }
    const { spots, unwatch } = draft;
    let spot = spots.get(part);
    if (spot === undefined) {
      spots.set(part, (spot = { listeners: new Set(), told: read(draftId, part) }));
    }
    const off = subscribeTo(spot.listeners, listener);
    return () => {
      off();
      // Not those that came after an end that is called twice.
      if (spot.listeners.size === 0 && spots.get(part) === spot) spots.delete(part);
      if (spots.size > 0 || watched.get(draftId) !== draft) return;
      watched.delete(draftId);
      unwatch();
    };
  };
  const allChanged = (): void => {
    for (const draftId of watched.keys()) draftChanged(draftId);
  };
  const viewChanged = (): void => {
    view = undefined;
    for (const listener of Array.from(listeners)) listener();
  };

  /** Tells the grid how many rows come before its own, and which columns have to show. */
  const syncGrid = (): void => {
    if (detach === undefined) return;
    const count = source.getRowIds().length;
    const { drafts } = api.getSnapshot();
    if (count === 0) {
      if (drafts !== undefined) inner._setDrafts(undefined);
      return;
    }
    const ids = requiredIds();
    const forced = drafts?.forcedVisibleColumns ?? [];
    const isSame = ids.length === forced.length && ids.every((id, i) => id === forced[i]);
    if (isSame && drafts?.count === count) return;
    inner._setDrafts({ count, forcedVisibleColumns: isSame ? forced : ids });
  };
  let shownIds: readonly string[] = source.getRowIds();
  const sourceChanged = (): void => {
    const ids = source.getRowIds();
    if (ids === shownIds) return;
    const left = new Set(ids);
    const gone = shownIds.filter((id) => !left.has(id));
    shownIds = ids;
    desk.forget(gone);
    for (const id of gone) known.delete(id);
    syncGrid();
    viewChanged();
    allChanged(); // their numbers
  };
  const apiChanged = (): void => {
    const next = looksNow();
    if (next.every((each, i) => each === looks[i])) return;
    looks = next;
    syncGrid(); // another adapter can have other required columns
    viewChanged();
    allChanged();
  };

  // ── Changing a draft ──

  /** The errors that the columns themselves know of: text that is no value, required, decimals, length. */
  const check = (draftId: string): FieldErrors => {
    const row = source.get(draftId);
    if (row === undefined) return NO_ERRORS;
    const ctx = context();
    const errors: Record<string, string> = {};
    for (const column of api.getNormalizedColumns()) {
      const editable = editableOf(column);
      if (editable === undefined || editable.field in errors) continue;
      const { field, rules } = editable;
      const entry = typedIn(draftId, field);
      const value = entry?.isBroken ? entry.typed : (row as Record<string, unknown>)[field];
      const parsed = rules.parse(value, row, ctx);
      if (!parsed.ok) errors[field] = parsed.message;
    }
    return errors;
  };
  /** Runs an act that changes these drafts, and then tells of them. */
  const tellOnce = (draftIds: readonly string[], act: () => void): void => {
    const before = writing;
    writing = new Set([...before, ...draftIds]);
    try {
      act();
    } finally {
      writing = before;
      desk.changed(draftIds);
      if (detach === undefined) draftIds.forEach(draftChanged); // it does not listen to the desk
    }
  };
  const write = (
    draftId: string,
    columnId: string,
    run: (field: string, rules: CellEditor<TRow>) => void,
  ): boolean => {
    const editable = editableAt(columnId);
    if (editable === undefined || source.get(draftId) === undefined || isLocked(draftId)) {
      return false;
    }
    const { field, rules } = editable;
    const { [field]: _over, ...refused } = desk.refused.get(draftId) ?? NO_ERRORS;
    desk.refused.set(draftId, refused);
    tellOnce([draftId], () => {
      run(field, rules);
      if (desk.checked.has(draftId)) {
        source.validateRow(draftId);
        desk.checked.set(draftId, check(draftId));
      }
    });
    return true;
  };
  const keepText = (draftId: string, field: string, entry: TypedText | undefined): void => {
    let texts = desk.texts.get(draftId);
    if (texts === undefined) desk.texts.set(draftId, (texts = new Map()));
    if (entry === undefined) texts.delete(field);
    else texts.set(field, entry);
  };
  const setText = (draftId: string, columnId: string, typedText: string): boolean =>
    write(draftId, columnId, (field, rules) => {
      const ctx = context();
      const typed = new LocalText(typedText, ctx.locale);
      const read = rules.read(typed, ctx);
      const written = read.ok ? read.value : null;
      keepText(draftId, field, { typed, written, isBroken: !read.ok });
      source.setField(draftId, field, written);
    });
  const setValue = (draftId: string, columnId: string, value: unknown): boolean =>
    write(draftId, columnId, (field) => {
      keepText(draftId, field, undefined);
      source.setField(draftId, field, value);
    });

  const hasBrokenText = (draftId: string): boolean =>
    [...(desk.texts.get(draftId)?.keys() ?? [])].some((field) => typedIn(draftId, field)?.isBroken);
  const isEmpty = (draftId: string): boolean => !hasBrokenText(draftId) && source.isEmpty(draftId);

  const destroyedError = (): GridError => gridError("lifecycle", "The session has been destroyed.");

  // ── Creating ──

  const failureOf = (error: unknown): GridError => {
    const message = messageOf(error);
    return message !== undefined && typeof (error as Partial<GridError>).kind === "string"
      ? (error as GridError)
      : gridError("unknown", message ?? text("editing.saveFailedUnknown"));
  };
  /** Nobody changed the draft since it was sent. */
  const isAsSent = (draftId: string, flight: CreateFlight<TRow>): boolean =>
    source.get(draftId) === flight.rows.get(draftId);
  /** An answer still says something of this draft: it is there, and nothing newer was typed or sent. */
  const isConcerned = (draftId: string, flight: CreateFlight<TRow>, isCurrent: boolean): boolean =>
    source.get(draftId) !== undefined &&
    (isCurrent || (!isLocked(draftId) && isAsSent(draftId, flight)));
  const say = (draftIds: Iterable<string>, message: string | undefined): void => {
    for (const id of draftIds) {
      if (message === undefined) desk.messages.delete(id);
      else desk.messages.set(id, message);
    }
  };
  /** Its drafts can be changed again. False when that was so already: the request had been given up. */
  const endFlight = (flight: CreateFlight<TRow>): boolean => {
    if (desk.flight !== flight) return false;
    desk.flight = undefined;
    return true;
  };

  const leave = (draftIds: readonly string[]): void => {
    source.removeAll(draftIds);
    desk.forget(draftIds);
  };

  /** The drafts of an earlier request that turned out to be created, after a later one refused them. */
  const settleCreated = (flight: CreateFlight<TRow>): Map<string, string> => {
    const gone = new Map<string, string>();
    for (const [id, copies] of desk.created) {
      if (!flight.rows.has(id)) continue;
      desk.created.delete(id);
      const own = copies.find(({ sent }) => sent === source.get(id));
      if (own) gone.set(id, own.rowId);
      else say([id], text("editing.createdBefore"));
    }
    return gone;
  };
  /** The grid that asked; when it is gone, the one that is on screen instead of it. */
  const hostOf = ({ owner, from }: CreateFlight<TRow>): DraftHost<TRow> | undefined => {
    if (desk.hosts.has(owner)) return owner;
    const hosts = [...desk.hosts].reverse();
    return hosts.find((each) => each.adapter() === from) ?? hosts[0];
  };

  const flightFailed = (flight: CreateFlight<TRow>, error: GridError): CreateOutcome => {
    const isCurrent = endFlight(flight);
    const ids = [...flight.rows.keys()].filter((id) => isConcerned(id, flight, isCurrent));
    const { kind, message } = error;
    const failed = text("editing.createFailed", { message });
    say(ids, REFUSALS.has(kind) ? failed : text("editing.createUnsure", { message }));
    const gone = isCurrent ? settleCreated(flight) : new Map<string, string>();
    leave([...gone.keys()]);
    desk.changed(flight.rows.keys());
    if (gone.size > 0 && gone.size === ids.length) {
      // An earlier request had created them all, and has said so.
      return { status: "created", createdIds: [...gone.values()], hiddenByQuery: undefined };
    }
    if (ids.length > 0) hostOf(flight)?.announce(failed);
    return { status: "error", error };
  };

  const answered = async (
    flight: CreateFlight<TRow>,
    result: CreateResult<TRow>,
  ): Promise<CreateOutcome> => {
    // Whatever is wrong with the answer throws here, before anything has changed.
    const { created: answer = [], errors = [] } = (result ?? {}) as Partial<CreateResult<TRow>>;
    const byId = new Map(answer.map((row) => [api.getRowId(row), row] as const));
    const createdIds = [...byId.keys()];
    const created = [...byId.values()];
    const refused = new Map<string, { fields: Record<string, string>; messages: string[] }>();
    /** About no draft of this request. */
    const strays: string[] = [];
    for (const { draftId, field, message } of errors) {
      if (!flight.rows.has(draftId)) {
        strays.push(message);
        continue;
      }
      let entry = refused.get(draftId);
      if (!entry) refused.set(draftId, (entry = { fields: {}, messages: [] }));
      if (field === undefined) entry.messages.push(message);
      else entry.fields[editableAt(field)?.field ?? field] = message;
    }
    const isCurrent = endFlight(flight);
    const accepted = [...flight.rows.keys()].filter((id) => !refused.has(id));
    const isShort = created.length < accepted.length;
    const gone: string[] = [];
    for (const [at, id] of accepted.entries()) {
      if (source.get(id) === undefined) continue;
      if (isShort) {
        if (isConcerned(id, flight, isCurrent))
          say([id], text("editing.createUnsure", { message: text("editing.createUnclear") }));
      } else if (isLocked(id)) {
        const own = { sent: flight.rows.get(id)!, rowId: createdIds[at]! };
        desk.created.set(id, [...(desk.created.get(id) ?? []), own]);
      } else if (isAsSent(id, flight)) gone.push(id);
      else say([id], text("editing.createdBefore"));
    }
    for (const [id, { fields, messages }] of refused) {
      if (!isConcerned(id, flight, isCurrent)) continue;
      desk.refused.set(id, fields);
      say([id], messages.length > 0 ? messages.join(". ") : undefined);
    }
    const earlier = isCurrent ? settleCreated(flight) : new Map<string, string>();
    const failed =
      (isShort ? accepted.length : 0) + [...refused.keys()].filter((id) => !earlier.has(id)).length;
    for (const [id, rowId] of earlier) {
      if (gone.includes(id)) continue; // this answer has a row for it as well
      gone.push(id);
      createdIds.push(rowId);
    }
    leave(gone);
    desk.changed(flight.rows.keys());

    const host = hostOf(flight);
    // A new session of the same grid shows them now, and that is all.
    if (host?.adapter() !== flight.from && created.length > 0) {
      desk.unshown.push({ rows: created, flight, isTold: host !== undefined });
    }
    if (created.length > 0) host?.created(created, gone, !isCurrent);
    // At once: the answer about the filter can take a while, and the drafts are gone already.
    const parts: string[] = [];
    if (created.length > 0) parts.push(text("editing.created", {}, created.length));
    if (failed > 0) parts.push(text("editing.createRefused", {}, failed));
    parts.push(...strays);
    if (parts.length > 0) host?.announce(parts.join(". "));
    const hiddenByQuery = await (created.length > 0 ? host?.show(created, flight) : 0);
    if (hiddenByQuery) host?.announce(text("editing.createdHidden", {}, hiddenByQuery));
    if (failed > 0 || strays.length > 0) {
      if (createdIds.length === 0) {
        const message = [...strays, text("editing.createRefused", {}, failed)].join(". ");
        return { status: "error", error: gridError("validation", message) };
      }
      return { status: "partial", createdIds, failed, hiddenByQuery };
    }
    return { status: "created", createdIds, hiddenByQuery };
  };

  /** The first field with an error in the order of the screen, for the keyboard. */
  const firstErrorOf = (draftId: string): string | undefined => {
    const { columns } = getView();
    const shown = columns.find(({ field }) => field !== undefined && errorOf(draftId, field));
    if (shown !== undefined) return shown.id;
    const hidden = api.getNormalizedColumns().find((column) => {
      const editable = editableOf(column);
      return editable !== undefined && errorOf(draftId, editable.field) !== undefined;
    });
    return hidden?.id;
  };

  const create = async (): Promise<CreateOutcome> => {
    if (isDestroyed) return { status: "error", error: destroyedError() };
    if (desk.flight !== undefined) return { status: "busy" };
    // A listener of the app can remove a draft while they are checked: then it is neither wrong nor sent.
    const isThere = (id: string): boolean => source.get(id) !== undefined;
    const full = source.getRowIds().filter((id) => !isEmpty(id));
    const wrong = full.filter((id) => {
      if (!isThere(id)) return false;
      const errors = check(id);
      desk.checked.set(id, errors);
      desk.refused.delete(id); // the server decides again
      const isValid = source.validateRow(id);
      return !isValid || Object.keys(errors).length > 0;
    });
    const ids = full.filter(isThere);
    if (ids.length === 0) {
      announce(text("editing.createEmpty"));
      return { status: "empty" };
    }
    const invalid = wrong.filter(isThere);
    const [first] = invalid;
    if (first !== undefined) {
      desk.changed(ids);
      announce(text("editing.draftsInvalid", {}, invalid.length));
      const columnId = firstErrorOf(first);
      emit({ kind: "focus-draft", draftId: first, ...(columnId !== undefined && { columnId }) });
      return {
        status: "invalid",
        invalidCount: invalid.length,
        firstInvalid: { rowId: first, columnId },
      };
    }

    const rows = new Map(ids.map((id) => [id, source.getRow(id)] as const));
    const stopWaiting = inner._awaitRows?.() ?? (() => {});
    const waiting = setTimeout(() => {
      flight.isOld = true;
      stopWaiting();
    }, WAIT_FOR_ANSWER);
    const flight: CreateFlight<TRow> = {
      rows,
      from: adapterOf(api),
      owner: host,
      controller: new AbortController(),
      isOld: false,
      stopWaiting() {
        clearTimeout(waiting);
        stopWaiting();
      },
    };
    desk.flight = flight;
    say(ids, undefined);
    desk.changed(ids);
    announce(text("editing.creating", {}, ids.length));
    const drafts = ids.map((id) => {
      let key = desk.keys.get(id);
      if (key === undefined) desk.keys.set(id, (key = newKey()));
      return { id, row: rows.get(id)!, key };
    });

    return new Promise<CreateOutcome>((resolve) => {
      const wait = options.createTimeout ?? SAVE_TIMEOUT;
      const fail = (error: GridError): void => {
        resolve(flightFailed(flight, error));
      };
      const timer =
        wait > 0 && Number.isFinite(wait)
          ? setTimeout(
              () => fail(gridError("timeout", text("editing.noAnswer"))),
              Math.min(wait, MAX_TIMEOUT),
            )
          : undefined;
      void (async () => {
        try {
          let result: CreateResult<TRow>;
          try {
            result = await options.onCreate({ drafts, signal: flight.controller.signal });
          } catch (error) {
            fail(failureOf(error));
            return;
          } finally {
            clearTimeout(timer);
          }
          try {
            resolve(await answered(flight, result));
          } catch (error) {
            // Not an answer that says what was created.
            fail(gridError("unknown", messageOf(error) ?? text("editing.createUnclear")));
          }
        } finally {
          flight.stopWaiting();
        }
      })();
    });
  };

  // ── What the grid does with created rows ──

  /** This session, for the answers: the same object for as long as it lives. */
  const host: DraftHost<TRow> = {
    adapter: () => adapterOf(api),
    show: (rows, flight) => show(rows, flight),
    announce,
    created: (rows, draftIds, isLate) => emit({ kind: "created", rows, draftIds, isLate }),
  };

  const refresh = (): void => {
    needsRefresh = !api.refresh().ok;
  };
  const highlight = (): void => {
    const ids = api.getKeepOnTopIds();
    const left = marked.filter((id) => ids.includes(id));
    if (left.length === marked.length) return;
    marked = left;
    api.clearHighlight(CREATED_CLASS);
    if (left.length > 0) api.highlight(left, CREATED_CLASS);
  };
  const show = async (
    rows: readonly TRow[],
    flight: CreateFlight<TRow>,
  ): Promise<number | undefined> => {
    if (api.status === "destroyed") return undefined;
    const ids = rows.map((row) => api.getRowId(row));
    // Rows of another grid or adapter are not put into this list, nor rows that may have changed since: it
    // asks its own server.
    const isOwn = flight.from === adapterOf(api) && !flight.isOld;
    if (isOwn && api.keepOnTop(rows).ok) {
      marked = [...ids, ...marked];
      api.highlight(ids, CREATED_CLASS);
      if (api.getSnapshot().viewport.scrollTop > 0) api.setViewport({ scrollTop: 0 });
    } else refresh();
    if (!isOwn || !inner._countHidden) return undefined;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tooLong = new Promise<undefined>((done) => {
      timer = setTimeout(() => {
        controller.abort();
        done(undefined);
      }, HIDDEN_TIMEOUT);
    });
    try {
      return await Promise.race([inner._countHidden(ids, controller.signal), tooLong]);
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  };

  const subscribeTo = (set: Set<() => void>, listener: () => void): (() => void) => {
    const own = (): void => listener();
    set.add(own);
    return () => void set.delete(own);
  };

  const session: DraftSession<TRow> = {
    mode: "draft",
    source,
    attach() {
      if (detach !== undefined) return detach;
      desk.hosts.add(host);
      const onDesk = (ids: Iterable<string>): void => {
        for (const id of ids) draftChanged(id);
        if (view !== undefined && view.isCreating !== (desk.flight !== undefined)) viewChanged();
      };
      desk.listeners.add(onDesk);
      const stops = [
        source.subscribe(sourceChanged),
        api.subscribe(() => {
          apiChanged();
          if (marked.length > 0) highlight();
        }),
        api.diagnostics.subscribe((event) => {
          if ("kind" in event && event.kind === "started" && needsRefresh) queueMicrotask(refresh);
        }),
        // `setLocale` and `setMessages` write every row again, and publish nothing.
        api.subscribeRow("\u0000drafts", apiChanged),
        () => desk.listeners.delete(onDesk),
      ];
      const off = (): void => {
        if (detach !== off) return;
        detach = undefined;
        desk.hosts.delete(host);
        for (const stop of stops) stop();
        if (api.status !== "destroyed" && api.getSnapshot().drafts !== undefined) {
          inner._setDrafts(undefined);
        }
      };
      detach = off;
      looks = looksNow();
      shownIds = source.getRowIds();
      syncGrid();
      // What changed while nobody listened.
      viewChanged();
      allChanged();
      const { unshown } = desk;
      const isMine = ({ isTold, flight }: (typeof unshown)[number]): boolean =>
        !isTold || flight.from === adapterOf(api);
      desk.unshown = unshown.filter((each) => !isMine(each));
      for (const { rows, flight, isTold } of unshown.filter(isMine)) {
        if (!isTold) announce(text("editing.created", {}, rows.length));
        // A grid that has not started yet reads them with its first rows. Another one may have read its
        // rows before these were created: it reads them again (`show`).
        if (api.status !== "created") void show(rows, flight);
      }
      return off;
    },

    addDraft(seed, { focus = true } = {}) {
      if (isDestroyed) return err(destroyedError());
      const added = source.add(seed);
      if (!added.ok) {
        announce(added.error.message);
        return added;
      }
      announce(text("editing.draftAdded", { number: numberOf(added.value) }));
      if (focus) emit({ kind: "focus-draft", draftId: added.value });
      return added;
    },
    duplicateDraft(draftId) {
      if (source.get(draftId) === undefined) {
        return err(gridError("validation", `There is no draft "${draftId}".`));
      }
      const id = source.duplicate(draftId);
      if (id === "") {
        const { max } = source.limits;
        const error = gridError("validation", text("editing.maxDrafts", { max }, max));
        announce(error.message);
        return err(error);
      }
      // The copy is as wrong as the original, and says so when it is created.
      for (const [field, entry] of desk.texts.get(draftId) ?? []) keepText(id, field, entry);
      desk.changed([id]);
      announce(text("editing.draftAdded", { number: numberOf(id) }));
      emit({ kind: "focus-draft", draftId: id });
      return ok(id);
    },
    removeDraft(draftId) {
      if (isLocked(draftId)) {
        announce(text("editing.pasteLocked"));
        return false;
      }
      if (source.get(draftId) === undefined) return false;
      source.remove(draftId);
      announce(text("editing.draftRemoved"));
      return true;
    },
    create,

    paste({ rowId, columnId }, pasted, { copied = false } = {}) {
      const start = source.getRowIds().indexOf(rowId);
      if (start < 0) return NOTHING_PASTED;
      const { columns } = getView();
      const { locale, messages } = context();
      const result = parsePasteGrid(pasted, {
        columns: columns.map(({ id, field, kind, options: choices }): PasteColumn => ({
          id,
          kind,
          creatable: field !== undefined,
          options: choices.map(({ label }) => label),
        })),
        startColumnId: columnId,
        locale,
        messages,
        copied,
        maxCellChars: Number.MAX_SAFE_INTEGER, // a text that is too long is told, not cut
      });
      const [whole] = result.errors.filter((error) => error.row === null);
      if (whole !== undefined) {
        announce(whole.message, true);
        return { ...NOTHING_PASTED, errors: [whole] };
      }
      const targets = source.getRowIds().slice(start, start + result.rows.length);
      if (targets.some(isLocked)) {
        announce(text("editing.pasteLocked"), true);
        return NOTHING_PASTED;
      }
      const byId = new Map(columns.map((column) => [column.id, column]));
      const targetsOf = result.columnIds.map((id) => byId.get(id)!);
      const errors = [...result.errors];
      // Once for a column and not for each of its cells.
      const { editors } = options;
      const limits = targetsOf.map(({ id, kind }) =>
        kind === "text" ? (editors?.[id]?.maxLength ?? DEFAULT_MAX_CELL_CHARS) : Infinity,
      );
      const rows = result.rows.map((cells, row) =>
        cells.map((value, at) => {
          const column = targetsOf[at]!;
          if (value === null) return value;
          if (column.kind === "select") {
            return column.options.find(({ label }) => label === value)?.value as string;
          }
          const max = limits[at]!;
          if (value.length > max) {
            errors.push({
              code: "too-long",
              row,
              columnId: column.id,
              value,
              message: text("editing.maxLength", { max }, max),
            });
          }
          return value;
        }),
      );
      // Only `whole` is of no row and no column.
      const fieldIn = (id: string | null): string => byId.get(id!)!.field!;
      const ids = [...targets];
      let applied!: PasteApplyResult;
      tellOnce(ids, () => {
        applied = source.applyPaste(
          {
            ...result,
            rows,
            columnIds: targetsOf.map(({ field }) => field!),
            errors: errors.map((error) => ({ ...error, columnId: fieldIn(error.columnId) })),
          },
          { startDraftId: rowId },
        );
        ids.push(...source.getRowIds().slice(start + ids.length, start + applied.applied));
        for (const [row, id] of ids.entries()) {
          // A draft that is new has neither typed text nor a refusal.
          const before = desk.refused.get(id);
          if (before === undefined && !desk.texts.has(id)) continue;
          const refused = { ...before };
          for (const at of rows[row]!.keys()) {
            const field = targetsOf[at]!.field!;
            keepText(id, field, undefined);
            delete refused[field];
          }
          desk.refused.set(id, refused);
        }
        for (const { row, columnId: at, value, code } of errors) {
          const id = ids[row!];
          // The field shows what was pasted, for the user to put right.
          if (id === undefined || code === "too-long") continue;
          const typed = new LocalText(value!, locale);
          keepText(id, fieldIn(at), { typed, written: null, isBroken: true });
        }
        for (const id of ids) if (desk.checked.has(id)) desk.checked.set(id, check(id));
      });

      const kept = errors.filter(({ row }) => row! < applied.applied);
      const said = applied.truncated ? "editing.pasteTruncated" : "editing.pasted";
      const parts = [text(said, {}, applied.applied)];
      const { droppedCells, skippedColumns } = result;
      if (droppedCells > 0) parts.push(text("editing.pasteDropped", {}, droppedCells));
      if (skippedColumns.length > 0) {
        const names = skippedColumns.map((id) => byId.get(id)!.header).join(", ");
        parts.push(text("editing.pasteSkipped", { columns: names }));
      }
      if (kept.length > 0) parts.push(text("editing.pasteProblems", {}, kept.length));
      // A cell with a wrong value is there, and marked.
      const isCut = applied.truncated || droppedCells > 0 || skippedColumns.length > 0;
      announce(parts.join(". "), isCut);
      return {
        rows: applied.applied,
        truncated: applied.truncated,
        droppedCells,
        skippedColumns,
        errors: kept,
      };
    },
    async discard() {
      const ids = source.getRowIds();
      if (ids.length === 0) return true;
      const full = ids.filter((id) => !isEmpty(id));
      if (desk.flight === undefined && full.length > 0 && options.confirmDiscard) {
        const before = full.map((id) => source.get(id));
        if ((await options.confirmDiscard(full)) !== true) return false;
        // Typed, sent or added while the user was asked: that is not what they agreed to.
        const now = source.getRowIds();
        const isSame =
          now.every((id) => ids.includes(id) && (full.includes(id) || isEmpty(id))) &&
          full.every((id, at) => source.get(id) === before[at]);
        if (!isSame) return false;
      }
      if (desk.flight !== undefined) {
        announce(text("editing.pasteLocked"));
        return false;
      }
      source.discard();
      announce(text("editing.draftsDiscarded"));
      return true;
    },

    setText,
    setValue,
    remember(draftId, columnId) {
      const field = editableAt(columnId)?.field ?? "";
      const entry = typedIn(draftId, field);
      const { text: before, value } = getCell(draftId, columnId);
      return () => {
        if (getCell(draftId, columnId).text === before) return false;
        return entry === undefined
          ? setValue(draftId, columnId, value)
          : setText(draftId, columnId, entry.typed.text);
      };
    },
    isEmpty,
    getView,
    getRow,
    getCell,
    subscribe: (listener) => subscribeTo(listeners, listener),
    subscribeRow: (draftId, listener) => subscribePart(draftId, undefined, listener),
    subscribeCell: subscribePart,
    onEvent(listener) {
      eventListeners.add(listener);
      return () => void eventListeners.delete(listener);
    },
    destroy() {
      if (isDestroyed) return;
      isDestroyed = true;
      detach?.();
      if (desk.flight?.owner === host) desk.flight.controller.abort();
      listeners.clear();
      eventListeners.clear();
    },
  };
  return session;
};
