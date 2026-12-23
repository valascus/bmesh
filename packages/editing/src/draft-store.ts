import { err, gridError, ok, type AdapterResult } from "@bmesh/core";
import { editingMessage, type EditingMessageOptions } from "./messages";
import type { DraftSource, PasteGridResult } from "./types";

export const DEFAULT_MAX_DRAFTS = 500;

export interface Draft<TRow> {
  readonly id: string;
  readonly row: TRow;
}

export interface DraftStoreOptions<TRow> extends EditingMessageOptions {
  /** Total drafts the store holds (per grid). Default 500. */
  readonly maxDrafts?: number;
  /** A new empty row. Default `{}`. */
  readonly empty?: () => TRow;
  /** Field errors for a row; `touched` names the fields the user has edited (all fields on `validateRow`). */
  readonly validate?: (row: TRow, touched: ReadonlySet<string>) => Readonly<Record<string, string>>;
  /** Fields derived from another field on `setField`, for example account to currency. */
  readonly dependencies?: Readonly<Record<string, (row: TRow) => Partial<TRow>>>;
}

export interface PasteApplyResult {
  /** Pasted rows written into drafts. */
  readonly applied: number;
  readonly createdIds: readonly string[];
  readonly updatedIds: readonly string[];
  /** The parse was truncated, or rows beyond `maxDrafts` were dropped. */
  readonly truncated: boolean;
}

/** An in-memory `DraftSource` for create-items. Drafts live outside any grid query (INV-18). */
export interface DraftStore<TRow> extends DraftSource<TRow> {
  // The optional DraftSource members, all implemented here.
  subscribeRow(draftId: string, listener: () => void): () => void;
  validateAll(): boolean;
  validateRow(draftId: string): boolean;
  insert(index: number, row: TRow): string;
  duplicate(draftId: string): string;
  remove(draftId: string): void;
  isEmpty(draftId: string): boolean;
  readonly limits: { readonly max: number };
  /** Appends a draft (seed over the empty row). `err` (`validation`) at `maxDrafts`. */
  add(seed?: Partial<TRow>): AdapterResult<string>;
  /** The draft's row, or undefined for an unknown id. The object is replaced, never mutated, on change. */
  get(draftId: string): TRow | undefined;
  /** Drafts in order. The array is stable until something changes. */
  list(): readonly Draft<TRow>[];
  /** Removes these drafts, in one commit. */
  removeAll(draftIds: Iterable<string>): void;
  /** Removes every draft (the confirmation is the app's). One notification. */
  discard(): void;
  /**
   * Writes a parsed paste into the drafts from `startDraftId`, overwriting the following drafts and
   * creating new ones. Never exceeds `maxDrafts`: the overflow is dropped and `truncated` is true.
   * The whole paste is one state commit: one `subscribe` notification, one per changed row.
   * Per-cell paste errors are kept as draft errors until that field is edited. An unknown start id,
   * or a refused parse (no rows), changes nothing.
   */
  applyPaste(result: PasteGridResult, options: { readonly startDraftId: string }): PasteApplyResult;
}

interface Record_<TRow> {
  row: TRow;
  /** What the draft began with: a draft that has nothing more is empty. */
  readonly start: TRow | undefined;
  touched: Set<string>;
  /** Errors from `validate`, shown once the row has been validated or edited into error. */
  errors: Readonly<Record<string, string>>;
  /** Per-cell paste errors, until the field is edited. */
  pasteErrors: Readonly<Record<string, string>>;
  merged: Readonly<Record<string, string>>;
}

const NO_ERRORS: Readonly<Record<string, string>> = Object.freeze({});
const isBlank = (value: unknown): boolean => value === null || value === undefined || value === "";

