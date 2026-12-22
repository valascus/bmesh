/**
 * Random sequences against an independent model of the server and of the user, compared after every
 * step:
 *
 * - A cell without a mark shows what the server has: a value from the time of the last thing the grid
 *   was told about that cell, or later. The user's own writes always count as told, whatever became
 *   of their answers. Only a write of someone else that nothing reported yet may be missing.
 * - Nothing is sent that the user did not commit, and one save of a cell at a time.
 * - What the user entered stays somewhere (editor, mark or list) until it is saved or they drop it.
 *
 * At rest, after one refresh, the grid equals the server. `BMESH_EDIT_SEED` runs one seed,
 * `BMESH_EDIT_RUNS` more of them.
 */
import { describe, expect, it } from "vitest";
import { editSeamsOf, gridError, Operator, type LivePatch } from "@bmesh/core";
import { mountCells, type CellHarness, type Item, type PendingSave } from "./cell.harness";

const RUNS = Number(process.env.BMESH_EDIT_RUNS ?? 400);
const ONE = process.env.BMESH_EDIT_SEED;
/** `BMESH_EDIT_FROM=20001` starts there, for seeds that nobody has run yet. */
const FROM = Number(process.env.BMESH_EDIT_FROM ?? 1);
/** `BMESH_EDIT_TRACE=r1.amount` logs that cell after every step. */
const TRACE = process.env.BMESH_EDIT_TRACE;
const STEPS = 70;
/** Few rows: what happens to one cell has to overlap. */
const ROWS = 3;
const FIELDS = ["name", "amount", "due", "status"] as const;
type FieldName = (typeof FIELDS)[number];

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

const plain = (text: string): string => text.replace(/[£,]/g, "");

