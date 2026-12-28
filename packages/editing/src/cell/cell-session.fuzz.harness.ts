/**
 * What `cell-session.fuzz.test.ts` (cells) and `cell-places.fuzz.test.ts` (rows of a long list) run: random
 * sequences against an independent model of the server and of the user, compared after every
 * step:
 *
 * - A cell without a mark shows what the server has: a value from the time of the last thing the grid
 *   was told about that cell, or later. The user's own writes always count as told, whatever became
 *   of their answers. Only a write of someone else that nothing reported yet may be missing.
 * - Nothing is sent that the user did not commit, and one save of a cell at a time.
 * - What the user entered stays somewhere (editor, mark or list) until it is saved or they drop it,
 *   and its mark says what became of it.
 * - "Saved" is said only of a value that the server stored, and that is on screen.
 * - What `getRow` gives an action, the counts and the totals of the groups agree with the cells: with
 *   nothing on its way they are the server's.
 *
 * Every state that matters is counted, and has to come up. At rest, after one refresh, the grid equals the server. `BMESH_EDIT_SEED` runs one seed,
 * `BMESH_EDIT_RUNS` more of them.
 */
import { vi } from "vitest";
import {
  editSeamsOf,
  gridError,
  Operator,
  type ColumnDef,
  type GroupRow,
  type LivePatch,
  type Query,
} from "@bmesh/core";
import { isEditingEntry } from "./entry.harness";
import {
  itemColumns,
  mountCells,
  type CellHarness,
  type Item,
  type PendingSave,
} from "./cell.harness";
import { internalOf } from "../internal-api";

export const RUNS = Number(process.env.BMESH_EDIT_RUNS ?? 400);
/** A long list takes longer: the suite runs a quarter of them. */
export const LIST_RUNS = process.env.BMESH_EDIT_RUNS === undefined ? RUNS / 4 : RUNS;
export const ONE = process.env.BMESH_EDIT_SEED;
/** `BMESH_EDIT_FROM=20001` starts there, for seeds that nobody has run yet. */
export const FROM = Number(process.env.BMESH_EDIT_FROM ?? 1);
/** `BMESH_EDIT_TRACE=r1.amount` logs that cell after every step. */
const TRACE = process.env.BMESH_EDIT_TRACE;
const STEPS = 70;
/** Few rows: what happens to one cell has to overlap. */
const ROWS = 3;
const FIELDS = ["name", "amount", "due", "status"] as const;
type FieldName = (typeof FIELDS)[number];
/** Two more: one that shows the field of another column, and one that has no field of its own. */
const COLUMNS = [...FIELDS, "payable", "alias"] as const;
type ColumnName = (typeof COLUMNS)[number];
const SOURCE: Readonly<Record<ColumnName, FieldName>> = {
  name: "name",
  amount: "amount",
  due: "due",
  status: "status",
  payable: "amount",
  alias: "name",
};
const sourceOf = (key: string): FieldName => SOURCE[key.split(".")[1] as ColumnName];
/** The cells that show a field. */
const cellsOf = (rowId: string, field: FieldName): string[] =>
  COLUMNS.filter((column) => SOURCE[column] === field).map((column) => `${rowId}.${column}`);
const columns: readonly ColumnDef<Item>[] = [
  ...itemColumns,
  { ...itemColumns.find(({ id }) => id === "amount")!, id: "payable", header: "Payable" },
  {
    id: "alias",
    type: "custom",
    header: "Alias",
    editable: true,
    valueGetter: (row: Item) => row.name,
  } as ColumnDef<Item>,
];

const random = (seed: number): ((below: number) => number) => {
  let state = seed + 0x6d2b79f5;
  return (below) => {
    state = Math.imul(state ^ (state >>> 15), state | 1);
    state ^= state + Math.imul(state ^ (state >>> 7), state | 61);
    return ((state ^ (state >>> 14)) >>> 0) % below;
  };
};

/** The server: every value a cell ever had, with the time from which it had it. */
interface Version {
  readonly at: number;
  readonly value: string | null;
}

/** What the user entered in one cell and what is known to have become of it. */
interface Entered {
  /** Not sent: interrupted, or not valid. */
  draft?: string | undefined;
  /** An async check of a committed value is running. */
  checking?: string | undefined;
  /** The newest committed value. */
  sent?: { value: string; failed: boolean; waits: boolean } | undefined;
}

/** The states the sequences have to reach, and how often they did. */
export const STATES = [
  "draft",
  "saving",
  "error",
  "unknown",
  "saved, not shown yet",
  "outside the filter",
  "one save waits behind another",
  "a check is running",
  "listed: not on screen",
  "listed: the adapter was replaced",
  "deleted under its editor",
  "moved under its editor",
  "changed under its editor",
  "a late patch after the answer",
  "a failed refresh with something unsaved",
  "a draft in another locale",
  "a value of a custom editor",
  "the server changed another field with a save",
  "answers of one row in the other order",
  "a lost save is stored later",
  "a slow read over a later save",
  "the user gives up waiting",
  "a failed read of the groups",
  "changed by someone else",
  "a save that timed out",
  "the late answer of such a save",
  "someone else wrote during the save",
  "a frozen adapter",
  "said Saved",
  "a query loads after a save",
  "a colleague's changes of two fields in turn",
  "what waits is applied",
  "applied under an open editor",
  "a save while changes wait",
  "groups compared at rest",
  "rows compared at rest",
] as const;
/** Grids that took the place of another one: over the same source, and over another one. */
export const renewed = { same: 0, other: 0 };
/** Adapters with another `sourceId`, on the same grid. */
export const swapped = { other: 0 };
/** `deferred`: live changes wait until the user applies them. */
type Mode = "polled" | "live" | "deferred";
export const reached = new Map<string, number>();
const reach = (state: (typeof STATES)[number]): void =>
  void reached.set(state, (reached.get(state) ?? 0) + 1);

/** Requests that fail, from numbers of their own: a seed without them stays what it was. */
const luckOf = (seed: number): ((below: number) => number) => random(seed + 0x2f6e2b1);
/** At rest the grid asks for nothing, whatever failed before (INV-1). */
const restless = async (h: CellHarness): Promise<string | undefined> => {
  await h.settle();
  const before = h.requests.length + h.grouped.length;
  for (let i = 0; i < 3; i += 1) await h.settle();
  const asked = h.requests.length + h.grouped.length - before;
  return asked === 0 ? undefined : `${asked} requests at rest`;
};

/** The grid shows that a page on screen failed, or that all of them did (INV-15). */
const saysFailed = (state: ReturnType<CellHarness["api"]["getSnapshot"]>["queryState"]): boolean =>
  state.kind === "error" || ("blockError" in state && state.blockError !== undefined);

