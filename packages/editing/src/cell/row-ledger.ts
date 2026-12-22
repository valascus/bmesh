/**
 * What is known of the rows that are being edited: live patches, answered row requests and answered
 * saves, in the order of their events. It decides, field by field, what the answer of a save may
 * write (INV-3 for edits), and where two sources contradict each other in a way that no order
 * explains. Then the row is in doubt and has to be read again.
 *
 * An answer carries the whole row as the server had it when it handled that save, and may be late.
 *
 * - The edited field: the answer holds, unless something else was said about the field while the
 *   save was on its way. Then nobody knows which came last: doubt.
 * - Another field: a patch that arrived after the save was sent is newer (patches come in order, so
 *   the last one is right), and so is the save of that field, if it was confirmed since. A row
 *   request that started after the save and says something else than the answer: doubt.
 *
 * Time is a counter of events, never a clock.
 */
import type { GridApi, LivePatch } from "@bmesh/core";
import { sameValue } from "./cell-values";

type Fields = Record<string, unknown>;

export interface SentSave<TRow> {
  readonly rowId: string;
  /** The field the save edits; undefined for a column without one. */
  readonly field: string | undefined;
  readonly value: unknown;
  readonly seq: number;
  readonly sentAt: number;
  /** The row when the save was sent, with the patches the grid had not shown yet. */
  readonly base: TRow;
  /** Two spellings of one value of the edited field ("12.5", "12.50"). */
  same(a: unknown, b: unknown): boolean;
}

interface Note {
  readonly at: number;
  readonly value: unknown;
}

interface RowRead {
  readonly startedAt: number;
  readonly endedAt: number;
  readonly row: Fields;
}

interface RowRecord {
  users: number;
  readonly notes: Map<string, Note>;
  readonly confirmed: Map<string, Note>;
  readonly reads: RowRead[];
  /** Values on their way through the patch queue (it is flushed on the next frame). */
  readonly queued: Map<string, Note>;
  answeredSeq: number;
  off: () => void;
}

interface MergedRow<TRow> {
  readonly row: TRow;
  /** The grid does not have it, not even in a patch that is still queued. */
  readonly isNew: boolean;
}

export interface RowLedger<TRow> {
  /** Counts events; every value is larger than the one before. */
  tick(): number;
  /** Follows a row until the returned function is called. */
  track(rowId: string): () => void;
  isTracked(rowId: string): boolean;
  /** A patch on its way to the grid. */
  note(patch: LivePatch<TRow>): void;
  /** A row of an answered request that was sent at `startedAt`. */
  rowRead(rowId: string, row: TRow, startedAt: number): void;
  /** The newest version of a row, including patches that are still queued. */
  latest(rowId: string): TRow | undefined;
  /** What a patch said last about a field. */
  noteOf(rowId: string, field: string | undefined): unknown;
  /** The row after this answer; `answer` undefined = the server only said yes. */
  merge(
    save: SentSave<TRow>,
    answer: TRow | undefined,
  ): MergedRow<TRow> & { readonly isDoubtful: boolean };
  /** A row as it was read at `startedAt`, with everything that was said since. */
  absorb(rowId: string, row: TRow, startedAt: number): MergedRow<TRow>;
}

const MAX_READS = 20;

