/**
 * What belongs to the drafts and not to one grid: the text that is not a value yet, the errors, and the
 * requests that create them. It is kept per draft store, so a grid that is made anew (another `gridKey`,
 * a remount) goes on where the last one was: no text is lost, and nothing is sent twice.
 */
import type { DraftStore } from "../draft-store";
import type { LocalText } from "../cell/cell-values";

/** What was typed into one field. It counts while the store has the value that it gave. */
export interface TypedText {
  readonly typed: LocalText;
  readonly written: unknown;
  /** It cannot be read as a value: the store has `null` meanwhile. */
  readonly isBroken: boolean;
}

export type FieldErrors = Readonly<Record<string, string>>;

/** One request to create items. */
export interface CreateFlight<TRow> {
  readonly rows: ReadonlyMap<string, TRow>;
  /** The grid that it was sent from, and its adapter then. */
  readonly from: object;
  readonly controller: AbortController;
  /** Ends the wait for live changes of rows that the answer brings. */
  readonly stopWaiting: () => void;
}

/** The session that is on screen: what it does with an answer. */
export interface DraftHost<TRow> {
  /** Shows the created rows; resolves with how many of them the query hides. */
  show(rows: readonly TRow[], flight: CreateFlight<TRow>): Promise<number | undefined>;
  announce(message: string): void;
  created(rows: readonly TRow[], isLate: boolean): void;
}

export interface DraftDesk<TRow> {
  /** By draft, then by field. */
  readonly texts: Map<string, Map<string, TypedText>>;
  /** Drafts that a create has checked: from then on their errors follow what is typed. */
  readonly checked: Map<string, FieldErrors>;
  /** What the server refused, by field. */
  readonly refused: Map<string, FieldErrors>;
  /** What is to be said of a whole draft. */
  readonly messages: Map<string, string>;
  /** Created by requests that were given up, and sent again since: as each of them sent it. */
  readonly created: Map<string, TRow[]>;
  /** A key for each draft that does not change: a server can use it to create an item once. */
  readonly keys: Map<string, string>;
  /** Created while no session was on screen. */
  unshown: { readonly rows: readonly TRow[]; readonly flight: CreateFlight<TRow> } | undefined;
  /** The create that the drafts wait for. */
  flight: CreateFlight<TRow> | undefined;
  host: DraftHost<TRow> | undefined;
  /** Raised by whatever is not in the store: the sessions compare it. */
  readonly listeners: Set<(draftIds: Iterable<string>) => void>;
  changed(draftIds: Iterable<string>): void;
  forget(draftIds: Iterable<string>): void;
}

const desks = new WeakMap<object, DraftDesk<unknown>>();

export const deskOf = <TRow>(store: DraftStore<TRow>): DraftDesk<TRow> => {
  const known = desks.get(store) as DraftDesk<TRow> | undefined;
  if (known !== undefined) return known;
  const desk: DraftDesk<TRow> = {
    texts: new Map(),
    checked: new Map(),
    refused: new Map(),
    messages: new Map(),
    created: new Map(),
    keys: new Map(),
    unshown: undefined,
    flight: undefined,
    host: undefined,
    listeners: new Set(),
    changed(draftIds) {
      const ids = [...draftIds];
      for (const listener of Array.from(desk.listeners)) listener(ids);
    },
    forget(draftIds) {
      for (const id of draftIds) {
        for (const map of [
          desk.texts,
          desk.checked,
          desk.refused,
          desk.messages,
          desk.created,
          desk.keys,
        ]) {
          map.delete(id);
        }
      }
    },
  };
  desks.set(store, desk as unknown as DraftDesk<unknown>);
  return desk;
};
