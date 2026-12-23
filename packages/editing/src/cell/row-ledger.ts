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
}

interface Queued extends Said {
  readonly wasShown: boolean;
}

interface RowRecord {
  /** The last thing said about each field. */
  readonly said: Map<string, Said>;
  /**
   * What a save changed, as far as it was told. A patch that says something else may be older, also
   * when one that says the same came before it: that need not have been the echo. Gone once such a
   * patch was confirmed by a read: then the patches have passed the save, and later ones are news.
   */
  readonly told: Map<string, Said>;
  /** On its way through the grid's queue of patches, which is flushed on the next frame. */
  readonly queued: Map<string, Queued>;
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
  /** This value of the field is on its way to the grid, or waits for the user to apply it. */
  isWaiting(rowId: string, field: string, value: unknown): boolean;
  /**
   * The patch says nothing that the grid does not have, or gets with the answer of a save of `own` that
   * is on its way: it is an echo.
   */
  isEcho(patch: LivePatch<TRow>, own: string | undefined): boolean;
  /**
   * While live changes wait the grid shows `previousValue` until the user applies. That of a late echo is
   * the value from before the save, and it can come while the row is not loaded, so that `isEcho` cannot
   * tell: here it gets what the save told. When nothing else is new in it, it is the save's own.
   */
  withSaved(patch: LivePatch<TRow>): LivePatch<TRow>;
  /** A patch of the adapter, that goes to the grid unless it `isEcho`; returns what it puts in doubt. */
  patch(patch: LivePatch<TRow>, isEcho: boolean): Disputed;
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
  /** Forgets the rows that no save told anything of, but for these. */
  trim(isUsed: (rowId: string) => boolean): void;
  clear(): void;
}

const NONE: Disputed = new Map();

/** What a patch says of the fields of its row. */
export const valuesOf = <TRow>(
  patch: Extract<LivePatch<TRow>, { kind: "cell-update" | "row-update" | "row-insert" }>,
): Fields =>
  patch.kind === "cell-update" ? { [patch.field]: patch.value } : (patch.row as Fields);