export const createRowLedger = <TRow>(
  api: Pick<GridApi<TRow>, "getRow" | "subscribeRow">,
): RowLedger<TRow> => {
  const records = new Map<string, RowRecord>();
  let clock = 0;
  const tick = (): number => (clock += 1);

  const latest = (rowId: string): TRow | undefined => {
    const row = api.getRow(rowId);
    const queued = records.get(rowId)?.queued;
    if (row === undefined || !queued?.size) return row;
    const next: Fields = { ...(row as Fields) };
    for (const [field, { value }] of queued) next[field] = value;
    return next as TRow;
  };

  /** Forgets a row that nobody edits, once the grid has shown the last answer. */
  const drop = (rowId: string): void => {
    const record = records.get(rowId);
    if (record === undefined || record.users > 0) return;
    if (record.queued.size > 0 && api.getRow(rowId) !== undefined) return;
    record.off();
    records.delete(rowId);
  };

  /** Remembers what `next` changes until the grid shows it; false when it changes nothing. */
  const queue = (record: RowRecord | undefined, row: Fields | undefined, next: Fields): boolean => {
    if (row === undefined) return true;
    let isNew = false;
    for (const [field, value] of Object.entries(next)) {
      if (sameValue(row[field], value)) continue;
      isNew = true;
      record?.queued.set(field, { at: tick(), value });
    }
    return isNew;
  };

  return {
    tick,
    latest,
    isTracked: (rowId) => records.has(rowId),
    noteOf: (rowId, field = "") => records.get(rowId)?.notes.get(field)?.value,
    track(rowId) {
      let record = records.get(rowId);
      if (record === undefined) {
        const queued = new Map<string, Note>();
        const shown = (): void => {
          queued.clear();
          drop(rowId);
        };
        record = {
          users: 0,
          notes: new Map(),
          confirmed: new Map(),
          reads: [],
          queued,
          answeredSeq: 0,
          off: api.subscribeRow(rowId, shown),
        };
        records.set(rowId, record);
      }
      const own = record;
      own.users += 1;
      let done = false;
      return () => {
        if (done) return;
        done = true;
        own.users -= 1;
        if (records.get(rowId) === own) drop(rowId);
      };
    },
    note(patch) {
      if (patch.kind === "group-update" || patch.kind === "row-move") return;
      const record = records.get(patch.rowId);
      if (record === undefined) return;
      const at = tick();
      if (patch.kind === "row-delete" || patch.kind === "row-insert") {
        // Whatever was on its way to the row before is over; an insert says all of its fields.
        record.queued.clear();
        if (patch.kind === "row-delete") return;
        for (const [field, value] of Object.entries(patch.row as Fields)) {
          record.notes.set(field, { at, value });
        }
        return;
      }
      const set = (field: string, value: unknown): void => {
        record.notes.set(field, { at, value });
        record.queued.set(field, { at, value });
      };
      if (patch.kind === "cell-update") {
        set(patch.field, patch.value);
        return;
      }
      // A row patch says something new only about the fields that it changes: from what the grid
      // shows, or from what an earlier patch said that the grid may not show yet.
      const before = latest(patch.rowId) as Fields | undefined;
      for (const [field, value] of Object.entries(patch.row as Fields)) {
        const note = record.notes.get(field);
        const isNews =
          before === undefined ||
          !sameValue(before[field], value) ||
          (note !== undefined && !sameValue(note.value, value));
        if (isNews) set(field, value);
      }
    },
    rowRead(rowId, row, startedAt) {
      const record = records.get(rowId);
      if (record === undefined) return;
      // The row was unloaded with a patch in the queue: this answer is newer than that patch.
      for (const [field, { at }] of record.queued) {
        if (at < startedAt) record.queued.delete(field);
      }
      record.reads.push({ startedAt, endedAt: tick(), row: row as Fields });
      if (record.reads.length > MAX_READS) record.reads.shift();
    },
    merge(save, answer) {
      const { field: own, sentAt, seq } = save;
      const record = records.get(save.rowId);
      const row = latest(save.rowId) as Fields | undefined;
      const base = save.base as Fields;
      const current = row ?? base;
      const next: Fields = { ...current };
      let isDoubtful = false;
      const said = (answer ?? (own === undefined ? {} : { [own]: save.value })) as Fields;
      const reads = record?.reads.filter(({ endedAt }) => endedAt > sentAt) ?? [];
      const noteOf = (field: string): Note | undefined => {
        const note = record?.notes.get(field);
        return note !== undefined && note.at > sentAt ? note : undefined;
      };

      const others = answer === undefined ? [] : Object.keys({ ...current, ...said });
      for (const field of others) {
        if (field === own) continue;
        const confirmed = record?.confirmed.get(field);
        const note = noteOf(field);
        if (confirmed !== undefined && confirmed.at > sentAt) {
          next[field] = note !== undefined && note.at > confirmed.at ? note.value : confirmed.value;
        } else if (note !== undefined) {
          next[field] = note.value;
        } else if (record !== undefined && record.answeredSeq > seq) {
          continue; // a later save was answered already: it knew more
        } else {
          const read = reads.filter(({ startedAt }) => startedAt > sentAt).at(-1)?.row;
          if (read !== undefined && !sameValue(read[field], said[field])) {
            next[field] = read[field];
            isDoubtful = true;
          } else if (field in said) next[field] = said[field];
          else delete next[field];
        }
      }
      if (own !== undefined) {
        const value = own in said ? said[own] : save.value;
        const note = noteOf(own);
        const contradicted =
          (note !== undefined && !save.same(note.value, value)) ||
          reads.some(
            ({ startedAt, row: read }) =>
              !save.same(read[own], value) &&
              // A request from before the save may well say what was there before it.
              (startedAt > sentAt || !save.same(read[own], base[own])),
          );
        if (contradicted) isDoubtful = true;
        next[own] = value;
        if (!isDoubtful) record?.confirmed.set(own, { at: tick(), value });
      }
      if (record !== undefined && answer !== undefined) {
        record.answeredSeq = Math.max(record.answeredSeq, seq);
      }
      // In doubt nothing is handed over: the read is.
      return { row: next as TRow, isNew: !isDoubtful && queue(record, row, next), isDoubtful };
    },
    absorb(rowId, read, startedAt) {
      const record = records.get(rowId);
      const next: Fields = { ...(read as Fields) };
      for (const source of [record?.confirmed, record?.notes]) {
        for (const [field, { at, value }] of source ?? []) {
          const other = source === record?.notes ? record?.confirmed.get(field) : undefined;
          if (at > startedAt && !(other !== undefined && other.at > at)) next[field] = value;
        }
      }
      return {
        row: next as TRow,
        isNew: queue(record, latest(rowId) as Fields | undefined, next),
      };
    },
  };
};
