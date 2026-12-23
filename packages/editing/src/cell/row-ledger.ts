/**
 * What was said about the rows that are edited, and when. Everything that says something about a row
 * goes through here: the answer of a save, a row that was read (by itself or with a refresh), and a
 * live patch. None of them says what it is older than, so these are the rules of the whole session:
 *
 * A. Every confirmed answer is handed to the grid, whatever the grid shows: core puts it over older
 *    patches in its queue, and over the answers that were asked for before it.
 * B. What was read about a field counts only if nothing else was said about that field since it was
 *    asked for, and no save of the cell was out in between. Otherwise it is ignored, and read again if
 *    a doubt depends on it.
 * C. While a request may still be stored, nothing that is read settles its cell. It stays marked until
 *    the request has answered, or the user decides.
 * D. What cannot be put in order is a doubt: the cell is marked and the row is read again.
 *
 * `disputed` is A, B and D in one question: was something else said about these fields since? The
 * session adds what only a cell knows: its requests that are still out (`quietSince`).
 *
 * All of it is per field: a change of one says nothing about another.
 *
 * Time is a counter of events, never a clock.
 */
import type { GridApi, LivePatch } from "@bmesh/core";
import { sameValue } from "./cell-values";

type Fields = Readonly<Record<string, unknown>>;
/** Fields in doubt, with the value that was known before. */
export type Disputed = ReadonlyMap<string, unknown>;

interface Said {
  readonly at: number;
  readonly value: unknown;
  readonly isPatch?: boolean;
  /** It contradicts what was said before: nothing older can agree with it. */
  readonly isUnclear?: boolean;
}

interface RowRecord {
  /** The last thing said about each field. */
  readonly said: Map<string, Said>;
  /**
   * What a save changed, as far as it was told. A patch that says something else may be older, also
   * when one that says the same came before it: that need not have been the echo. Gone once such a
   * patch was confirmed by a read: then the patches have passed the save, and later ones are news.
   */
  readonly told: Map<string, unknown>;
  /** On its way through the grid's queue of patches, which is flushed on the next frame. */
  readonly queued: Map<string, Said>;
  readonly off: () => void;
}

export interface RowLedger<TRow> {
  /** Counts events; every value is larger than the one before. */
  tick(): number;
  /** Remembers what is said about a row from now on, until `clear`. */
  follow(rowId: string): void;
  isFollowed(rowId: string): boolean;
  /** The newest version of a row, including patches that are still queued. */
  latest(rowId: string): TRow | undefined;
  /** These fields go to the grid; they were true at `at`. */
  queue(rowId: string, fields: Partial<TRow>, at: number): void;
  /** The grid does not show yet what was handed to it, in this field or in any. */
  isQueued(rowId: string, field?: string): boolean;
  /** A patch on its way to the grid; returns what it puts in doubt. */
  patch(patch: LivePatch<TRow>): Disputed;
  /**
   * The answer of a save that was sent at `sentAt`, when the row was `base`. `row` is what the grid
   * gets: where something is disputed the value that was known.
   */
  answer(
    rowId: string,
    said: Partial<TRow>,
    sentAt: number,
    base: TRow,
    /** The field that was saved; undefined when nobody knows which. */
    own: string | undefined,
  ): { readonly row: TRow; readonly disputed: Disputed };
  /**
   * A row that was asked for at `startedAt`. `doubts`: the fields it was asked for, or that wait for
   * it. The disputed fields do not count; `isOpen` when it has to be read again for one of them.
   */
  read(
    rowId: string,
    row: TRow,
    startedAt: number,
    doubts: ReadonlySet<string> | undefined,
  ): { readonly row: TRow; readonly disputed: Disputed; readonly isOpen: boolean };
  clear(): void;
}

const NONE: Disputed = new Map();