export const run = async (seed: number, mode: Mode, fails = false): Promise<string[]> => {
  const live = mode !== "polled";
  const isDeferred = mode === "deferred";
  const next = random(seed);
  const pick = <T>(items: readonly T[]): T => items[next(items.length)]!;
  const verdicts: { settle(message?: string): void }[] = [];
  const checksNames = next(3) === 0;
  const frozen = next(8) === 0;
  if (frozen) reach("a frozen adapter");
  const afterEdit = next(2) === 0 ? "hold" : "move";
  const isNamed = seed % 2 === 1;
  /** Of numbers of its own: the seeds that were found stay what they were. */
  const toOther = random(seed + 0x51ed270);
  const h: CellHarness = await mountCells({
    rows: ROWS,
    live,
    frozen,
    deferred: isDeferred,
    isNamed,
    columns,
    sources: { payable: "amount", alias: "name" },
    editors: { alias: { kind: "text" } },
    afterEdit,
    ...(checksNames
      ? {
          validateCell: (_value: unknown, _row: Item, columnId: string) =>
            columnId === "name"
              ? new Promise<string | undefined>(
                  (resolve) => void verdicts.push({ settle: resolve }),
                )
              : undefined,
        }
      : {}),
  });
  h.server.stream = live && next(4) > 0; // some servers do not echo a write to its writer

  const log: string[] = [];
  const problems: string[] = [];
  const history = new Map<string, Version[]>();
  /** Until when the grid was told about a cell: by the user's own writes, and by live patches. */
  const own = new Map<string, number>();
  const told = new Map<string, number>();
  const answered = new Map<string, number>();
  /** Since the last frame: core reads the rows again, and drops the patches of that frame. */
  let isInvalidated = false;
  /** Patches that wait until the user applies them. */
  let waitingTold: [string, number][] = [];
  /** What becomes of the edits of a row whose delete waits. */
  const leaving = new Map<string, () => void>();
  /** Patches on their way through the frame. */
  let arriving: [string, number][] = [];
  const entered = new Map<string, Entered>();
  const committed = new Set<string>();
  const handledAt = new Map<PendingSave, number>();
  const seenSaves = new Set<PendingSave>();
  const handled = new Map<PendingSave, Item>();
  /** Texts that lost their cell when the adapter was replaced. */
  const orphans: {
    key: string;
    text: string;
    save: PendingSave | undefined;
    late?: PendingSave;
  }[] = [];
  const orphanSaves = new Set<PendingSave>();
  /** Every save of an adapter that was replaced. */
  const oldSaves = new Set<PendingSave>();
  /** Grids that went for one with another source: what they still send is as if someone else did. */
  const leftGrids = new Set<number>();
  /** What such a grid had not sent yet, and may send. */
  const leftValues = new Set<string>();
  /** On their way when the same grid got the adapter of another source. */
  const leftSaves = new Set<PendingSave>();
  const isLeft = (save: PendingSave): boolean => leftGrids.has(save.grid) || leftSaves.has(save);
  /** Saves that were given up, and what they were for. */
  const lateSaves = new Map<PendingSave, Entered["sent"]>();
  /** What the screen has: `@bmesh/react` writes a row when it changes; not while it is not loaded. */
  const painted = new Map<string, string | null>();
  const paint = (rowId: string): void => {
    const row = h.api.getRow(rowId);
    if (row !== undefined)
      for (const column of COLUMNS) painted.set(`${rowId}.${column}`, row[SOURCE[column]]);
  };
  const paintAll = (): void => {
    for (let i = 0; i < ROWS; i += 1) h.api.subscribeRow(`r${i}`, () => paint(`r${i}`));
  };
  paintAll();
  /** Saves that were lost before the server had them. */
  const stray: PendingSave[] = [];
  /** What the server changed besides the value of a save: told with its answer. */
  const besides = new Map<PendingSave, { readonly field: FieldName; readonly at: number }>();
  /** Every value that someone else, or a rule of the server, gave a cell. */
  const others = new Set<string>();
  /** Something happened on the server that nobody told the grid. */
  let isBehind = false;
  /** The deliveries that go with `h.delayed`. */
  const late: (() => void)[] = [];
  let isGerman = false;
  /** Text of the screen, or typed text, as the server would write it. */
  const plain = (text: string): string =>
    isGerman && /^[\d.,£\s]+$/.test(text)
      ? text.replace(/[£.\s]/g, "").replace(",", ".")
      : text.replace(/[£,]/g, "");
  let clock = 0;
  let counter = 0;
  let grouped = false;

  const keyOf = (rowId: string, field: string): string => `${rowId}.${field}`;
  const record = (row: Item): void => {
    for (const field of FIELDS) {
      if (history.get(keyOf(row.id, field))?.at(-1)?.value === row[field]) continue;
      clock += 1;
      for (const key of cellsOf(row.id, field)) {
        history.set(key, [...(history.get(key) ?? []), { at: clock, value: row[field] }]);
      }
    }
  };
  const byOthers = (rowId: string, field: FieldName, value: string | null): void => {
    for (const key of cellsOf(rowId, field)) others.add(`${key}=${value}`);
  };
  for (const row of h.server.rows) record(row);
  const of = (key: string): Entered => {
    let entry = entered.get(key);
    if (entry === undefined) entered.set(key, (entry = {}));
    return entry;
  };

  const valueFor = (field: FieldName): string => {
    counter += 1;
    if (field === "status") return pick(["open", "matched"]);
    if (field === "due") return `2026-0${1 + next(9)}-${10 + next(19)}`;
    const isPooled = next(2) === 0; // values come back
    if (field === "amount") {
      if (next(6) === 0) return `${counter}.123`; // not valid: too many decimals
      return isPooled ? `${next(3)}.50` : `${1000 + counter}.25`;
    }
    return isPooled ? pick(["A", "B"]) : `N${counter}`;
  };
  /**
   * Rows that were deleted or inserted since the last frame. While a query loads core applies neither,
   * and a new value in the same batch goes with the insert: the copy on screen stays as it was.
   */
  const churned = new Set<string>();
  /** Deleted, as far as the grid heard: a copy can stay on screen until the query has loaded. */
  const gone = new Set<string>();
  const isValid = (text: string): boolean => !/\.\d{3}/.test(text);
  const shownOn = (key: string): string | null => {
    const [rowId, column] = key.split(".") as [string, ColumnName];
    const { marks } = h.session.getView();
    const saved = marks.find((m) => m.rowId === rowId && m.columnId === column);
    if (saved) return plain(saved.text);
    // A new query keeps the rows of the last one on screen, also when they are not loaded any more.
    const row = h.api.getRow(rowId);
    return row === undefined ? (painted.get(key) ?? null) : row[SOURCE[column]];
  };
  /** What `getEditing` says of cells; it ends with what is listed from before a change of the adapter. */
  const editing = (): ReturnType<CellHarness["session"]["getEditing"]> => {
    const all = h.session.getEditing();
    const lost = h.session.getView().hidden.filter(({ id }) => id.startsWith("lost:"));
    const listed = all.slice(all.length - lost.length);
    if (lost.some(({ rowId, phase }, i) => listed[i]?.rowId !== rowId || listed[i].phase !== phase))
      problems.push("what is listed as not saved is not in getEditing");
    if (lost.some(({ rowId }) => !h.session.isDirty(rowId))) problems.push("listed, and not dirty");
    return all.slice(0, all.length - lost.length);
  };
  const phaseOn = (key: string): string | undefined =>
    editing().find((c) => keyOf(c.rowId, c.columnId) === key)?.phase;
  const flightOn = (key: string): PendingSave | undefined =>
    h.saves.find((s) => !isGivenUp(s) && keyOf(s.request.rowId, s.request.columnId) === key);
  const isGivenUp = (save: PendingSave): boolean =>
    isLeft(save) || orphanSaves.has(save) || lateSaves.has(save);
  const isVisible = (rowId: string): boolean =>
    h.api.getSnapshot().rowIdByIndex.includes(rowId) ||
    internalOf(h.api)._displayRows().indexOf(rowId) !== undefined;

  // ── The user ──

  /** The text in the open editor, once typed. */
  let typed: { key: string; text: string; raw: string; checking: boolean } | undefined;
  /** An editor keeps the locale it was opened with. */
  const locales = new Map<number, boolean>();
  const openedInGerman = (): boolean => {
    const { editor } = h.session.getView();
    if (editor === undefined) return isGerman;
    if (!locales.has(editor.id)) locales.set(editor.id, isGerman);
    return locales.get(editor.id)!;
  };
  const openKey = (): string | undefined => {
    const { editor } = h.session.getView();
    return editor && keyOf(editor.rowId, editor.columnId);
  };
  /** The user committed `text`: what must become of it. */
  const accept = (
    key: string,
    text: string,
    known: readonly (string | null)[],
    waits: boolean,
  ): void => {
    const entry = of(key);
    entry.draft = undefined;
    entry.checking = undefined;
    committed.add(`${key}=${text}`);
    if (entry.sent && !entry.sent.failed) {
      if (entry.sent.value === text) return; // on its way already
    } else if (!entry.sent && known.includes(text) && phaseOn(key) === undefined) {
      return; // no change: the cell showed it, or the server has it
    }
    entry.sent = { value: text, failed: false, waits };
  };
  /** The newest value the grid was told of; a frame may still have to pass until it shows. */
  const toldValue = (key: string): string | null | undefined => {
    const times = arriving.filter(([each]) => each === key).map(([, at]) => at);
    const at = Math.max(0, ...times, answered.get(key) ?? 0, told.get(key) ?? 0);
    if (at === 0) return undefined;
    return history
      .get(key)!
      .filter((version) => version.at <= at)
      .at(-1)!.value;
  };
  /** Before the act: what the model needs of the cell the editor is on. */
  const beforeCommit = () => {
    const key = openKey();
    if (key === undefined) return undefined;
    const entry = of(key);
    const text = typed?.key === key ? typed.text : (entry.draft ?? entry.sent?.value);
    const [rowId] = key.split(".") as [string];
    const row = h.api.getRow(rowId);
    const field = sourceOf(key);
    return {
      key,
      text,
      isTyped: typed?.key === key,
      isUnsent: entry.draft !== undefined || entry.sent?.failed === true,
      hasFlight: flightOn(key) !== undefined,
      known: [
        toldValue(key) ?? null,
        savedOver.get(key) ?? null,
        // Of a row that went meanwhile: what the user saw when the editor opened.
        row === undefined ? (h.session.getView().editor?.row[field] ?? null) : row[field],
        ...history
          .get(key)!
          .filter(({ at }) => at >= Math.max(own.get(key) ?? 0, told.get(key) ?? 0))
          .map(({ value }) => value),
      ],
      // At rest the rows of the next publication count: a row that just left is not saved unseen.
      isVisible:
        (internalOf(h.api)._displayRows().indexOf(rowId) !== undefined ||
          (isVisible(rowId) && !/^(success|error)$/.test(h.api.getSnapshot().queryState.kind))) &&
        h.api.getSnapshot().columnLayout.visibleMain.some(({ id }) => id === key.split(".")[1]),
    };
  };
  /** What the open editor hides. */
  const savedOver = new Map<string, string>();
  const noteMarks = (): void => {
    const covered = openKey();
    for (const key of savedOver.keys()) if (key !== covered) savedOver.delete(key);
    for (const { rowId, columnId, phase, text } of h.session.getView().marks) {
      if (phase === "saved") savedOver.set(keyOf(rowId, columnId), plain(text));
    }
  };

  const commitOpen = async (source: "enter" | "blur" | "tab"): Promise<void> => {
    const before = beforeCommit();
    if (before === undefined) return;
    const { key, text, isTyped, isUnsent, known } = before;
    const entry = of(key);
    const byBlur = source === "blur";
    const askedBefore = verdicts.length;
    if (source === "tab") void h.session.commitAndMove(pick([1, -1]));
    else void h.session.commit(source);
    if (text === undefined || (!isTyped && (byBlur || !isUnsent))) {
      typed = undefined;
      asked.delete(key); // left: a check that was running is about nothing
    } else if (byBlur && !before.isVisible) {
      if (isTyped) entry.draft = text;
      typed = undefined;
    } else if (!isValid(text)) {
      if (byBlur) {
        entry.draft = text;
        typed = undefined;
      }
    } else if (verdicts.length > askedBefore) {
      const verdict = verdicts.at(-1)!;
      const { settle } = verdict;
      const token = {};
      asked.set(key, token);
      if (byBlur) {
        typed = undefined;
        entry.draft = undefined;
        entry.checking = text;
      } else if (typed) typed.checking = true;
      const again = typed;
      verdict.settle = (message) => {
        const isCurrent = asked.get(key) === token;
        if (isCurrent && byBlur && of(key).checking === text) {
          if (message === undefined) accept(key, text, [], flightOn(key) !== undefined);
          else Object.assign(of(key), { checking: undefined, draft: text });
        } else if (isCurrent && !byBlur && typed === again && openKey() === key) {
          if (message === undefined) {
            accept(key, text, [], flightOn(key) !== undefined);
            typed = undefined;
          }
        }
        settle(message);
      };
    } else {
      accept(key, text, known, before.hasFlight);
      typed = undefined;
    }
    log.push(`commit ${key}=${String(text)} by ${source}`);
    if (TRACE !== undefined)
      log.push(
        `   visible ${before.isVisible} index ${internalOf(h.api)._displayRows().indexOf(key.split(".")[0]!)} ${h.api.getSnapshot().queryState.kind} ${phaseOn(key)} typed ${isTyped}`,
      );
    await Promise.resolve();
    if (source === "tab") takeBack();
  };
  const asked = new Map<string, object>();

  const openCell = async (key: string, byUser: boolean): Promise<boolean> => {
    const [rowId, field] = key.split(".") as [string, ColumnName];
    if (openKey() === key) return true;
    if (!editSeamsOf(h.api).canEdit(rowId, field)) return false;
    if (openKey() !== undefined) {
      if (byUser) await leaveByClick();
      else if (typed !== undefined) {
        of(typed.key).draft = typed.text;
        typed = undefined;
      }
    }
    if (byUser) editSeamsOf(h.api).activate(rowId, field, "dblclick");
    else h.session.beginEdit(rowId, { columnId: field });
    log.push(`open ${key}${byUser ? "" : " by the app"}`);
    takeBack();
    return true;
  };
  /** An editor on a value that is being checked takes it back. */
  const takeBack = (): void => {
    const key = openKey();
    const entry = key === undefined ? undefined : entered.get(key);
    if (key === undefined || entry?.checking === undefined) return;
    entry.draft = entry.checking;
    entry.checking = undefined;
    asked.delete(key);
  };
  /** Commits the open editor as a click elsewhere does. */
  const leaveByClick = (): Promise<void> => commitOpen("blur");
  const type = (): void => {
    const key = openKey();
    if (key === undefined) return;
    const text = valueFor(sourceOf(key));
    let raw = text;
    if (next(4) === 0) {
      reach("a value of a custom editor");
      h.session.setDraft(text);
    } else {
      if (sourceOf(key) === "amount" && openedInGerman()) raw = text.replace(".", ",");
      h.session.setText(raw);
    }
    typed = { key, text, raw, checking: false };
    log.push(`type ${key}=${text}`);
  };
  const someCell = (): string => keyOf(`r${next(ROWS)}`, pick(COLUMNS));

  // ── The server ──

  const patchesOf = (before: Item, row: Item): LivePatch<Item>[] => {
    if (next(2) === 0) {
      for (const field of FIELDS) byOthers(row.id, field, row[field]); // it says them all
      return [{ kind: "row-update", rowId: row.id, row, previousRow: before }];
    }
    return FIELDS.filter((field) => before[field] !== row[field]).map((field) => ({
      kind: "cell-update" as const,
      rowId: row.id,
      field,
      value: row[field],
      previousValue: before[field],
    }));
  };
  const isOtherQuery = (): boolean => {
    const { sort, groupBy } = h.api.getState();
    const partsOf = (query: Pick<Query<Item>, "sort" | "filter" | "groupBy">): string =>
      JSON.stringify([query.sort ?? [], query.filter ?? null, query.groupBy ?? []]);
    const filter = h.api.getEffectiveFilter();
    return (
      h.asked === undefined || partsOf(h.asked) !== partsOf({ sort, groupBy, filter } as never)
    );
  };
  /** A patch that says what a cell is now reaches the grid, at once or with the delayed ones. */
  const deliver = (row: Item, field: FieldName): void => {
    const at = clock;
    const key = keyOf(row.id, field);
    const arrive = (): void => {
      if (at < (own.get(key) ?? 0) && flightOn(key) === undefined) {
        reach("a late patch after the answer");
      }
      // About a query that was undone: core reads again instead of taking the value.
      if (isInvalidated || isOtherQuery()) {
        isInvalidated = true;
        arriving = []; // and what is in the queue with it
        return;
      }
      const isLoading = h.api.getSnapshot().queryState.kind !== "success";
      if (isLoading && (churned.has(row.id) || gone.has(row.id))) return;
      if (h.api.getRow(row.id) === undefined || h.api.status !== "running") return;
      const to = isDeferred ? waitingTold : arriving;
      for (const each of cellsOf(row.id, field)) to.push([each, at]);
    };
    if (h.delayed === null) arrive();
    else late.push(arrive);
  };
  const handle = (save: PendingSave, isStray = false): void => {
    const { rowId, columnId } = save.request;
    if (!h.server.rows.some(({ id }) => id === rowId)) return; // not found
    const at = h.server.rows.findIndex(({ id }) => id === rowId);
    const own_ = SOURCE[columnId as ColumnName];
    record({ ...h.server.rows[at]!, [own_]: save.request.value } as Item);
    const key = keyOf(rowId, columnId);
    if (h.server.stream) deliver(h.server.rows[at]!, own_);
    let row = save.handle();
    if (next(4) === 0) {
      const field = pick(FIELDS.filter((each) => each !== own_));
      let value = valueFor(field);
      while (!isValid(value)) value = valueFor(field);
      const before = row;
      row = { ...row, [field]: value };
      h.server.rows[at] = row;
      record(row);
      byOthers(rowId, field, value);
      besides.set(save, { field, at: clock });
      reach("the server changed another field with a save");
      log.push(`  and ${keyOf(rowId, field)}=${value}`);
      if (h.server.stream && next(2) === 0) {
        deliver(row, field);
        h.emit(patchesOf(before, row));
      } else isBehind = true;
    }
    for (const read of h.reads) if (read.isRead) reach("a slow read over a later save");
    if (isStray) {
      isBehind = true;
      byOthers(rowId, own_, String(save.request.value)); // nobody can tell whose it is
      reach("a lost save is stored later");
      return;
    }
    // In the other column of the field it is news, that comes with the answer.
    byOthers(rowId, own_, String(save.request.value));
    handled.set(save, row);
    handledAt.set(save, history.get(key)!.at(-1)!.at);
    // Own writes are always told: the user knows that they saved. But not of one that was given up.
    if (!lateSaves.has(save) && !isLeft(save)) own.set(key, history.get(key)!.at(-1)!.at);
    if (!h.server.stream || h.api.status !== "running" || isLeft(save)) isBehind = true;
    log.push(`handle ${key}=${String(save.request.value)}`);
  };
  const conclude = (save: PendingSave, isStored: boolean): void => {
    if (isLeft(save)) return;
    const key = keyOf(save.request.rowId, save.request.columnId);
    if (lateSaves.has(save)) {
      reach("the late answer of such a save");
      const sent = lateSaves.get(save);
      if (isStored && sent !== undefined && entered.get(key)?.sent === sent) {
        of(key).sent = undefined;
      }
      const listed = orphans.findIndex((entry) => entry.late === save);
      if (isStored && listed >= 0) orphans.splice(listed, 1);
      const at = handledAt.get(save);
      if (at !== undefined) own.set(key, Math.max(own.get(key) ?? 0, at));
      return;
    }
    const at = orphans.findIndex((entry) => entry.save === save);
    if (orphanSaves.has(save)) {
      if (isStored && at >= 0) orphans.splice(at, 1);
      else if (at >= 0) orphans[at] = { ...orphans[at]!, save: undefined };
      return;
    }
    const entry = of(key);
    if (entry.sent === undefined) return;
    if (entry.sent.waits) {
      entry.sent.waits = false;
      if (isStored && entry.sent.value === save.request.value) entry.sent = undefined;
    } else if (isStored) entry.sent = undefined;
    else entry.sent.failed = true;
  };
  const answer = (save: PendingSave, isSmooth = false): void => {
    const key = keyOf(save.request.rowId, save.request.columnId);
    const row = handled.get(save);
    const kind = isSmooth ? 1 : next(row ? 5 : 2);
    if (row !== undefined && kind > 0) {
      const isBare = next(4) === 0;
      log.push(`answer ${key}${isBare ? " without a row" : ""}`);
      if (!orphanSaves.has(save) && !isLeft(save)) answered.set(key, handledAt.get(save)!);
      const side = besides.get(save);
      if (!orphanSaves.has(save) && !oldSaves.has(save) && h.api.status === "running") {
        // Without a row nobody knows which field a column without one has changed.
        const isTold = !isBare || !key.endsWith(".alias");
        for (const each of cellsOf(save.request.rowId, sourceOf(key))) {
          if (isTold && each !== key && h.api.getRow(save.request.rowId) !== undefined) {
            arriving.push([each, handledAt.get(save) ?? 0]);
          }
        }
      }
      // What waits and says the same goes on waiting.
      if (side && !isDeferred && !isBare && !orphanSaves.has(save) && h.api.status === "running") {
        if (h.api.getRow(save.request.rowId) !== undefined) {
          for (const each of cellsOf(save.request.rowId, side.field))
            arriving.push([each, side.at]);
        }
      }
      const { rowId } = save.request;
      const isEarlier = [...handled].some(
        ([each]) =>
          each !== save &&
          each.request.rowId === rowId &&
          each.request.token > save.request.token &&
          !h.saves.includes(each),
      );
      if (isEarlier) reach("answers of one row in the other order");
      conclude(save, true);
      save.answer(isBare ? undefined : row);
    } else if (row === undefined && kind === 0) {
      log.push(`refuse ${key}`);
      conclude(save, false);
      save.fail(gridError("validation", "refused"));
    } else {
      log.push(`lose ${key} ${row ? "stored" : "not stored"}`);
      conclude(save, false);
      if (row === undefined && next(2) === 0) stray.push(save);
      save.fail(new Error("network"));
    }
  };
  const timeOut = (): void => {
    const waiting = h.saves.filter((save) => !lateSaves.has(save));
    if (waiting.length === 0) return;
    log.push("time out");
    reach("a save that timed out");
    for (const save of waiting) {
      const orphan = orphans.findIndex((entry) => entry.save === save);
      conclude(save, false);
      if (orphan >= 0) orphans[orphan] = { ...orphans[orphan]!, late: save };
      const entry = entered.get(keyOf(save.request.rowId, save.request.columnId));
      lateSaves.set(save, orphanSaves.has(save) || !entry?.sent?.failed ? undefined : entry.sent);
    }
    for (const read of h.reads) abandoned.add(read);
    vi.advanceTimersByTime(30_000);
  };
  const foreign = (): void => {
    const at = next(ROWS);
    const before = h.server.rows.find(({ id }) => id === `r${at}`);
    if (before === undefined) return;
    const field = pick(FIELDS);
    let value = valueFor(field);
    while (!isValid(value)) value = valueFor(field);
    if (value === before[field]) return;
    const row: Item = { ...before, [field]: value };
    h.server.rows[h.server.rows.indexOf(before)] = row;
    record(row);
    if (!live || h.api.status !== "running") isBehind = true;
    if (flightOn(keyOf(row.id, field))) reach("someone else wrote during the save");
    if (live) deliver(row, field);
    if (live && openKey() === keyOf(row.id, field)) reach("changed under its editor");
    // Both: without live patches the grid can show the older one again from a view that it kept.
    for (const each of [before, row]) byOthers(row.id, field, each[field]);
    log.push(`foreign ${keyOf(row.id, field)}=${value}`);
    h.emit(patchesOf(before, row));
  };
  const removeOrInsert = (): void => {
    if (!live) return;
    const id = `r${next(ROWS)}`;
    const index = h.server.rows.findIndex((row) => row.id === id);
    if (index >= 0) {
      const [row] = h.server.rows.splice(index, 1);
      const heard = (): void => {
        churned.add(id);
        gone.add(id);
        if (h.api.status !== "running") return;
        for (const column of COLUMNS) {
          const entry = of(keyOf(id, column));
          if (entry.checking === undefined) continue;
          entry.draft = entry.checking;
          entry.checking = undefined;
        }
        if (typed?.key.startsWith(`${id}.`)) {
          reach("deleted under its editor");
          of(typed.key).draft = typed.text;
          typed = undefined;
        }
        arriving = arriving.filter(([key]) => !key.startsWith(`${id}.`)); // the delete replaces them
      };
      if (h.api.status !== "running") isBehind = true;
      log.push(`delete ${id}`);
      // Of a row that the user saves or saved, and that the filter leaves out: it only left the filter, and its
      // edits go on (DV-12-66).
      // By the view of when the grid hears it.
      const isExit = (): boolean => {
        const { filter, groupBy = [] } = h.api.getState();
        const wanted =
          filter?.kind === "predicate" ? (filter.predicate as { value: unknown }) : null;
        const sent = entered.get(keyOf(id, "status"))?.sent;
        const status = sent?.failed === false ? sent.value : row!.status;
        return (
          !isDeferred &&
          afterEdit === "hold" &&
          groupBy.length === 0 &&
          wanted !== null &&
          // With the save that is on its way: the grid cannot tell a delete from what that save does.
          status !== wanted.value &&
          // Not one that is only being checked, for nothing of it was sent, or whose save has failed.
          COLUMNS.some((column) => entered.get(keyOf(id, column))?.sent?.failed === false)
        );
      };
      const arrives = (): void => {
        if (isExit()) return;
        if (!isDeferred || !isVisible(id) || h.api.status !== "running") heard();
        else {
          gone.add(id);
          churned.add(id);
          leaving.set(id, heard);
        }
      };
      if (h.delayed === null) arrives();
      else late.push(arrives);
      h.emit([{ kind: "row-delete", rowId: id, row: row!, index }]);
      return;
    }
    const known = (field: FieldName): string | null =>
      next(2) === 0 ? history.get(keyOf(id, field))!.at(-1)!.value : pick(["A", "2026-01-15"]);
    const row: Item = {
      id,
      name: known("name"),
      amount: history.get(keyOf(id, "amount"))!.at(-1)!.value,
      due: history.get(keyOf(id, "due"))!.at(-1)!.value,
      status: pick(["open", "matched"]),
      locked: false,
    };
    const at = next(h.server.rows.length + 1);
    h.server.rows.splice(at, 0, row);
    record(row);
    for (const field of FIELDS) byOthers(id, field, row[field]);
    log.push(`insert ${id}`);
    if (h.api.status !== "running") isBehind = true;
    const isBack = (): void => {
      leaving.delete(id);
      churned.add(id);
    };
    if (h.delayed !== null) late.push(isBack);
    else isBack();
    h.emit([{ kind: "row-insert", rowId: id, row, index: at }]);
  };

  const move = (): void => {
    if (!live || h.server.rows.length < 2) return;
    const from = next(h.server.rows.length);
    const to = next(h.server.rows.length);
    if (from === to) return;
    const [row] = h.server.rows.splice(from, 1);
    h.server.rows.splice(to, 0, row!);
    if (openKey()?.startsWith(`${row!.id}.`)) reach("moved under its editor");
    log.push(`move ${row!.id} ${from} to ${to}`);
    if (h.delayed !== null) late.push(() => {});
    h.emit([{ kind: "row-move", rowId: row!.id, fromIndex: from, toIndex: to }]);
  };
  const arrive = (): void => {
    if (h.delayed === null || h.delayed.length === 0) return;
    log.push("a delayed patch arrives");
    late.shift()!();
    h.deliver();
  };
  /** The stream of the server falls behind, or catches up. */
  const delay = (): void => {
    if (!live) return;
    if (h.delayed === null) h.delayed = [];
    else {
      while (h.delayed.length > 0) arrive();
      h.delayed = null;
    }
    log.push(h.delayed === null ? "patches at once" : "patches delayed");
  };

  /** Reads of one row: there is a cause for each, and one at a time. */
  const ownReads = (): number => h.requests.filter(({ filter }) => filter?.kind === "id-in").length;
  let causes = 0;
  const abandoned = new Set<object>();
  const checkReads = (): void => {
    for (let i = 0; i < ROWS; i += 1) {
      const out = h.reads.filter(
        (read) =>
          !abandoned.has(read) &&
          JSON.stringify(read.query.filter ?? "").includes(`"ids":["r${i}"]`),
      );
      if (out.length > 1) problems.push(`${out.length} reads of r${i} at a time`);
    }
    if (ownReads() > causes) problems.push(`${ownReads()} reads of a row for ${causes} causes`);
  };
  /** Someone changes two fields of a row in turn: only the first change of each can cost a read. */
  const inTurn = async (): Promise<void> => {
    const { queryState } = h.api.getSnapshot();
    const isCalm =
      mode === "live" &&
      h.api.status === "running" &&
      queryState.kind === "success" &&
      !h.failReads &&
      !h.holdReads &&
      h.delayed === null &&
      h.saves.length + h.reads.length + verdicts.length === 0 &&
      editing().length === 0;
    const id = `r${next(ROWS)}`;
    if (!isCalm || h.api.getRow(id) === undefined) return;
    reach("a colleague's changes of two fields in turn");
    log.push(`${id} is changed in turn`);
    for (let i = 0; i < 6; i += 1) {
      const field = i % 2 === 0 ? "name" : "due";
      const at = h.server.rows.findIndex((row) => row.id === id);
      const before = h.server.rows[at];
      if (before === undefined) return;
      counter += 1;
      const row: Item = { ...before, [field]: field === "name" ? `T${counter}` : `2028-01-1${i}` };
      h.server.rows[at] = row;
      record(row);
      byOthers(id, field, row[field]);
      deliver(row, field);
      const reads = ownReads();
      h.emit(patchesOf(before, row));
      const isMarked = editing().length > 0;
      await tick(true);
      if (i >= 2 && (isMarked || ownReads() > reads)) {
        problems.push(`change ${i} of ${id}.${field} costs a mark or a read`);
      }
    }
  };

  const applyWaiting = async (): Promise<void> => {
    if (!isDeferred || h.api.status !== "running") return;
    if (h.api.getSnapshot().live?.stale) {
      reach("what waits is applied");
      if (openKey() !== undefined) reach("applied under an open editor");
    }
    log.push("apply");
    const patches = waitingTold;
    const applied = h.api.applyPending();
    await tick(true);
    const isDone = await Promise.race([applied, Promise.resolve(undefined)]);
    const { live: state, queryState } = h.api.getSnapshot();
    // While the rows are read again the list is the one of before.
    const isReading = h.reads.some(({ query }) => query.filter?.kind !== "id-in");
    if (!isDone?.ok || state?.stale || queryState.kind !== "success" || isReading) return;
    waitingTold = waitingTold.filter((entry) => !patches.includes(entry));
    for (const [key, at] of patches) told.set(key, Math.max(told.get(key) ?? 0, at));
  };

  // ── The app ──

  const swapAdapter = (): void => {
    const kind = isEditingEntry() ? pick(["swap", "same", "other"] as const) : "swap";
    const isOtherSource = kind === "swap" && isNamed && !FOUND.includes(seed) && toOther(2) === 0;
    if (isOtherSource) for (const save of h.saves) leftSaves.add(save);
    if (kind === "other") {
      leftGrids.add(h.grid);
      for (const [key, { checking, sent }] of entered) {
        leftValues.add(`${key}=${checking}`).add(`${key}=${sent?.value}`);
      }
    }
    if (kind === "other" || isOtherSource) {
      // Nothing goes along, so nothing has to be anywhere.
      entered.clear();
      orphans.length = 0;
      typed = undefined;
    }
    for (const [key, entry] of entered) {
      const flight = flightOn(key);
      const isWaiting = entry.sent?.waits === true;
      if (flight !== undefined) {
        orphans.push({ key, text: String(flight.request.value), save: flight });
        orphanSaves.add(flight);
      }
      const top = typed?.key === key ? typed.text : (entry.draft ?? entry.checking);
      if (top !== undefined) orphans.push({ key, text: top, save: undefined });
      else if (entry.sent && (isWaiting || entry.sent.failed)) {
        orphans.push({ key, text: entry.sent.value, save: undefined });
      }
    }
    // The next session does not know whose these are.
    for (const each of h.saves) {
      const { request } = each;
      oldSaves.add(each);
      others.add(`${keyOf(request.rowId, request.columnId)}=${String(request.value)}`);
    }
    if (typed && !entered.has(typed.key))
      orphans.push({ key: typed.key, text: typed.text, save: undefined });
    typed = undefined;
    entered.clear();
    asked.clear();
    arriving = [];
    waitingTold = [];
    leaving.clear();
    late.length = 0;
    if (h.delayed !== null) h.delayed = [];
    for (const read of h.reads) abandoned.add(read);
    if (kind === "swap") {
      log.push(isOtherSource ? "setAdapter, another source" : "setAdapter");
      const result = h.api.setAdapter(h.nextAdapter(isOtherSource));
      if (!result.ok) problems.push(`setAdapter: ${result.error.message}`);
      if (isOtherSource) {
        swapped.other += 1;
        if (h.session.getEditing().length > 0) problems.push("edits went over to other data");
      }
      return;
    }
    log.push(`a new grid, ${kind} source`);
    renewed[kind] += 1;
    h.renew(kind === "same");
    // It begins as any grid does.
    isGerman = grouped = isInvalidated = false;
    for (const each of [locales, savedOver, painted, churned, gone]) each.clear();
    paintAll();
  };

  const steps: (() => void | Promise<void>)[] = [
    async () => void (await openCell(someCell(), true)),
    async () => {
      if (await openCell(someCell(), true)) type();
    },
    async () => {
      if (!(await openCell(someCell(), true))) return;
      type();
      await commitOpen("enter");
    },
    async () => {
      if (!(await openCell(someCell(), true))) return;
      type();
      await commitOpen(pick(["blur", "tab"] as const));
    },
    // Most saves go well.
    async () => {
      const key = keyOf(`r${next(ROWS)}`, pick(["status", "amount"]));
      if (!(await openCell(key, true))) return;
      type();
      await commitOpen("enter");
      const save = flightOn(key);
      if (save === undefined || handled.has(save)) return;
      if (isDeferred) await tick(true); // the count follows with the frame
      const waits = h.api.getSnapshot().live;
      if (waits?.stale) reach("a save while changes wait");
      handle(save);
      if (!handled.has(save)) return;
      answer(save, true);
      if (!isDeferred || besides.has(save) || h.delayed !== null) return;
      await tick(true);
      const { pendingCount } = h.api.getSnapshot().live!;
      const isRead = isOtherQuery() || h.api.getSnapshot().live!.reason === "invalidate";
      if (!isRead && pendingCount > waits!.pendingCount)
        problems.push(
          `the user's own save waits to be applied ${JSON.stringify([waits, h.api.getSnapshot().live, grouped])}`,
        );
    },
    type,
    () => commitOpen(pick(["enter", "blur", "tab"] as const)),
    () => {
      const key = openKey();
      if (key === undefined) return;
      typed = undefined;
      log.push(`escape ${key}`);
      h.session.cancel();
    },
    async () => void (await openCell(someCell(), false)),
    () => {
      if (typed !== undefined) of(typed.key).draft = typed.text;
      typed = undefined;
      log.push("remount");
      h.session.attach()();
      h.session.attach();
    },
    () => {
      const failed = editing().filter(
        ({ rowId, columnId, phase }) =>
          /^(error|draft)$/.test(phase) || of(keyOf(rowId, columnId)).sent?.waits,
      );
      if (failed.length === 0) return;
      const { rowId, columnId } = pick(failed);
      if (openKey() === keyOf(rowId, columnId)) return; // under an editor there is no way to do it
      const entry = of(keyOf(rowId, columnId));
      if (entry.checking !== undefined) entry.checking = entry.draft = undefined;
      else if (entry.draft !== undefined) entry.draft = undefined;
      else if (entry.sent?.waits) {
        const { value } = flightOn(keyOf(rowId, columnId))!.request;
        entry.sent = { value: String(value), failed: false, waits: false };
      } else entry.sent = undefined;
      log.push(`discard ${keyOf(rowId, columnId)}`);
      h.session.discard(rowId, columnId);
    },
    () => {
      const entries = h.session
        .getView()
        .hidden.filter(({ id, phase }) => id.startsWith("lost:") && phase !== "saving");
      if (entries.length === 0) return;
      const { id, rowId, columnId, text } = pick(entries);
      const key = keyOf(rowId, columnId);
      const at = orphans.findIndex(
        (o) => o.key === key && o.save === undefined && o.text === plain(text),
      );
      if (at >= 0) orphans.splice(at, 1);
      log.push(`dismiss ${text}`);
      h.session.dismiss(id);
    },
    () => {
      const open = h.saves.filter((save) => !handled.has(save));
      if (open.length > 0) handle(pick(open));
    },
    () => {
      const open = h.saves.filter((save) => !handled.has(save));
      if (open.length > 0) handle(pick(open));
    },
    () => {
      if (h.saves.length > 0) answer(pick(h.saves));
    },
    () => {
      if (h.saves.length > 0) answer(pick(h.saves));
    },
    foreign,
    foreign,
    removeOrInsert,
    move,
    () => {
      if (stray.length === 0) return;
      const [save] = stray.splice(next(stray.length), 1);
      log.push("a lost save is stored");
      handle(save!, true);
    },
    () => {
      h.holdReads = !h.holdReads;
      log.push(h.holdReads ? "reads are slow" : "reads are fast");
    },
    () => {
      // Escape on a cell that is being checked: with a request that timed out the user stops waiting.
      const found = editing().filter(({ phase }) => phase === "unknown");
      if (found.length === 0) return;
      const { rowId, columnId } = pick(found);
      log.push(`give up ${keyOf(rowId, columnId)}`);
      // From here on nobody remembers whose these are.
      for (const sent of committed) {
        if (sent.startsWith(`${keyOf(rowId, columnId)}=`)) others.add(sent);
      }
      for (const read of h.reads) abandoned.add(read);
      if (h.session.discard(rowId, columnId)) reach("the user gives up waiting");
    },
    inTurn,
    applyWaiting,
    applyWaiting,
    delay,
    arrive,
    arrive,
    () => {
      if (next(3) === 0) timeOut();
    },
    () => {
      h.failReads = next(3) === 0;
      if (h.failReads && grouped) reach("a failed read of the groups");
      if (h.failReads && editing().length > 0) {
        reach("a failed refresh with something unsaved");
      }
      log.push(h.failReads ? "requests fail" : "requests work");
      h.api.refresh();
    },
    () => {
      isGerman = !isGerman;
      log.push(isGerman ? "de-DE" : "en-GB");
      if ([...entered.values()].some(({ draft }) => draft !== undefined)) {
        reach("a draft in another locale");
      }
      h.api.setLocale(isGerman ? "de-DE" : "en-GB");
    },
    () => {
      h.holdReads = next(2) === 0;
      log.push(`refresh ${h.holdReads ? "held" : ""}`);
      h.api.refresh();
    },
    () => {
      const read = h.reads[next(Math.max(1, h.reads.length))];
      if (read === undefined) return;
      log.push("read");
      if (next(2) === 0) read.read();
      else read.answer();
    },
    () => {
      log.push("sort");
      h.api.setSort([{ field: pick(FIELDS), direction: pick(["asc", "desc"] as const) }]);
    },
    () => {
      const value = pick(["open", "matched", undefined]);
      log.push(`filter ${String(value)}`);
      h.api.setFilter(
        value === undefined
          ? undefined
          : ({
              kind: "predicate",
              predicate: { field: "status", op: Operator.Eq, value },
            } as never),
      );
    },
    () => {
      grouped = next(2) === 0;
      log.push(`group ${grouped}`);
      h.api.setAggregations(
        grouped ? ([{ function: "sum", field: "amount", as: "total" }] as never) : [],
      );
      h.api.setGroupBy(grouped ? ([{ field: "status" }] as never) : []);
      if (next(2) === 0) h.api.expandAllGroups();
    },
    () => {
      const column = pick(COLUMNS);
      const isShown = h.api.getSnapshot().columnLayout.visibleMain.some(({ id }) => id === column);
      log.push(`${isShown ? "hide" : "show"} ${column}`);
      h.api.setColumnVisibility(column, !isShown);
    },
    () => {
      if (h.api.status === "running") {
        if (next(3) > 0) return;
        log.push("stop");
        arriving = [];
        h.api.stop();
      } else {
        log.push("start");
        leaving.clear(); // the list is read again, and may have the row
        h.api.start();
      }
    },
    () => {
      if (next(4) === 0) swapAdapter();
    },
    () => {
      if (verdicts.length === 0) return;
      const [verdict] = verdicts.splice(next(verdicts.length), 1);
      const message = next(3) === 0 ? "taken" : undefined;
      log.push(`verdict ${message ?? "ok"}`);
      verdict!.settle(message);
    },
    () => tick(true),
    () => tick(true),
    () => tick(false),
  ];
  const tick = async (isAll: boolean): Promise<void> => {
    const [now, patches] = [h.api.status === "running", arriving];
    if (isAll) await h.settle();
    else h.scheduler.tick();
    log.push(isAll ? "settle" : "frame");
    churned.clear();
    isInvalidated = false;
    if (!now) return;
    arriving = arriving.filter((entry) => !patches.includes(entry));
    for (const [key, at] of patches) told.set(key, Math.max(told.get(key) ?? 0, at));
    if (!isAll) return;
    // An export takes the rows of the grid, and `getEditing` says what is missing in them.
    for (const { rowId, columnId, phase } of h.session.getView().marks) {
      const isThere = !gone.has(rowId);
      if (phase === "saved" && isThere && h.api.getRow(rowId) !== undefined) {
        problems.push(`${keyOf(rowId, columnId)} is saved, and the grid does not have it`);
      }
    }
    for (const id of gone) if (!isVisible(id)) gone.delete(id);
    await checkQuiet();
  };

  // ── The comparison ──

  /** A mark says what the model knows of its cell. */
  const checkMarks = (): void => {
    const { marks, hidden } = h.session.getView();
    for (const { rowId, columnId, phase } of [...marks, ...hidden]) {
      const entry = entered.get(keyOf(rowId, columnId)) ?? {};
      if (phase === "saved") reach("saved, not shown yet");
      else if (phase === "outside") reach("outside the filter");
      else reach(phase);
      if (entry.sent?.waits && phase === "saving") reach("one save waits behind another");
      if (entry.checking !== undefined) reach("a check is running");
    }
    for (const { id, rowId, columnId, phase } of hidden) {
      const isLost = id.startsWith("lost:");
      reach(isLost ? "listed: the adapter was replaced" : "listed: not on screen");
      if (isLost || openKey() === keyOf(rowId, columnId)) continue;
      checkPhase(keyOf(rowId, columnId), phase);
    }
    for (const { rowId, columnId, phase } of marks) checkPhase(keyOf(rowId, columnId), phase);
  };
  const checkPhase = (key: string, phase: string): void => {
    // What becomes of an edit of a deleted row depends on when the grid heard of it.
    if (!h.server.rows.some(({ id }) => key.startsWith(`${id}.`))) return;
    const { draft, checking, sent } = entered.get(key) ?? {};
    const allowed =
      checking !== undefined || (draft === undefined && sent?.failed === false)
        ? ["saving"]
        : draft !== undefined
          ? ["draft", "error"]
          : sent?.failed
            ? ["error"]
            : ["unknown", "saved", "outside"];
    if (!allowed.includes(phase)) problems.push(`${key} is marked ${phase}, not ${allowed.join()}`);
  };
  let heardWords = 0;
  const checkWords = (): void => {
    for (const text of h.said.slice(heardWords)) {
      // One that left the filter can be off the screen by now.
      if (!text.startsWith("Saved") || text.includes("no longer matches")) continue;
      reach("said Saved");
      // The server can have had the value all along: then it is saved too.
      const isTrue = [...committed].some((sent) => {
        if (openKey() === sent.split("=")[0]) return false;
        const [key, value] = sent.split("=") as [string, string];
        const isKnown = history.get(key)!.some((version) => version.value === value);
        const rowId = key.split(".")[0]!;
        // Deleted since: it can be off the screen by now, too.
        const isDeleted = !h.server.rows.some(({ id }) => id === rowId);
        if (!isKnown || isDeleted) return isKnown;
        // Its insert waits: the list that was read meanwhile does not have it yet.
        if (!isVisible(rowId)) return isDeferred;
        // Or a newer one followed at once: a row was read for a doubt.
        const at = (text: string | null): number =>
          history
            .get(key)!
            .map(({ value: each }) => each)
            .lastIndexOf(text);
        return shownOn(key) === value || at(shownOn(key)) > at(value);
      });
      if (!isTrue) problems.push(`said "${text}", and no saved value is on screen`);
    }
    heardWords = h.said.length;
  };
  /** Nothing is on its way: the rows an action gets, the counts and the totals are the server's. */
  let isBroken = false;
  const checkQuiet = async (): Promise<void> => {
    const { queryState } = h.api.getSnapshot();
    const isQuiet =
      h.api.status === "running" &&
      queryState.kind === "success" &&
      h.api.getSnapshot().live?.stale !== true &&
      !isBehind &&
      !h.failReads &&
      !isBroken &&
      h.saves.length + h.reads.length + (h.delayed?.length ?? 0) === 0 &&
      editing().every(({ phase }) => phase === "editing" || phase === "draft");
    if (!isQuiet) return;
    if (grouped) {
      // The last read of the groups for live changes comes up to a second after them (ADR-0003).
      h.scheduler.advance(1_100);
      await h.settle();
    }
    for (const { id } of h.server.rows) {
      const row = h.api.getRow(id);
      if (row === undefined) continue;
      reach("rows compared at rest");
      const server = h.server.rows.find((each) => each.id === id)!;
      if (h.session.getView().marks.some((mark) => mark.rowId === id && mark.phase === "saved")) {
        problems.push(`the session still has a value of ${id} that the grid shows`);
      }
      for (const field of FIELDS) {
        if (row[field] !== server[field]) {
          problems.push(`getRow(${id}).${field} is ${row[field]}, the server has ${server[field]}`);
        }
      }
    }
    if (!grouped) return;
    const groups = await h.groupsNow();
    if (!groups.ok || groups.value.kind !== "grouped") return;
    reach("groups compared at rest");
    const wordsOf = ({ key, rowCount, aggregations }: GroupRow<Item>): string =>
      JSON.stringify([key, rowCount, aggregations]);
    // As it is after that read.
    const shown = h.api
      .getSnapshot()
      .rows.flatMap((row) => (row.kind === "group" ? [wordsOf(row.group)] : []));
    const wanted = groups.value.groups.map(wordsOf);
    if (shown.join() !== wanted.join()) {
      problems.push(`groups ${shown.join()}, the server has ${wanted.join()}`);
    }
  };

  const check = (): void => {
    for (const save of h.saves) {
      if (seenSaves.has(save)) continue;
      seenSaves.add(save);
      const { rowId, columnId, value } = save.request;
      const sent = `${keyOf(rowId, columnId)}=${String(value)}`;
      if (!committed.has(sent) && !(isLeft(save) && leftValues.has(sent)))
        problems.push(`sent without a commit: ${sent}`);
      if (isLeft(save)) {
        oldSaves.add(save);
        others.add(sent);
        continue;
      }
      if (save.grid !== h.grid) problems.push(`sent by a grid that handed it over: ${sent}`);
      const key = keyOf(rowId, columnId);
      const flights = h.saves.filter(
        (s) => !isGivenUp(s) && keyOf(s.request.rowId, s.request.columnId) === key,
      );
      if (flights.length > 1) problems.push(`two saves of ${key} at a time`);
      // A value that waited behind the same value goes too when that answer was not sure.
      if (flights.length > 0)
        of(key).sent ??= { value: String(value), failed: false, waits: false };
    }
    for (const [id, heard] of leaving) {
      const { kind } = h.api.getSnapshot().queryState;
      const isHeard = editing().some(
        ({ rowId, error }) => rowId === id && error === "This item was removed",
      );
      if (!isHeard && (isVisible(id) || !/^(success|error)$/.test(kind))) continue;
      leaving.delete(id);
      heard();
    }
    const { marks, hidden, editor } = h.session.getView();
    openedInGerman();
    checkMarks();
    checkWords();
    checkReads();
    const { hint, rowId: hinted } = h.session.getView().editor ?? {};
    // A deleted row can show again from a view that was kept, with any of its values.
    if (hint !== undefined && h.server.rows.some(({ id }) => id === hinted)) {
      reach("changed by someone else");
      const value = plain(hint.split("now ")[1]!);
      if (![...others].some((each) => each === `${openKey()}=${value}`)) {
        problems.push(`"${hint}", and nobody else wrote that`);
      }
    }
    for (const row of h.api.getSnapshot().rows) {
      if (row.kind !== "data") continue;
      paint(row.rowId);
      for (const column of COLUMNS) {
        const key = keyOf(row.rowId, column);
        if (!painted.has(key)) painted.set(key, row.row[SOURCE[column]]);
      }
    }
    const isMarked = new Set<string>();
    const isAtRest = h.api.getSnapshot().queryState.kind === "success";
    for (const { rowId, columnId, phase } of marks) {
      if (phase !== "saved") isMarked.add(keyOf(rowId, columnId));
    }
    for (const { rowId, columnId } of hidden) isMarked.add(keyOf(rowId, columnId));
    if (editor) isMarked.add(keyOf(editor.rowId, editor.columnId));
    for (const row of h.api.getSnapshot().rows) {
      if (row.kind !== "data" || !h.server.rows.some(({ id }) => id === row.rowId)) continue;
      for (const column of COLUMNS) {
        const key = keyOf(row.rowId, column);
        if (isMarked.has(key)) continue;
        const saved = own.get(key) ?? 0;
        // Nobody confirmed that save, and the user dropped it. What someone else wrote over it waits, and
        // the list says that it is out of date: it has the value from before both.
        const last = history.get(key)!.at(-1)!;
        const isDropped =
          isDeferred &&
          (answered.get(key) ?? 0) < saved &&
          !entered.get(key)?.sent &&
          last.at > saved &&
          others.has(`${key}=${last.value}`) &&
          h.api.getSnapshot().live?.stale === true;
        const since = Math.max(isDropped ? 0 : saved, told.get(key) ?? 0);
        if (!isAtRest && own.has(key)) reach("a query loads after a save");
        const versions = history.get(key)!;
        const allowed = versions.filter(
          ({ at }, i) => at >= since || (versions[i + 1]?.at ?? Infinity) > since,
        );
        const shown = shownOn(key);
        if (!allowed.some(({ value }) => value === shown)) {
          problems.push(
            `${key} shows ${String(shown)} without a mark; the server has ${String(versions.at(-1)!.value)}`,
          );
        }
      }
    }
    const texts = new Map<string, string[]>();
    const add = (key: string, text: string): void =>
      void texts.set(key, [...(texts.get(key) ?? []), plain(text)]);
    for (const { rowId, columnId, text } of marks) add(keyOf(rowId, columnId), text);
    for (const { id, rowId, columnId, text } of hidden) {
      add(id.startsWith("lost:") ? "lost" : keyOf(rowId, columnId), text);
    }
    for (const [key, entry] of entered) {
      if (openKey() === key) {
        if (typed?.key === key && h.session.getDraft() !== typed.raw) {
          problems.push(`the editor lost ${typed.text}`);
        }
        continue;
      }
      const top = entry.draft ?? entry.checking ?? entry.sent?.value;
      if (top !== undefined && !texts.get(key)?.includes(top)) {
        problems.push(`${key}: ${top} is nowhere (${phaseOn(key) ?? "no mark"})`);
      }
    }
    if (typed !== undefined && openKey() !== typed.key)
      problems.push(`the editor of ${typed.key} is gone`);
    const left = [...(texts.get("lost") ?? [])];
    for (const { text } of orphans) {
      const at = left.indexOf(text);
      if (at < 0) problems.push(`${text} is not in the list after setAdapter`);
      else left.splice(at, 1);
    }
    noteMarks();
  };

  /** An answer or a verdict goes through a few promises. */
  const turns = async (): Promise<void> => {
    for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
  };
  const { emit } = h;
  h.emit = (patches) => {
    causes += patches.length;
    emit(patches);
  };
  const luck = luckOf(seed);
  const failSome = async (): Promise<void> => {
    const read = luck(4) === 0 ? h.reads[luck(Math.max(1, h.reads.length))] : undefined;
    if (read !== undefined) {
      log.push("a page fails");
      isBroken = true;
      read.fail();
    }
    if (luck(12) === 0) {
      h.failReads = !h.failReads;
      log.push(h.failReads ? "the server is down" : "the server is up");
      isBroken = true;
      if (!h.failReads && luck(2) === 0) h.api.retry();
    } else if (isBroken && !h.failReads && luck(6) === 0) {
      log.push("read all again");
      h.api.refresh();
      await h.settle();
      isBroken = h.reads.length > 0;
    }
    const before = h.requests.length + h.grouped.length;
    const problem = await restless(h);
    if (problem !== undefined) problems.push(problem);
    check(); // before the next step: a row that went, or what was said, is about this one
    const asked = h.requests.length + h.grouped.length - before;
    if (asked > 30) problems.push(`${asked} requests in one step`);
  };
  for (let i = 0; i < STEPS && problems.length === 0; i += 1) {
    causes += 2; // no step has more than two of its own
    if (fails) await failSome();
    await pick(steps)();
    await turns();
    if (TRACE !== undefined) {
      const [rowId] = TRACE.split(".") as [string];
      const { queryState, rowIdByIndex } = h.api.getSnapshot();
      const last = history.get(TRACE)!.at(-1)!;
      const own_ = h.api.getRow(rowId)?.[sourceOf(TRACE)];
      const row = `${h.api.getRow(rowId) ? `loaded ${own_}` : "-"} painted ${painted.get(TRACE)} ${rowIdByIndex.includes(rowId) ? "shown" : "-"}`;
      log.push(
        `   ${shownOn(TRACE)} ${phaseOn(TRACE)} | server ${last.value} | told ${told.get(TRACE)} of ${last.at} | ${row} ${queryState.kind}`,
      );
    }
    check();
  }
  if (problems.length > 0) return report(problems);

  // Come to rest.
  log.push("rest");
  if (h.api.status !== "running") h.api.start();
  h.session.cancel();
  typed = undefined;
  h.holdReads = false;
  h.failReads = false;
  grouped = false;
  h.api.setGroupBy([]);
  h.api.setFilter(undefined);
  for (const column of COLUMNS) h.api.setColumnVisibility(column, true);
  await h.settle();
  checkWords();
  for (
    let i = 0;
    i < 40 && (h.saves.length > 0 || h.reads.length > 0 || verdicts.length > 0);
    i += 1
  ) {
    verdicts.splice(0, 1)[0]?.settle();
    await turns();
    h.reads[0]?.answer();
    await turns();
    checkWords();
    while (h.delayed !== null && h.delayed.length > 0) arrive();
    const [save] = h.saves;
    if (save !== undefined) {
      if (!handled.has(save)) handle(save);
      if (handled.has(save)) {
        conclude(save, true);
        save.answer(handled.get(save));
      } else {
        conclude(save, false);
        save.fail(gridError("not-found", "gone"));
      }
    }
    await turns();
    checkWords(); // before the next answer brings something newer
    await h.settle();
    heardWords = h.said.length;
  }
  // The pauses between two reads of a row, and the time limit of one that hangs.
  for (let i = 0; i < 4; i += 1) {
    vi.advanceTimersByTime(30_000);
    await h.settle();
  }
  h.api.refresh();
  await h.settle();
  heardWords = h.said.length;
  check();
  const phases = editing().filter(({ rowId, phase }) => {
    const exists = h.server.rows.some(({ id }) => id === rowId);
    return exists && (phase === "saving" || phase === "unknown");
  });
  if (phases.length > 0) problems.push(`still open: ${JSON.stringify(phases)}`);
  const marked = new Set(editing().map((c) => keyOf(c.rowId, c.columnId)));
  for (const row of h.server.rows) {
    for (const column of COLUMNS) {
      const key = keyOf(row.id, column);
      const field = SOURCE[column];
      if (marked.has(key) || shownOn(key) === row[field]) continue;
      problems.push(
        `at rest ${key} shows ${String(shownOn(key))}, the server has ${String(row[field])}`,
      );
    }
  }
  h.api.destroy();
  h.session.destroy();
  return report(problems);

  function report(found: readonly string[]): string[] {
    return found.length === 0 ? [] : [`seed ${seed} ${mode}`, ...found, ...log];
  }
};

