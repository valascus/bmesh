/**
 * What was said about the rows that are edited, and when. Everything that says something about a row
 * goes through here: the answer of a save, a row that was read (by itself or with a refresh), and a
 * live patch. None of them says what it is older than, so these are the rules of the whole session:
 *
 * A. Every confirmed answer is handed to the grid, also when the grid shows it already: core puts it
 *    over older patches in its queue and over the answers that were asked for before it. Not when the
 *    grid heard of the save already (its echo, or a read since), and no request is out.
 * B. What was read counts only if nothing else was said since it was asked for, and no save of the
 *    cell was out in between. Otherwise it is ignored, and read again if a doubt depends on it.
 * C. While a request may still be stored, nothing that is read settles its cell. It stays marked until
 *    the request has answered, or the user decides.
 * D. What cannot be put in order is a doubt: the cell is marked and the row is read again.
 *
 * `disputed` is A, B and D in one question: was something else said about these fields since? The
 * session adds what only a cell knows: its requests that are still out (`quietSince`).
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
   * What an answer or the end of a doubt told, and no live patch yet: a patch that says something else may be older. Gone
   * once a read and the last patch agree.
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
   * The answer of a save of `own` that was sent at `sentAt`. `row` is what the grid gets; not `isNew`
   * when the grid has it all, because its echo or a read was faster.
   */
  answer(
    rowId: string,
    said: Partial<TRow>,
    sentAt: number,
    own: string | undefined,
  ): { readonly row: TRow; readonly isNew: boolean; readonly disputed: Disputed };
  /** A row that was asked for at `startedAt`, perhaps to end a doubt; false when it does not count. */
  read(rowId: string, row: TRow, startedAt: number, isForDoubt: boolean): boolean;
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
    answer(rowId, answer, sentAt, own = "") {
      const record = records.get(rowId)!;
      // Both: the grid can have another value in its queue, or have dropped the queue when it stopped.
      const known = [api.getRow(rowId), latest(rowId)] as (Fields | undefined)[];
      const doubts = disputed(record, answer as Fields, sentAt);
      const row: Record<string, unknown> = { ...known[1], ...answer };
      const at = tick();
      // Heard of since: the grid has it. Else an older patch can be in its queue, also one from before
      // this row was followed.
      let isNew = (record.said.get(own)?.at ?? 0) < sentAt;
      for (const [field, value] of Object.entries(answer)) {
        const isNews = known.some((each) => !each || !sameValue(each[field], value));
        const isUnclear = doubts.has(field);
        if (isUnclear) row[field] = doubts.get(field);
        else isNew ||= isNews;
        record.said.set(field, { at, value: row[field], isUnclear });
        if (isLive()) record.told.set(field, value);
      }
      return { row: row as TRow, isNew, disputed: doubts };
    },
    read(rowId, row, startedAt, isForDoubt) {
      const record = records.get(rowId);
      if (record === undefined) return true;
      const values = row as Fields;
      if (disputed(record, values, startedAt, true).size > 0) return false;
      const { said, told, queued } = record;
      for (const [field, value] of Object.entries(values)) {
        const last = said.get(field);
        if (told.has(field) || (isForDoubt && isLive())) {
          if (last?.isPatch && isSame(field, last.value, value)) told.delete(field);
          else told.set(field, value);
        }
        if (last === undefined || last.at < startedAt) said.set(field, { at: startedAt, value });
        // News, which the grid gets by itself.
        const next = queued.get(field);
        if (next && next.at < startedAt && !isSame(field, next.value, value)) queued.delete(field);
      }
      return true;
    },
    clear() {
      for (const { off } of records.values()) off();
      records.clear();
    },
  };
};