export function createDraftStore<TRow extends object = Record<string, unknown>>(
  options: DraftStoreOptions<TRow> = {},
): DraftStore<TRow> {
  const requested = options.maxDrafts;
  const maxDrafts =
    typeof requested === "number" && Number.isFinite(requested) && requested >= 0
      ? Math.floor(requested)
      : DEFAULT_MAX_DRAFTS;
  const makeEmpty = options.empty ?? ((): TRow => ({}) as TRow);

  const records = new Map<string, Record_<TRow>>();
  let order: readonly string[] = [];
  let listCache: readonly Draft<TRow>[] | undefined;
  let nextId = 1;
  const listeners = new Set<() => void>();
  const rowListeners = new Map<string, Set<() => void>>();

  const fresh = (row: TRow, start?: TRow): Record_<TRow> => ({
    row,
    start,
    touched: new Set(),
    errors: NO_ERRORS,
    pasteErrors: NO_ERRORS,
    merged: NO_ERRORS,
  });
  const merge = (record: Record_<TRow>): void => {
    const errors = record.errors;
    const paste = record.pasteErrors;
    record.merged =
      errors === NO_ERRORS && paste === NO_ERRORS
        ? NO_ERRORS
        : Object.freeze({ ...errors, ...paste });
  };

  /** One state commit: invalidate caches, then notify each changed row once and the store once. */
  const commit = (changed: Iterable<string>): void => {
    listCache = undefined;
    for (const id of changed) {
      const set = rowListeners.get(id);
      if (set) for (const listener of Array.from(set)) listener();
    }
    for (const listener of Array.from(listeners)) listener();
  };

  const applyDependencies = (row: TRow, columnIds: Iterable<string>): TRow => {
    if (!options.dependencies) return row;
    let next = row;
    for (const columnId of columnIds) {
      const derive = options.dependencies[columnId];
      if (derive) next = { ...next, ...derive(next) };
    }
    return next;
  };

  /** Once a row shows errors, touched and already-errored fields re-validate as they change (§8.12.4). */
  const revalidate = (record: Record_<TRow>): void => {
    if (!options.validate || Object.keys(record.errors).length === 0) return;
    const all = options.validate(record.row, record.touched);
    const kept: Record<string, string> = {};
    for (const [field, message] of Object.entries(all)) {
      if (record.touched.has(field) || field in record.errors) kept[field] = message;
    }
    record.errors = Object.keys(kept).length === 0 ? NO_ERRORS : Object.freeze(kept);
  };

  const without = (
    errors: Readonly<Record<string, string>>,
    field: string,
  ): Readonly<Record<string, string>> => {
    if (!(field in errors)) return errors;
    const { [field]: _dropped, ...rest } = errors;
    return Object.keys(rest).length === 0 ? NO_ERRORS : Object.freeze(rest);
  };

  /**
   * The row that a write gave (`before`) and what the dependencies made of it. An error of a pasted cell is
   * about the value that the paste left there: where they filled in another one it is over.
   */
  const settle = (
    record: Record_<TRow>,
    before: TRow,
    written: Iterable<string>,
    errors: Readonly<Record<string, string>>,
  ): void => {
    record.row = applyDependencies(before, written);
    const [was, now] = [before, record.row] as Record<string, unknown>[];
    const left = Object.entries(errors).filter(([field]) => Object.is(was![field], now![field]));
    record.pasteErrors = left.length === 0 ? NO_ERRORS : Object.freeze(Object.fromEntries(left));
    revalidate(record);
    merge(record);
  };

  const fieldKeys = (record: Record_<TRow>): Set<string> =>
    new Set([...Object.keys(record.row), ...Object.keys(makeEmpty())]);

  const create = (id: string, row: TRow, index: number, start?: TRow): void => {
    records.set(id, fresh(row, start));
    const next = [...order];
    next.splice(index, 0, id);
    order = next;
  };
  const newId = (): string => `draft-${nextId++}`;

  const store: DraftStore<TRow> = {
    limits: { max: maxDrafts },
    getRowIds: () => order,
    getRow: (draftId) => records.get(draftId)?.row ?? makeEmpty(),
    get: (draftId) => records.get(draftId)?.row,
    list: () => {
      listCache ??= order.map((id) => ({ id, row: (records.get(id) as Record_<TRow>).row }));
      return listCache;
    },

    add: (seed) => {
      if (order.length >= maxDrafts) {
        return err(
          gridError(
            "validation",
            editingMessage("editing.maxDrafts", { max: maxDrafts }, options, maxDrafts),
          ),
        );
      }
      const id = newId();
      const row = { ...makeEmpty(), ...seed };
      create(id, row, order.length, row);
      commit([id]);
      return ok(id);
    },
    insert: (index, row) => {
      if (order.length >= maxDrafts) return "";
      const id = newId();
      create(id, row, Math.min(Math.max(0, Math.trunc(index) || 0), order.length));
      commit([id]);
      return id;
    },
    duplicate: (draftId) => {
      const source = records.get(draftId);
      if (!source || order.length >= maxDrafts) return "";
      const id = newId();
      create(id, { ...source.row }, order.indexOf(draftId) + 1, source.start);
      commit([id]);
      return id;
    },
    remove: (draftId) => store.removeAll([draftId]),
    removeAll: (draftIds) => {
      const gone = [...draftIds].filter((id) => records.delete(id));
      if (gone.length === 0) return;
      order = order.filter((id) => records.has(id));
      commit(gone);
    },
    discard: () => {
      if (order.length === 0) return;
      const gone = order;
      records.clear();
      order = [];
      commit(gone);
    },

    setField: (draftId, columnId, value) => {
      const record = records.get(draftId);
      if (!record) return;
      record.touched.add(columnId);
      const row = { ...record.row, [columnId]: value };
      settle(record, row, [columnId], without(record.pasteErrors, columnId));
      commit([draftId]);
    },
    restoreRow: (draftId, snapshot) => {
      const record = records.get(draftId);
      if (!record) return;
      record.row = snapshot;
      record.touched = new Set();
      record.errors = NO_ERRORS;
      record.pasteErrors = NO_ERRORS;
      merge(record);
      commit([draftId]);
    },
    isEmpty: (draftId) => {
      const record = records.get(draftId);
      if (!record) return true;
      const blank = { ...makeEmpty(), ...record.start } as Record<string, unknown>;
      return Object.entries(record.row as Record<string, unknown>).every(
        ([key, value]) => isBlank(value) || Object.is(value, blank[key]),
      );
    },

    validateRow: (draftId) => {
      const record = records.get(draftId);
      if (!record) return true;
      const failed = validateInto(record);
      commit([draftId]);
      return !failed;
    },
    validateAll: () => {
      let allValid = true;
      for (const id of order) {
        const record = records.get(id);
        if (record && validateInto(record)) allValid = false;
      }
      commit(order);
      return allValid;
    },
    getErrors: (draftId) => records.get(draftId)?.merged ?? NO_ERRORS,

    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    subscribeRow: (draftId, listener) => {
      let set = rowListeners.get(draftId);
      if (!set) rowListeners.set(draftId, (set = new Set()));
      set.add(listener);
      return () => {
        set.delete(listener);
        if (set.size === 0 && rowListeners.get(draftId) === set) rowListeners.delete(draftId);
      };
    },

    applyPaste: (result, { startDraftId }) => {
      const start = order.indexOf(startDraftId);
      const createdIds: string[] = [];
      const updatedIds: string[] = [];
      if (start < 0 || result.rows.length === 0) {
        return { applied: 0, createdIds, updatedIds, truncated: result.truncated };
      }
      let truncated = result.truncated;
      let applied = 0;
      const errorsByRow = new Map<number, PasteGridResult["errors"][number][]>();
      for (const error of result.errors) {
        if (error.row === null || error.columnId === null) continue;
        const list = errorsByRow.get(error.row);
        if (list) list.push(error);
        else errorsByRow.set(error.row, [error]);
      }
      for (const [offset, cells] of result.rows.entries()) {
        const position = start + offset;
        let id = order[position];
        let isNew = false;
        if (id === undefined) {
          if (order.length >= maxDrafts) {
            truncated = true;
            break;
          }
          id = newId();
          create(id, makeEmpty(), order.length);
          isNew = true;
        }
        const record = records.get(id) as Record_<TRow>;
        const next = { ...record.row } as Record<string, unknown>;
        const written: string[] = [];
        const paste: Record<string, string> = { ...record.pasteErrors };
        for (const [index, value] of cells.entries()) {
          const columnId = result.columnIds[index];
          if (columnId === undefined) continue;
          next[columnId] = value;
          written.push(columnId);
          record.touched.add(columnId);
          delete paste[columnId];
        }
        for (const error of errorsByRow.get(offset) ?? []) {
          if (error.columnId !== null) paste[error.columnId] = error.message;
        }
        settle(record, next as TRow, written, paste);
        (isNew ? createdIds : updatedIds).push(id);
        applied += 1;
      }
      if (applied > 0) commit([...updatedIds, ...createdIds]);
      return { applied, createdIds, updatedIds, truncated };
    },
  };

  /** Validates every field of one record; true when it has errors. */
  function validateInto(record: Record_<TRow>): boolean {
    record.touched = fieldKeys(record);
    const found = options.validate ? options.validate(record.row, record.touched) : NO_ERRORS;
    record.errors = Object.keys(found).length === 0 ? NO_ERRORS : Object.freeze({ ...found });
    merge(record);
    return record.merged !== NO_ERRORS;
  }

  return store;
}
