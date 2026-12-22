/**
 * Decides, field by field, what the answer of a save may write (INV-3 for edits). An answer carries
 * the whole row as the server had it when it handled that save, and it can arrive late. So a value
 * that is newer than the answer stays:
 *
 * 1. a live patch that arrived after the save was sent;
 * 2. the edited field of another save: of a later save of the same cell, or of any save of another
 *    cell that was confirmed after this one was sent;
 * 3. a value that differs from the one at the time of sending, when a row request that started after
 *    the save has been answered since (unless it is what the user saved in that cell before: such a
 *    request only came between two saves);
 * 4. for the fields nobody edited, what the answer of a later save said.
 *
 * Everything else comes from the answer. Time is a counter of events, never a clock.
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
}

interface Note {
  readonly at: number;
  readonly value: unknown;
}

interface RowRecord {
  users: number;
  readonly notes: Map<string, Note>;
  readonly confirmed: Map<string, Note & { readonly seq: number }>;
  /** Values on their way through the patch queue (it is flushed on the next frame). */
  readonly queued: Map<string, unknown>;
  readonly sent: SentSave<unknown>[];
  answeredSeq: number;
  off: () => void;
}

export interface RowLedger<TRow> {
  /** Counts events; every value is larger than the one before. */
  tick(): number;
  /** Follows the patches of a row until the returned function is called. */
  track(rowId: string): () => void;
  /** Registers a save that goes to the server now. Its row has to be tracked until the answer. */
  sent(save: SentSave<TRow>): void;
  /** A patch on its way to the grid. */
  note(patch: LivePatch<TRow>): void;
  requestStarted(id: number): void;
  requestEnded(id: number, answered: boolean): void;
  /** The newest version of a row, including patches that are still queued. */
  latest(rowId: string): TRow | undefined;
  /** The row after this answer; `answer` undefined = the server only said yes. */
  merge(save: SentSave<TRow>, answer: TRow | undefined): TRow;
}

export const createRowLedger = <TRow>(
  api: Pick<GridApi<TRow>, "getRow" | "subscribeRow">,
): RowLedger<TRow> => {
  const records = new Map<string, RowRecord>();
  const started = new Map<number, number>();
  let clock = 0;
  /** When the youngest answered row request was sent. */
  let readAt = 0;
  const tick = (): number => (clock += 1);

  const latest = (rowId: string): TRow | undefined => {
    const row = api.getRow(rowId);
    const queued = records.get(rowId)?.queued;
    return row === undefined || !queued?.size
      ? row
      : ({ ...row, ...Object.fromEntries(queued) } as TRow);
  };

  /** Forgets a row that nobody edits, once the grid has shown the last answer. */
  const drop = (rowId: string): void => {
    const record = records.get(rowId);
    if (record === undefined || record.users > 0) return;
    if (record.queued.size > 0 && api.getRow(rowId) !== undefined) return;
    record.off();
    records.delete(rowId);
  };

  return {
    tick,
    latest,
    track(rowId) {
      let record = records.get(rowId);
      if (record === undefined) {
        const queued = new Map<string, unknown>();
        const shown = (): void => {
          queued.clear();
          drop(rowId);
        };
        record = {
          users: 0,
          notes: new Map(),
          confirmed: new Map(),
          queued,
          sent: [],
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
    sent: (save) => void records.get(save.rowId)?.sent.push(save),
    note(patch) {
      if (patch.kind !== "cell-update" && patch.kind !== "row-update") return;
      const record = records.get(patch.rowId);
      if (record === undefined) return;
      const at = tick();
      const set = (field: string, value: unknown): void => {
        record.notes.set(field, { at, value });
        record.queued.set(field, value);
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
    requestStarted: (id) => void started.set(id, tick()),
    requestEnded(id, answered) {
      const at = started.get(id);
      started.delete(id);
      if (answered && at !== undefined) readAt = Math.max(readAt, at);
    },
    merge(save, answer) {
      const { field: own, sentAt, seq } = save;
      const record = records.get(save.rowId);
      const row = latest(save.rowId) as Fields | undefined;
      const base = save.base as Fields;
      const current = row ?? base;
      const next: Fields = { ...current };

      /** The newer value of a field, when there is one. */
      const newer = (field: string): Note | undefined => {
        const note = record?.notes.get(field);
        const confirmed = record?.confirmed.get(field);
        const overtaken =
          confirmed !== undefined && (field === own ? confirmed.seq > seq : confirmed.at > sentAt);
        const patched = note !== undefined && note.at > sentAt;
        if (overtaken && (!patched || confirmed.at > note.at)) return confirmed;
        if (patched) return note;
        if (row !== undefined && readAt > sentAt && !sameValue(row[field], base[field])) {
          const isOwn =
            field === own &&
            record?.sent.some(
              (other) =>
                other.field === own && other.seq < seq && sameValue(other.value, row[field]),
            );
          if (isOwn !== true) return { at: readAt, value: row[field] };
        }
        return field !== own && record !== undefined && record.answeredSeq > seq
          ? { at: 0, value: current[field] }
          : undefined;
      };

      const said = (answer ?? (own === undefined ? {} : { [own]: save.value })) as Fields;
      const fields =
        answer === undefined ? Object.keys(said) : Object.keys({ ...current, ...said });
      for (const field of fields) {
        const kept = newer(field);
        if (kept !== undefined) next[field] = kept.value;
        else if (field in said) next[field] = said[field];
        else delete next[field];
        if (field === own && (kept === undefined || sameValue(kept.value, said[field]))) {
          const newest = Math.max(seq, record?.confirmed.get(field)?.seq ?? 0);
          record?.confirmed.set(field, { at: tick(), seq: newest, value: next[field] });
        }
      }
      if (record !== undefined && answer !== undefined) {
        record.answeredSeq = Math.max(record.answeredSeq, seq);
      }
      if (row !== undefined) {
        for (const [field, value] of Object.entries(next)) {
          if (!sameValue(row[field], value)) record?.queued.set(field, value);
        }
      }
      return next as TRow;
    },
  };
};