const run = async (seed: number, live: boolean): Promise<string[]> => {
  const next = random(seed);
  const pick = <T>(items: readonly T[]): T => items[next(items.length)]!;
  const verdicts: { settle(message?: string): void }[] = [];
  const checksNames = next(3) === 0;
  const h: CellHarness = await mountCells({
    rows: ROWS,
    live,
    afterEdit: next(2) === 0 ? "hold" : "move",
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
  /** Patches on their way through the frame. */
  let arriving: [string, number][] = [];
  const entered = new Map<string, Entered>();
  const committed = new Set<string>();
  const handledAt = new Map<PendingSave, number>();
  const seenSaves = new Set<PendingSave>();
  const handled = new Map<PendingSave, Item>();
  /** Texts that lost their cell when the adapter was replaced. */
  const orphans: { text: string; save: PendingSave | undefined }[] = [];
  const orphanSaves = new Set<PendingSave>();
  let clock = 0;
  let counter = 0;
  /** Changes in the view that keep patches back, see "in a grouped view" in the docs. */
  let grouped = false;

  const keyOf = (rowId: string, field: string): string => `${rowId}.${field}`;
  const record = (row: Item): void => {
    for (const field of FIELDS) {
      const key = keyOf(row.id, field);
      const versions = history.get(key) ?? [];
      if (versions.at(-1)?.value !== row[field])
        versions.push({ at: (clock += 1), value: row[field] });
      history.set(key, versions);
    }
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
  const isValid = (text: string): boolean => !/\.\d{3}/.test(text);
  const shownOn = (key: string): string | null => {
    const [rowId, field] = key.split(".") as [string, FieldName];
    const { marks } = h.session.getView();
    const saved = marks.find((m) => m.rowId === rowId && m.columnId === field);
    if (saved) return plain(saved.text);
    // A new query keeps the rows of the last one on screen, also when they are not loaded any more.
    const kept = h.api.getSnapshot().rows.find((row) => row.kind === "data" && row.rowId === rowId);
    const row = h.api.getRow(rowId) ?? (kept?.kind === "data" ? kept.row : undefined);
    return row?.[field] ?? null;
  };
  const phaseOn = (key: string): string | undefined =>
    h.session.getEditing().find((c) => keyOf(c.rowId, c.columnId) === key)?.phase;
  const flightOn = (key: string): PendingSave | undefined =>
    h.saves.find((s) => !orphanSaves.has(s) && keyOf(s.request.rowId, s.request.columnId) === key);
  const isVisible = (rowId: string): boolean =>
    h.api.getSnapshot().rowIdByIndex.includes(rowId) ||
    h.api._displayRows().indexOf(rowId) !== undefined;

  // ── The user ──

  /** The text in the open editor, once typed. */
  let typed: { key: string; text: string; checking: boolean } | undefined;
  const openKey = (): string | undefined => {
    const { editor } = h.session.getView();
    return editor && keyOf(editor.rowId, editor.columnId);
  };
  /** The user committed `text`: what must become of it. */
  const accept = (
    key: string,
    text: string,
    isUnknown: boolean,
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
    const field = key.split(".")[1] as FieldName;
    return {
      key,
      text,
      isTyped: typed?.key === key,
      isUnsent: entry.draft !== undefined || entry.sent?.failed === true,
      isUnknown: isDoubtful(key),
      hasFlight: flightOn(key) !== undefined,
      known: [
        toldValue(key) ?? null,
        savedOver.get(key) ?? null,
        // Of a row that went meanwhile: what the user saw when the editor opened.
        row === undefined ? (h.session.getView().editor?.row[field] ?? null) : row[field],
        history.get(key)!.at(-1)!.value,
      ],
      isVisible:
        isVisible(rowId) &&
        h.api.getSnapshot().columnLayout.visibleMain.some(({ id }) => id === field),
    };
  };
  /** The mark that the open editor hides. */
  const doubtful = new Set<string>();
  const savedOver = new Map<string, string>();
  const isDoubtful = (key: string): boolean => doubtful.has(key);
  const noteMarks = (): void => {
    const covered = openKey();
    for (const key of [...doubtful, ...savedOver.keys()]) {
      if (key !== covered) {
        doubtful.delete(key);
        savedOver.delete(key);
      }
    }
    for (const { rowId, columnId, phase, text } of h.session.getView().marks) {
      if (phase === "unknown") doubtful.add(keyOf(rowId, columnId));
      if (phase === "saved") savedOver.set(keyOf(rowId, columnId), plain(text));
    }
  };

  const commitOpen = async (source: "enter" | "blur" | "tab"): Promise<void> => {
    const before = beforeCommit();
    if (before === undefined) return;
    const { key, text, isTyped, isUnsent, isUnknown, known } = before;
    const entry = of(key);
    const byBlur = source === "blur";
    const askedBefore = verdicts.length;
    if (source === "tab") void h.session.commitAndMove(pick([1, -1]));
    else void h.session.commit(source);
    if (text === undefined || (!isTyped && (byBlur || !isUnsent))) {
      typed = undefined;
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
          if (message === undefined) accept(key, text, true, [], flightOn(key) !== undefined);
          else Object.assign(of(key), { checking: undefined, draft: text });
        } else if (isCurrent && !byBlur && typed === again && openKey() === key) {
          if (message === undefined) {
            accept(key, text, true, [], flightOn(key) !== undefined);
            typed = undefined;
          }
        }
        settle(message);
      };
    } else {
      accept(key, text, isUnknown, known, before.hasFlight);
      typed = undefined;
    }
    log.push(`commit ${key}=${String(text)} by ${source}`);
    if (TRACE !== undefined)
      log.push(
        `   visible ${before.isVisible} index ${h.api._displayRows().indexOf(key.split(".")[0]!)} ${h.api.getSnapshot().queryState.kind} ${phaseOn(key)} typed ${isTyped}`,
      );
    await Promise.resolve();
    if (source === "tab") takeBack();
  };
  const asked = new Map<string, object>();

  const openCell = async (key: string, byUser: boolean): Promise<boolean> => {
    const [rowId, field] = key.split(".") as [string, FieldName];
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
    const text = valueFor(key.split(".")[1] as FieldName);
    h.session.setDraft(text);
    typed = { key, text, checking: false };
    log.push(`type ${key}=${text}`);
  };
  const someCell = (): string => keyOf(`r${next(ROWS)}`, pick(FIELDS));

  // ── The server ──

  const patchesOf = (before: Item, row: Item): LivePatch<Item>[] =>
    next(2) === 0
      ? [{ kind: "row-update", rowId: row.id, row, previousRow: before }]
      : FIELDS.filter((field) => before[field] !== row[field]).map((field) => ({
          kind: "cell-update" as const,
          rowId: row.id,
          field,
          value: row[field],
          previousValue: before[field],
        }));
  const isHeldBack = (): boolean => grouped;
  const deliver = (row: Item, field: string): void => {
    if (isHeldBack() || h.api.getRow(row.id) === undefined || h.api.status !== "running") return;
    arriving.push([keyOf(row.id, field), clock]);
  };
  const handle = (save: PendingSave): void => {
    const { rowId, columnId } = save.request;
    if (!h.server.rows.some(({ id }) => id === rowId)) return; // not found
    const row = save.handle();
    handled.set(save, row);
    record(row);
    handledAt.set(save, clock);
    // Own writes are always told: the user knows that they saved.
    const key = keyOf(rowId, columnId);
    own.set(key, history.get(key)!.at(-1)!.at);
    if (h.server.stream) deliver(row, columnId);
    log.push(`handle ${key}=${String(save.request.value)}`);
  };
  const conclude = (save: PendingSave, isStored: boolean): void => {
    const key = keyOf(save.request.rowId, save.request.columnId);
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
  const answer = (save: PendingSave): void => {
    const key = keyOf(save.request.rowId, save.request.columnId);
    const row = handled.get(save);
    const kind = next(row ? 5 : 2);
    if (row !== undefined && kind > 0) {
      log.push(`answer ${key}`);
      if (!orphanSaves.has(save)) answered.set(key, handledAt.get(save)!);
      conclude(save, true);
      save.answer(next(4) === 0 ? undefined : row);
    } else if (row === undefined && kind === 0) {
      log.push(`refuse ${key}`);
      conclude(save, false);
      save.fail(gridError("validation", "refused"));
    } else {
      log.push(`lose ${key} ${row ? "stored" : "not stored"}`);
      conclude(save, false);
      save.fail(new Error("network"));
    }
  };
  const foreign = (): void => {
    if (!live) return; // nothing would tell the grid
    const at = next(ROWS);
    const before = h.server.rows.find(({ id }) => id === `r${at}`);
    if (before === undefined) return;
    const field = pick(FIELDS);
    let value = valueFor(field);
    while (!isValid(value)) value = valueFor(field);
    const row: Item = { ...before, [field]: value };
    h.server.rows[h.server.rows.indexOf(before)] = row;
    record(row);
    deliver(row, field);
    log.push(`foreign ${keyOf(row.id, field)}=${value}`);
    h.emit(patchesOf(before, row));
  };
  const removeOrInsert = (): void => {
    if (!live) return;
    const id = `r${next(ROWS)}`;
    const index = h.server.rows.findIndex((row) => row.id === id);
    if (index >= 0) {
      const [row] = h.server.rows.splice(index, 1);
      const isHeard = h.api.status === "running";
      for (const field of FIELDS) {
        const entry = of(keyOf(id, field));
        if (entry.checking === undefined || !isHeard) continue;
        entry.draft = entry.checking;
        entry.checking = undefined;
      }
      if (isHeard && typed?.key.startsWith(`${id}.`)) {
        of(typed.key).draft = typed.text;
        typed = undefined;
      }
      log.push(`delete ${id}`);
      arriving = arriving.filter(([key]) => !key.startsWith(`${id}.`)); // the delete replaces them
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
    log.push(`insert ${id}`);
    h.emit([{ kind: "row-insert", rowId: id, row, index: at }]);
  };

  // ── The app ──

  const swapAdapter = (): void => {
    for (const [key, entry] of entered) {
      const flight = flightOn(key);
      const isWaiting = entry.sent?.waits === true;
      if (flight !== undefined) {
        orphans.push({ text: String(flight.request.value), save: flight });
        orphanSaves.add(flight);
      }
      const top = typed?.key === key ? typed.text : (entry.draft ?? entry.checking);
      if (top !== undefined) orphans.push({ text: top, save: undefined });
      else if (entry.sent && (isWaiting || entry.sent.failed)) {
        orphans.push({ text: entry.sent.value, save: undefined });
      }
    }
    if (typed && !entered.has(typed.key)) orphans.push({ text: typed.text, save: undefined });
    typed = undefined;
    entered.clear();
    asked.clear();
    arriving = [];
    log.push("setAdapter");
    const swapped = h.api.setAdapter(h.nextAdapter());
    if (!swapped.ok) problems.push(`setAdapter: ${swapped.error.message}`);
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
      const failed = h.session.getEditing().filter(({ phase }) => /^(error|draft)$/.test(phase));
      if (failed.length === 0) return;
      const { rowId, columnId } = pick(failed);
      const entry = of(keyOf(rowId, columnId));
      if (entry.draft !== undefined) entry.draft = undefined;
      else entry.sent = undefined;
      log.push(`discard ${keyOf(rowId, columnId)}`);
      h.session.discard(rowId, columnId);
    },
    () => {
      const entries = h.session
        .getView()
        .hidden.filter(({ id, phase }) => id.startsWith("lost:") && phase !== "saving");
      if (entries.length === 0) return;
      const { id, text } = pick(entries);
      const at = orphans.findIndex((o) => o.save === undefined && o.text === plain(text));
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
      arriving = []; // core reads the rows again instead of applying these
      h.api.setGroupBy(grouped ? ([{ field: "status" }] as never) : []);
      if (next(2) === 0) h.api.expandAllGroups();
    },
    () => {
      const column = pick(FIELDS);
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
    if (!now) return;
    arriving = arriving.filter((entry) => !patches.includes(entry));
    for (const [key, at] of patches) told.set(key, Math.max(told.get(key) ?? 0, at));
  };

  // ── The comparison ──

  const check = (): void => {
    for (const save of h.saves) {
      if (seenSaves.has(save)) continue;
      seenSaves.add(save);
      const { rowId, columnId, value } = save.request;
      const sent = `${keyOf(rowId, columnId)}=${String(value)}`;
      if (!committed.has(sent)) problems.push(`sent without a commit: ${sent}`);
      const key = keyOf(rowId, columnId);
      const flights = h.saves.filter(
        (s) => !orphanSaves.has(s) && keyOf(s.request.rowId, s.request.columnId) === key,
      );
      if (flights.length > 1) problems.push(`two saves of ${key} at a time`);
    }
    const { marks, hidden, editor } = h.session.getView();
    const isMarked = new Set<string>();
    const isAtRest = h.api.getSnapshot().queryState.kind === "success";
    for (const { rowId, columnId, phase } of marks) {
      if (phase !== "saved") isMarked.add(keyOf(rowId, columnId));
    }
    for (const { rowId, columnId } of hidden) isMarked.add(keyOf(rowId, columnId));
    if (editor) isMarked.add(keyOf(editor.rowId, editor.columnId));
    for (const row of h.api.getSnapshot().rows) {
      if (row.kind !== "data" || !h.server.rows.some(({ id }) => id === row.rowId)) continue;
      for (const field of FIELDS) {
        const key = keyOf(row.rowId, field);
        if (isMarked.has(key)) continue;
        // While a query loads the grid shows the rows of the one before, without later patches of
        // other people; a cell the user saved has to be right even then.
        const since = Math.max(own.get(key) ?? 0, isAtRest ? (told.get(key) ?? 0) : 0);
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
        if (typed?.key === key && h.session.getDraft() !== typed.text) {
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

  for (let i = 0; i < STEPS && problems.length === 0; i += 1) {
    await pick(steps)();
    await Promise.resolve();
    if (TRACE !== undefined) {
      const [rowId] = TRACE.split(".") as [string];
      const { queryState, rowIdByIndex } = h.api.getSnapshot();
      const last = history.get(TRACE)!.at(-1)!;
      const row = `${h.api.getRow(rowId) ? "loaded" : "-"} ${rowIdByIndex.includes(rowId) ? "shown" : "-"}`;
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
  grouped = false;
  h.api.setGroupBy([]);
  h.api.setFilter(undefined);
  for (const field of FIELDS) h.api.setColumnVisibility(field, true);
  await h.settle();
  for (
    let i = 0;
    i < 40 && (h.saves.length > 0 || h.reads.length > 0 || verdicts.length > 0);
    i += 1
  ) {
    verdicts.splice(0, 1)[0]?.settle();
    h.reads[0]?.answer();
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
    await h.settle();
  }
  h.api.refresh();
  await h.settle();
  check();
  const phases = h.session.getEditing().filter(({ rowId, phase }) => {
    const exists = h.server.rows.some(({ id }) => id === rowId);
    return exists && (phase === "saving" || phase === "unknown");
  });
  if (phases.length > 0) problems.push(`still open: ${JSON.stringify(phases)}`);
  const marked = new Set(h.session.getEditing().map((c) => keyOf(c.rowId, c.columnId)));
  for (const row of h.server.rows) {
    for (const field of FIELDS) {
      const key = keyOf(row.id, field);
      if (marked.has(key) || shownOn(key) === row[field]) continue;
      problems.push(
        `at rest ${key} shows ${String(shownOn(key))}, the server has ${String(row[field])}`,
      );
    }
  }
  h.api.destroy();
  return report(problems);

  function report(found: readonly string[]): string[] {
    return found.length === 0 ? [] : [`seed ${seed} live ${live}`, ...found, ...log];
  }
};

/** Seeds beyond the usual ones that found a bug once. */
const FOUND = [60807, 41184, 22057, 24080, 25312, 27051, 865, 944, 1292, 1990, 4409, 5487, 5795];

describe("T-ED-13 random edits, answers, patches and views against a model", () => {
  for (const live of [false, true]) {
    it(`after every step an unmarked cell is the server's (${live ? "live" : "polled"})`, async () => {
      const seeds =
        ONE === undefined
          ? [...FOUND, ...Array.from({ length: RUNS }, (_, i) => FROM + i)]
          : [Number(ONE)];
      for (const seed of seeds) expect(await run(seed, live)).toEqual([]);
    }, 180_000);
  }
});