export const createRowLedger = <TRow>(
  api: Pick<GridApi<TRow>, "getRow" | "subscribeRow">,
  /** Two spellings of one value ("12.5", "12.50"). */
  sameIn: (field: string, a: unknown, b: unknown) => boolean,
): RowLedger<TRow> => {
  const records = new Map<string, RowRecord>();
  let clock = 0;
  const tick = (): number => (clock += 1);
  const isSame = (field: string, a: unknown, b: unknown): boolean =>
    sameValue(a, b) || sameIn(field, a, b);

  /** Two statements are kept of a field, the last one and what a save told: either can disagree. */
  const disputed = (record: RowRecord, values: Fields, since: number): Disputed => {
    const found = new Map<string, unknown>();
    for (const each of [record.said, record.told]) {
      for (const [field, { at, value }] of each) {
        if (at > since && field in values && !isSame(field, value, values[field])) {
          found.set(field, value);
        }
      }
    }
    return found;
  };

  /**
   * What the grid does not show yet. A row that is not loaded can still be on screen, as it was. When it
   * showed the same before (`wasShown`), only a write (`isWritten`) tells: until then an older answer
   * can land, or an older patch of the queue.
   */
  const waiting = (rowId: string, isWritten = false): Map<string, Queued> | undefined => {
    const row = api.getRow(rowId) as Fields | undefined;
    const queued = records.get(rowId)?.queued;
    for (const [field, { value, wasShown }] of queued ?? []) {
      const isSeen = row !== undefined && sameValue(row[field], value);
      if (isSeen && (isWritten || !wasShown)) queued!.delete(field);
    }
    return queued;
  };
  const enqueue = (
    rowId: string,
    fields: Fields,
    at: number,
    by?: LivePatch<TRow>["kind"],
  ): void => {
    const isPatch = by !== undefined;
    const isInsert = by === "row-insert";
    const row = api.getRow(rowId) as Fields | undefined;
    for (const [field, value] of Object.entries(fields)) {
      // Core does not tell of a row that was inserted.
      const wasShown = !isInsert && row !== undefined && sameValue(row[field], value);
      records.get(rowId)?.queued.set(field, { at, value, wasShown, isPatch });
    }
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
    queue: (rowId, fields, at) => enqueue(rowId, fields as Fields, at),
    follow(rowId) {
      if (records.has(rowId)) return;
      const off = api.subscribeRow(rowId, () => void waiting(rowId, true));
      records.set(rowId, { said: new Map(), told: new Map(), queued: new Map(), off });
    },
    isWaiting(rowId, field, value) {
      const next = waiting(rowId)?.get(field);
      const row = api.getRow(rowId) as Fields | undefined;
      return (
        next !== undefined && isSame(field, next.value, value) && !sameValue(row?.[field], value)
      );
    },
    isEcho(patch, own) {
      if (patch.kind !== "cell-update" && patch.kind !== "row-update") return false;
      const said = records.get(patch.rowId)?.said;
      const queued = waiting(patch.rowId);
      const row = api.getRow(patch.rowId) as Fields | undefined;
      if (said === undefined || row === undefined) return false;
      return Object.entries(valuesOf(patch)).every(([field, value]) => {
        if (field === own) return true;
        // What the session handed over may not have been heard: the grid was stopped.
        const next = queued?.get(field);
        if (!isSame(field, next?.isPatch ? next.value : row[field], value)) return false;
        // Without a save on its way it has to be said, or an older patch could be in the grid's queue.
        const last = said.get(field);
        return own !== undefined || (last !== undefined && isSame(field, last.value, value));
      });
    },
    withSaved(patch) {
      if (patch.kind !== "cell-update" && patch.kind !== "row-update") return patch;
      const record = records.get(patch.rowId);
      const isTold = ([field, value]: [string, unknown]): boolean =>
        [record?.told.get(field), record?.said.get(field)].every(
          (each) => each !== undefined && isSame(field, each.value, value),
        );
      if (patch.kind === "cell-update") {
        if (!isTold([patch.field, patch.value])) return patch;
        return { ...patch, previousValue: patch.value, origin: "save" };
      }
      const values = Object.entries(patch.row as Fields);
      const saved = values.filter(isTold);
      if (saved.length === 0) return patch;
      const previousRow = { ...patch.previousRow, ...Object.fromEntries(saved) } as TRow;
      const isNews = values.some(
        ([field, value]) => !sameValue((previousRow as Fields)[field], value),
      );
      return { ...patch, previousRow, ...(isNews ? {} : { origin: "save" as const }) };
    },
    patch(patch, isEcho) {
      if (patch.kind === "group-update" || patch.kind === "row-move") return NONE;
      const record = records.get(patch.rowId);
      if (record === undefined || patch.kind === "row-delete") return NONE;
      const { said, told } = record;
      const at = tick();
      const doubts = new Map<string, unknown>();
      const values = valuesOf(patch);
      const before = latest(patch.rowId) as Fields | undefined;
      if (!isEcho) enqueue(patch.rowId, values, at, patch.kind);
      for (const [field, value] of Object.entries(values)) {
        said.set(field, { at, value, isPatch: true });
        const known = told.get(field);
        if (known && !isSame(field, known.value, value)) doubts.set(field, known.value);
      }
      // One picture of the row: when one field may be from before a save, so may what else it changes.
      if (doubts.size > 0 && before) {
        for (const [field, value] of Object.entries(values)) {
          if (doubts.has(field) || isSame(field, before[field], value)) continue;
          doubts.set(field, before[field]);
        }
      }
      return doubts;
    },
    answer(rowId, answer, sentAt, base, own) {
      const record = records.get(rowId)!;
      const doubts = disputed(record, answer as Fields, sentAt);
      const at = tick();
      for (const [field, value] of Object.entries(answer)) {
        const isDisputed = doubts.has(field);
        record.said.set(field, { at, value: isDisputed ? doubts.get(field) : value });
        const isChanged =
          own === undefined || field === own || !isSame(field, (base as Fields)[field], value);
        if (isChanged || isDisputed) record.told.set(field, { at, value });
      }
      const row = { ...latest(rowId), ...answer, ...Object.fromEntries(doubts) } as TRow;
      return { row, disputed: doubts };
    },
    read(rowId, read, startedAt, doubts) {
      const record = records.get(rowId);
      if (record === undefined) return { row: read, disputed: NONE, isOpen: false };
      const { said, told, queued } = record;
      const known = latest(rowId) as Fields | undefined;
      const ignored = disputed(record, read as Fields, startedAt);
      for (const [field, value] of Object.entries(read as Fields)) {
        if (ignored.has(field)) continue;
        const last = said.get(field);
        const save = told.get(field);
        // Of a row that is not loaded nothing is known but what was said.
        const isNews = known
          ? !isSame(field, known[field], value)
          : last !== undefined && !isSame(field, last.value, value);
        const isPassed =
          save !== undefined &&
          last?.isPatch &&
          isSame(field, last.value, value) &&
          !isSame(field, save.value, value);
        if (isPassed) told.delete(field);
        else if (save !== undefined || (doubts && (doubts.has(field) || isNews))) {
          told.set(field, { at: startedAt, value });
        }
        if (last === undefined || last.at < startedAt) said.set(field, { at: startedAt, value });
        // News, which the grid gets by itself; or what it shows, asked for after the write.
        const next = queued.get(field);
        const isOlder = next !== undefined && next.at < startedAt;
        if (isOlder && (next.wasShown || !isSame(field, next.value, value))) queued.delete(field);
      }
      // The grid keeps what it has there: what was said since can itself be from before that.
      const kept = [...ignored].map(([field, value]) => [field, known ? known[field] : value]);
      return {
        row: { ...read, ...Object.fromEntries(kept) },
        disputed: ignored,
        isOpen: [...ignored.keys()].some((field) => told.has(field)),
      };
    },
    trim(isUsed) {
      for (const [rowId, { told, off }] of records) {
        if (told.size > 0 || isUsed(rowId)) continue;
        off();
        records.delete(rowId);
      }
    },
    clear() {
      for (const { off } of records.values()) off();
      records.clear();
    },
  };
};