export const createRowLedger = <TRow>(
  api: Pick<GridApi<TRow>, "getRow" | "subscribeRow">,
  /** Two spellings of one value ("12.5", "12.50"). */
  sameIn: (field: string, a: unknown, b: unknown) => boolean,
  /** Without live patches nothing older can come. */
  isLive: () => boolean,
): RowLedger<TRow> => {
  const records = new Map<string, RowRecord>();
  let clock = 0;
  const tick = (): number => (clock += 1);
  const isSame = (field: string, a: unknown, b: unknown): boolean =>
    sameValue(a, b) || sameIn(field, a, b);

  const disputed = (
    record: RowRecord | undefined,
    values: Fields,
    since: number,
    isRead = false,
  ): Disputed => {
    const found = new Map<string, unknown>();
    for (const [field, { at, value, isPatch, isUnclear }] of record?.said ?? []) {
      if (at <= since || !(field in values)) continue;
      // A patch and the answer that say the same agree: it is the echo of this save.
      const isOpen = isUnclear && (isRead || !isPatch);
      if (isOpen || !isSame(field, value, values[field])) found.set(field, value);
    }
    return found;
  };

  /** What the grid does not show yet. A row that is not loaded can still be on screen, as it was. */
  const waiting = (rowId: string): Map<string, Said> | undefined => {
    const row = api.getRow(rowId) as Fields | undefined;
    const queued = records.get(rowId)?.queued;
    for (const [field, { value }] of queued ?? []) {
      if (row !== undefined && sameValue(row[field], value)) queued!.delete(field);
    }
    return queued;
  };
  const latest = (rowId: string): TRow | undefined => {
    const row = api.getRow(rowId);
    if (row === undefined) return row;
    const next: Record<string, unknown> = { ...(row as Fields) };
    for (const [field, { value }] of waiting(rowId) ?? []) next[field] = value;
    return next as TRow;
  };

  return {
    tick,
    latest,
    isFollowed: (rowId) => records.has(rowId),
    isQueued(rowId, field) {
      const queued = waiting(rowId);
      return queued !== undefined && (field === undefined ? queued.size > 0 : queued.has(field));
    },
    queue(rowId, fields, at) {
      for (const [field, value] of Object.entries(fields)) {
        records.get(rowId)?.queued.set(field, { at, value });
      }
    },
    follow(rowId) {
      if (records.has(rowId)) return;
      const off = api.subscribeRow(rowId, () => void waiting(rowId));
      records.set(rowId, { said: new Map(), told: new Map(), queued: new Map(), off });
    },
    patch(patch) {
      if (patch.kind === "group-update" || patch.kind === "row-move") return NONE;
      const record = records.get(patch.rowId);
      if (record === undefined) return NONE;
      const { said, told, queued } = record;
      if (patch.kind === "row-delete") return NONE;
      const at = tick();
      const doubts = new Map<string, unknown>();
      const values: Fields =
        patch.kind === "cell-update" ? { [patch.field]: patch.value } : (patch.row as Fields);
      for (const [field, value] of Object.entries(values)) {
        const isUnclear = told.has(field) && !isSame(field, told.get(field), value);
        said.set(field, { at, value, isPatch: true, isUnclear });
        queued.set(field, { at, value });
        if (isUnclear) doubts.set(field, told.get(field));
      }
      return doubts;
    },
    answer(rowId, answer, sentAt, base, own) {
      const record = records.get(rowId)!;
      const doubts = disputed(record, answer as Fields, sentAt);
      const at = tick();
      for (const [field, value] of Object.entries(answer)) {
        const isUnclear = doubts.has(field);
        record.said.set(field, {
          at,
          value: isUnclear ? doubts.get(field) : value,
          isUnclear,
        });
        const isChanged =
          own === undefined || field === own || !isSame(field, (base as Fields)[field], value);
        if (isLive() && (isChanged || isUnclear)) record.told.set(field, value);
      }
      const row = { ...latest(rowId), ...answer, ...Object.fromEntries(doubts) } as TRow;
      return { row, disputed: doubts };
    },
    read(rowId, read, startedAt, doubts) {
      const record = records.get(rowId);
      if (record === undefined) return { row: read, disputed: NONE, isOpen: false };
      const { said, told, queued } = record;
      const known = latest(rowId) as Fields | undefined;
      const ignored = disputed(record, read as Fields, startedAt, true);
      for (const [field, value] of Object.entries(read as Fields)) {
        if (ignored.has(field)) continue;
        const last = said.get(field);
        const isPassed = last?.isPatch && last.isUnclear && isSame(field, last.value, value);
        if (told.has(field) && isPassed) told.delete(field);
        else if (
          told.has(field) ||
          (isLive() && doubts && (doubts.has(field) || !isSame(field, known?.[field], value)))
        ) {
          told.set(field, value);
        }
        if (last === undefined || last.at < startedAt) said.set(field, { at: startedAt, value });
        // News, which the grid gets by itself.
        const next = queued.get(field);
        if (next && next.at < startedAt && !isSame(field, next.value, value)) queued.delete(field);
      }
      return {
        row: { ...read, ...Object.fromEntries(ignored) },
        disputed: ignored,
        isOpen: [...ignored.keys()].some((field) => told.has(field)),
      };
    },
    clear() {
      for (const { off } of records.values()) off();
      records.clear();
    },
  };
};