/** What the sequences with a long list have to reach. */
export const PLACES = [
  "a saved row stays where it was",
  "rows load while a held row is edited",
  "rows load while a held row is saved",
  "a held row went to its real place",
  "several rows are held",
  "a held row left the filter",
  "a slow page",
  "a colleague's insert, delete or move while a row is held",
  "a save goes out while a page is on its way",
  "a deferred list that is out of date",
] as const;
export const placed = new Map<string, number>();
const reachPlace = (state: (typeof PLACES)[number]): void =>
  void placed.set(state, (placed.get(state) ?? 0) + 1);

/**
 * Where the rows are: a list of small blocks, sorted and filtered by what the user edits. The model is
 * the server's list and the rows that the user saved.
 *
 * - No row is missing between two rows on screen and none is there twice, whatever is on its way. The
 *   saved rows may be elsewhere until they are released.
 * - Until rows load nothing moves, but for what a colleague does.
 * - Once a scroll has loaded rows and all has landed, the screen is the server's list, place by place, when
 *   no held row is edited or saved. Those stay where they are.
 */
export const runPlaces = async (seed: number, mode: Mode, fails = false): Promise<string[]> => {
  const next = random(seed);
  const pick = <T>(items: readonly T[]): T => items[next(items.length)]!;
  const live = mode === "live";
  const h = await mountCells({
    rows: 60,
    live,
    deferred: mode === "deferred",
    grid: {
      maxRowsPerRequest: 10,
      // What is drawn is what is on screen: rows around it are read again when they come near.
      overscanRows: 0,
      prefetchRows: 0,
      initialViewport: { containerHeight: 160, rowHeight: 32 },
      blockCache: {
        blockSize: 5,
        overscanRows: 1 + next(3),
        prefetchBlocks: next(2),
        flingVelocity: 1_000_000_000,
      },
    },
  });
  const log: string[] = [];
  const problems: string[] = [];
  const say = (what: string): void => void problems.push(`${what} (step ${log.length})`);
  const { api, session, server } = h;
  /** Rows that the user saved since the list was read as a whole. */
  const saved = new Set<string>();
  /** Rows on screen that keep their place until rows load. */
  let before: readonly string[] | undefined;
  /** Requests for rows of the list so far. */
  let asked = 0;
  const pages = (): number => h.requests.filter(({ filter }) => filter?.kind !== "id-in").length;
  const isBlank = (id: string): boolean => id.startsWith("root#");
  const screen = (): readonly string[] => api.getSnapshot().rowIdByIndex;
  const isBusy = (rowId: string): boolean =>
    session.getView().editor?.rowId === rowId ||
    h.saves.some(({ request }) => request.rowId === rowId);
  const hasBusy = (): boolean => [...saved].some(isBusy);
  const listNow = (): string[] => h.listNow().map(({ id }) => id);
  const isQuiet = (): boolean => h.reads.length === 0 && (h.delayed?.length ?? 0) === 0;
  const settle = async (): Promise<void> => {
    await h.settle();
    const ids = screen();
    const shown = ids.filter((id) => !isBlank(id));
    if (new Set(shown).size < shown.length) say(`twice on screen: ${ids.join()}`);
    // The neighbours, without the rows that may be somewhere else.
    if (live && !isQuiet()) return;
    // The page that has a colleague's row failed: the grid says so, and shows the rows of before (INV-15).
    const { queryState } = api.getSnapshot();
    if (live && fails && saysFailed(queryState)) return;
    // A page that does not fit is not taken while changes wait: the list says that it is out of date.
    if (api.getSnapshot().live?.stale) {
      reachPlace("a deferred list that is out of date");
      return;
    }
    const rest = listNow().filter((id) => !saved.has(id));
    let last: string | undefined;
    for (const id of ids) {
      if (saved.has(id)) continue;
      const at = isBlank(id) ? undefined : rest.indexOf(id);
      if (at === -1) say(`${id} is not in the list`);
      if (last !== undefined && at !== undefined && rest[at - 1] !== last) {
        say(`between ${last} and ${id} something is missing: ${ids.join()}, not ${rest.join()}`);
      }
      last = isBlank(id) ? undefined : id;
    }
    if (before !== undefined && pages() === asked && ids.join() !== before.join()) {
      say(`moved without a cause: ${before.join()} to ${ids.join()}`);
    }
  };
  /** Everything that is on its way arrives. */
  const answerAll = async (): Promise<void> => {
    await h.settle();
    for (let i = 0; i < 20 && !isQuiet(); i += 1) {
      for (const read of h.reads.slice()) read.answer();
      await h.settle();
    }
  };
  const land = async (): Promise<void> => {
    await answerAll();
    await settle();
  };
  const compare = (why: string): void => {
    // Without the rows around it, which are drawn when they are there.
    const { rowsStartIndex, viewport } = api.getSnapshot();
    const start = viewport.scrollTop / 32;
    const seen = screen().slice(Math.floor(start) - rowsStartIndex);
    const wanted = listNow().slice(Math.floor(start), Math.ceil(start) + 5);
    if (seen.slice(0, wanted.length).join() !== wanted.join()) {
      say(`${why}: ${seen.join()}, not ${wanted.join()} from ${start}`);
    }
  };
  /** The change of one row, as the server tells it. */
  const change = (edit: () => void): void => {
    const from = [...h.listNow()];
    edit();
    const to = [...h.listNow()];
    if (!live) return;
    const patches: LivePatch<Item>[] = [];
    const [was, is] = [from.map(({ id }) => id), to.map(({ id }) => id)];
    const [out] = was.filter((id) => !is.includes(id));
    const [into] = is.filter((id) => !was.includes(id));
    if (out !== undefined) {
      const index = was.indexOf(out);
      patches.push({ kind: "row-delete", rowId: out, row: from[index]!, index });
    } else if (into !== undefined) {
      const index = is.indexOf(into);
      patches.push({ kind: "row-insert", rowId: into, row: to[index]!, index });
    } else {
      const moved = was.find((id, i) => {
        const [a, b] = [was, is].map((list) => list.filter((each) => each !== id).join());
        return is[i] !== id && a === b;
      });
      if (moved !== undefined) {
        const [fromIndex, toIndex] = [was.indexOf(moved), is.indexOf(moved)];
        patches.push({ kind: "row-move", rowId: moved, fromIndex, toIndex });
      }
    }
    if (patches.length > 0) h.emit(patches);
  };
  const luck = luckOf(seed);
  const up = async (): Promise<void> => {
    log.push("the server is up");
    h.failReads = false;
    before = undefined;
    api.retry();
    await settle();
  };
  /** Another query: the rows are read again, unless it is the one that is on screen. */
  const ask = async (what: string, change_: () => void): Promise<void> => {
    if (h.failReads) await up();
    log.push(what);
    before = undefined;
    const query = (): string => JSON.stringify([api.getState().sort, api.getState().filter]);
    const then = query();
    change_();
    if (query() !== then) saved.clear();
    await answerAll();
    for (const { request } of h.saves) saved.add(request.rowId);
    await settle();
  };

  const steps: (() => void | Promise<void>)[] = [
    // Edit a row on screen, and leave the editor open or save.
    async () => {
      const rows = screen().filter((id) => !isBlank(id));
      if (rows.length === 0) return;
      const rowId = pick(rows);
      const field = pick(["amount", "amount", "status", "name"] as const);
      if (!editSeamsOf(api).activate(rowId, field, "dblclick")) return;
      log.push(`open ${rowId}.${field}`);
      before = undefined;
      if (next(3) === 0) return;
      const value =
        field === "status"
          ? pick(["open", "matched"])
          : `${next(70)}${field === "name" ? "n" : ""}`;
      if (field === "status") session.setDraft(value);
      else session.setText(value);
      log.push(`save ${value}`);
      if (h.reads.length > 0) reachPlace("a save goes out while a page is on its way");
      saved.add(rowId);
      await session.commit("enter");
    },
    () => {
      log.push("close");
      session.cancel();
    },
    // The server handles a save, and answers now or later.
    async () => {
      const save = pick(h.saves);
      if (save === undefined) return;
      log.push(`answer ${save.request.rowId}`);
      // Behind an error the grid shows the last good rows, of the place where the user was before.
      const isShown =
        api.getSnapshot().queryState.kind !== "error" && screen().includes(save.request.rowId);
      const at = screen().indexOf(save.request.rowId);
      const pagesThen = pages();
      let row: Item | undefined;
      change(() => (row = save.handle()));
      if (next(2) === 0) await settle();
      if (next(8) === 0) save.fail(new Error("lost"));
      else save.answer(row);
      await settle();
      if (saved.size > 1) reachPlace("several rows are held");
      if (row?.status === "matched" && api.getState().filter) {
        reachPlace("a held row left the filter");
      }
      if (isShown && pages() === pagesThen && isQuiet()) {
        const isListed = listNow().includes(save.request.rowId);
        if (screen().indexOf(save.request.rowId) !== at && !(live && !isListed)) {
          say(`${save.request.rowId} did not stay`);
        }
        reachPlace("a saved row stays where it was");
      }
    },
    // A scroll: a step, or far away.
    async () => {
      const max = Math.max(0, (listNow().length - 5) * 32);
      const { scrollTop } = api.getSnapshot().viewport;
      const to =
        next(4) === 0 ? next(max + 1) : Math.max(0, Math.min(max, scrollTop + (next(9) - 3) * 48));
      log.push(`scroll ${to}`);
      before = undefined;
      const isDown = h.failReads;
      const held = [...saved].filter((id) => api.getRow(id) !== undefined);
      const isEditing = held.some((id) => session.getView().editor?.rowId === id);
      const isSaving = held.some((id) => h.saves.some(({ request }) => request.rowId === id));
      const busyBefore = hasBusy();
      /** The row that it comes after, of those that nobody saved. */
      const placeOf = (id: string): string | undefined => {
        const rows = internalOf(api)._displayRows();
        let at = rows.indexOf(id) ?? 0;
        while ((at -= 1) >= 0) {
          const row = rows.rowAt(at);
          if (row?.kind !== "data") return undefined; // not loaded
          if (!saved.has(row.rowId)) return row.rowId;
        }
        return "";
      };
      // A colleague's row can come in between when its page is still to land.
      const isSettled = !live || isQuiet();
      const busy = (isSettled ? held.filter(isBusy) : []).map((id) => [id, placeOf(id)] as const);
      const stay = (): void => {
        for (const [id, place] of busy) {
          const now = placeOf(id);
          if (place !== undefined && now !== undefined && isBusy(id) && now !== place) {
            say(`${id} moved while it was edited or saved`);
          }
        }
      };
      asked = pages();
      // Rows that are here already may be read again: that lets nothing go.
      const isHere = Array.from({ length: 6 }, (_, i) => Math.floor(to / 32) + i).every(
        (i) => internalOf(api)._displayRows().rowAt(i)?.kind === "data" || i >= listNow().length,
      );
      api.setViewport({ scrollTop: to });
      await settle();
      stay();
      // It takes in what left from above; T-ED-35 has the pixels.
      const by = Math.abs(api.getSnapshot().viewport.scrollTop - to) / 32;
      if (by > 0 && (saved.size === 0 || by > saved.size)) say("the scroll position jumped");
      if (pages() === asked) return;
      if (isEditing) reachPlace("rows load while a held row is edited");
      if (isSaving) reachPlace("rows load while a held row is saved");
      if (h.reads.length > 0 && next(2) === 0) return;
      if (fails && !isDown) api.retry(); // what failed waits for the user
      await land();
      if (fails && !isDown && saysFailed(api.getSnapshot().queryState)) {
        // It was asked for while the server was down, and said so only now.
        api.retry();
        await land();
      }
      stay();
      if (isDown) return;
      if (busyBefore || hasBusy() || mode === "deferred" || isHere) return;
      compare("after a scroll that loaded rows");
      if (held.length > 0) reachPlace("a held row went to its real place");
    },
    () => {
      h.holdReads = !h.holdReads;
      log.push(h.holdReads ? "slow" : "fast");
      if (h.holdReads) reachPlace("a slow page");
    },
    // A page is read by the server, and answered later.
    async () => {
      const read = pick(h.reads);
      if (read === undefined) return;
      if (next(2) === 0) {
        log.push("read");
        read.read();
      } else {
        log.push("page");
        before = undefined;
        if (fails && luck(4) === 0) {
          log.push("which fails");
          read.fail();
        } else read.answer();
      }
      await settle();
    },
    async () => {
      if (next(3) > 0) return;
      const field = pick(["amount", "name"] as const);
      const direction = pick(["asc", "desc"] as const);
      await ask(`sort ${field} ${direction}`, () => void api.setSort([{ field, direction }]));
    },
    async () => {
      if (next(4) > 0) return;
      const isOn = next(2) === 0;
      const filter = {
        kind: "predicate",
        predicate: { field: "status", op: Operator.Eq, value: "open" },
      } as never;
      await ask(`filter ${isOn}`, () => void api.setFilter(isOn ? filter : undefined));
    },
    // A colleague: live, for nobody else says it.
    async () => {
      if (!live) return;
      before = undefined;
      if (saved.size > 0) {
        reachPlace("a colleague's insert, delete or move while a row is held");
      }
      const row = pick(server.rows);
      const kind = next(3);
      const mine = saved.has(row.id) || isBusy(row.id);
      if (kind === 0) {
        const id = `n${log.length}`;
        log.push(`insert ${id}`);
        const amount = `${next(70)}.5`;
        change(() => server.rows.splice(next(server.rows.length), 0, { ...row, id, amount }));
      } else if (kind === 1 && !mine && server.rows.length > 40) {
        log.push(`delete ${row.id}`);
        change(() => server.rows.splice(server.rows.indexOf(row), 1));
      } else if (kind === 2 && !mine) {
        const amount = `${next(70)}.25`;
        log.push(`change ${row.id} ${amount}`);
        const previousValue = row.amount;
        change(() => (server.rows[server.rows.indexOf(row)] = { ...row, amount }));
        h.emit([
          { kind: "cell-update", rowId: row.id, field: "amount", value: amount, previousValue },
        ]);
      }
      await settle();
    },
  ];
  for (let i = 0; i < 40 && problems.length === 0; i += 1) {
    const sent = h.requests.length;
    if (fails && luck(6) === 0) {
      if (h.failReads) await up();
      else log.push("the server is down");
      h.failReads = !log.at(-1)!.endsWith("up");
    }
    await pick(steps)();
    if (!fails) continue;
    const problem = await restless(h);
    if (problem !== undefined) say(problem);
    if (h.requests.length - sent > 30) say(`${h.requests.length - sent} requests in one step`);
  }

  // All of it ends: the list is the server's, from the first row to the last one.
  if (problems.length === 0) {
    h.holdReads = false;
    session.cancel();
    if (fails) await up();
    log.push("the end");
    await land();
    for (let i = 0; i < 100 && h.saves.length > 0; i += 1) {
      const save = h.saves[0]!;
      let row: Item | undefined;
      change(() => (row = save.handle()));
      save.answer(row);
      await settle();
    }
    before = undefined;
    if (mode === "deferred") {
      api.refresh();
      await land();
      saved.clear();
    }
    const isWhole = api.getLoadedRowIds().length >= listNow().length;
    asked = pages();
    for (const way of [1, -1]) {
      for (let row = 0; row < listNow().length; row += 3) {
        const at = way === 1 ? row : listNow().length - row;
        api.setViewport({ scrollTop: Math.max(0, Math.min(at, listNow().length - 5)) * 32 });
        if (fails) api.retry();
        await land();
      }
    }
    if (pages() > asked || !isWhole) {
      for (let row = 0; row < listNow().length - 5; row += 3) {
        api.setViewport({ scrollTop: row * 32 });
        await land();
        if (pages() > asked) compare("at the end");
      }
    }
  }
  api.destroy();
  return problems.length === 0 ? [] : [`seed ${seed} ${mode}`, ...problems, ...log];
};

/** Seeds beyond the usual ones that found a bug once. */
export const FOUND = [
  // Reaches "a late patch after the answer", the rarest state, so that each range of seeds has it.
  162, 12260, 18539, 22816, 701325, 712367, 805472, 809241, 811037, 820365, 826772, 835694, 852789,
  910554, 913121, 914090, 919630,
  // An old value without a mark: a dropped save that was stored, and an older answer of another column.
  9000258,
  21401005,
  // The rows on screen were of before, for others had landed that waited: a save did not reach their data.
  40200311,
  80100290,
  // A real delete, long after the save of the row had failed: the model took it for an exit.
  61030679,
  // One while the save was on its way that would take the row out of the filter: nobody can tell them apart.
  180000615,
];

/** The same for the places of the rows. */
export const FOUND_PLACES = [
  1076, 1124, 1154, 3174, 3208, 5013, 5015, 5058, 5078, 7110, 7222, 20526, 30415, 40105, 40278,
  40332,
  // The view goes from row 40 to the top of the list: it follows the saved row, which was in two places.
  21500444,
  // A row that is edited was drawn on the other side of a place that loads.
  21000551, 21000861,
  // The user scrolled on to a page that was on its way: the held row stayed.
  21700445,
  // A row that was edited left when a save had the list read once more, and one whose save had ended stayed.
  61020675,
  61030443, 61010686, 61020480,
  // It stood beside a row that had gone to its place in the read before.
  180001278,
  // The same while the grid had the list read for live changes that wait.
  61001332, 61010291,
];
