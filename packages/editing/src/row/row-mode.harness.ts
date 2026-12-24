/**
 * Test-only: row mode under random acts, against a model of the form and of what is open. It knows a session
 * by `RowModeSession` alone. The model has the values, what was typed, and for each check that is under way
 * what it was asked about; it knows nothing of how the session keeps count. After each act:
 *
 * - the form has the values of the model: what was typed, or after a cancel those from before or of the last
 *   reset, and what is calculated from them, in every line;
 * - a row closes for a cancel, a removal, or a "valid" about the values that it still has; `validateAll`
 *   says true only for a form that is still the one that was checked;
 * - an answer about anything older opens, closes and focuses nothing; one that still counts takes the focus
 *   only if the user has done nothing since;
 * - an error on screen is true for the value beside it, and after an answer none is missing;
 * - a row says that it is being checked exactly while an answer could still close it;
 * - whoever listens to a row has heard of everything that it shows now;
 * - after the end, no answer does anything and nobody listens.
 *
 * An act is four numbers, so that a sequence that fails can be made shorter.
 */
import {
  createLateForm,
  emptyLine,
  formErrors,
  hasTwins,
  noteFor,
  numberOf,
  type LateCheck,
  type LateForm,
  type LateFormOptions,
  type Line,
} from "./late-form.harness";

export interface RowModeEvent {
  readonly kind: string;
  readonly rowId?: string;
  readonly columnId?: string | undefined;
}
/** What the test needs of a session. */
export interface RowModeSession {
  attach(): () => void;
  openRow(rowId: string, options?: { readonly columnId?: string }): unknown;
  commitRow(rowId: string, columnId?: string): Promise<{ readonly status: string }>;
  cancelRow(rowId: string): void;
  validateAll(): Promise<boolean>;
  addRow(): { readonly ok: boolean };
  duplicateRow(rowId: string): { readonly ok: boolean };
  removeRow(rowId: string): { readonly ok: boolean };
  paste(
    target: { readonly rowId: string; readonly columnId: string },
    text: string,
  ): { readonly rows: number; readonly truncated: boolean; readonly droppedCells: number };
  setText(rowId: string, columnId: string, text: string): boolean;
  isOpen(rowId: string): boolean;
  getView(): { readonly openIds: readonly string[]; readonly formError: string | undefined };
  getRow(rowId: string): {
    readonly number: number;
    readonly isChecking: boolean;
    readonly message: string | undefined;
  };
  getCell(
    rowId: string,
    columnId: string,
  ): { readonly text: string; readonly error: string | undefined };
  subscribeRow(rowId: string, listener: () => void): () => void;
  onEvent(listener: (event: RowModeEvent) => void): () => void;
}
export interface MountedRowMode {
  readonly session: RowModeSession;
  /** What the cells of a closed row show, when there is a grid. */
  shown?(): Promise<ReadonlyMap<string, Line>>;
  /** Rows that the grid may not unmount. */
  kept?(): ReadonlySet<string>;
  end(): void;
}
export type MountRowMode = (form: LateForm) => MountedRowMode;

export type Act = readonly [kind: number, a: number, b: number, c: number];
export interface Scenario {
  readonly form: Pick<LateFormOptions, "lines" | "limits" | "bare">;
  readonly acts: readonly Act[];
}

const FIELDS = ["name", "amount", "note"] as const;
type Field = (typeof FIELDS)[number];
/** What is typed, and the value that it is. */
const WORDS: Readonly<Record<Field, readonly (readonly [string, string | null])[]>> = {
  name: [
    ["Ann", "Ann"],
    ["Bob", "Bob"],
    ["bad", "bad"],
    ["", null],
    ["Christopher", "Christopher"],
  ],
  amount: [
    ["5", "5"],
    ["1,250", "1250"],
    ["40", "40"],
    ["12x", "12x"],
    ["", null],
    ["1250", "1250"],
  ],
  note: [
    ["n", "n"],
    ["far too long a note", "far too long a note"],
    ["", null],
  ],
};
const NOTE_LENGTH = 12;

export const prng = (seed: number) => {
  let a = seed >>> 0;
  return (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
};
export const makeScenario = (seed: number, steps = 30): Scenario => {
  const rand = prng(seed);
  const pick = (n: number): number => Math.floor(rand() * n);
  const lines = Array.from({ length: 1 + pick(4) }, (_, at): Partial<Line> => {
    const name = pick(8) === 0 ? null : `Line ${at}`;
    return { name, amount: String(pick(30)), note: null, locked: pick(8) === 0 };
  });
  return {
    form: { lines, limits: { min: 1, max: 6 }, bare: pick(4) === 0 },
    acts: Array.from({ length: steps }, (): Act => [pick(100), pick(1000), pick(1000), pick(1000)]),
  };
};

interface Edit {
  before: Line;
  isNew: boolean;
  readonly texts: Map<Field, readonly [text: string, value: string | null]>;
  /** Counts what the user typed here. */
  typed: number;
  /** The state of the row whose check failed. */
  failed: string | undefined;
}
interface Asked {
  readonly rowId: string | undefined;
  readonly edit: Edit | undefined;
  readonly columnId: string | undefined;
  readonly parts: Set<LateCheck>;
  /** The state that it was asked about. */
  readonly state: string;
  readonly acts: number;
  readonly mounts: number;
  isValid: boolean;
  isOver: boolean;
  outcome: string | boolean | undefined;
}

const check = (isTrue: boolean, message: string): void => {
  if (!isTrue) throw new Error(message);
};
const same = (actual: unknown, expected: unknown, message: string): void => {
  if (Object.is(actual, expected)) return;
  const [a, b] = [JSON.stringify(actual), JSON.stringify(expected)];
  check(a === b, `${message}: ${a}, expected ${b}`);
};
const flush = async (): Promise<void> => {
  for (let round = 0; round < 12; round += 1) await Promise.resolve();
};

/** Undefined when the sequence passes; else what was wrong, after the acts that led there. */
export const runScenario = async (
  mount: MountRowMode,
  { form: options, acts }: Scenario,
  more: Partial<LateFormOptions> = {},
): Promise<string | undefined> => {
  let how: ReturnType<NonNullable<LateFormOptions["next"]>> = "late";
  const form = createLateForm({ ...options, ...more, next: () => how });
  const mounted = mount(form);
  const { session } = mounted;
  let detach = session.attach();
  const events: RowModeEvent[] = [];
  const stop = session.onEvent((event) => {
    if (event.kind !== "announce") events.push(event);
  });

  // ── The model ──
  let ids = [...form.getRowIds()];
  let lines = new Map(ids.map((id) => [id, form.getRow(id)]));
  /** Counts the changes of a line, and of the form. */
  const changes = new Map<string, number>();
  let formChanges = 0;
  const edits = new Map<string, Edit>();
  const asked: Asked[] = [];
  let userActs = 0;
  let mounts = 0;
  const trace: string[] = [];

  const stateOf = (id: string | undefined, edit?: Edit): string =>
    id === undefined ? `${formChanges}` : `${changes.get(id) ?? 0}/${edit?.typed ?? 0}`;
  const update = (order: readonly string[], next: ReadonlyMap<string, Line>): void => {
    let rest = 100;
    let isSame = order.length === ids.length && order.every((id, at) => id === ids[at]);
    const result = new Map<string, Line>();
    for (const id of order) {
      rest -= numberOf(next.get(id)!.amount);
      const line = { ...next.get(id)!, rest };
      if (JSON.stringify(line) !== JSON.stringify(lines.get(id))) {
        changes.set(id, (changes.get(id) ?? 0) + 1);
        isSame = false;
      }
      result.set(id, line);
    }
    if (!isSame) formChanges += 1;
    ids = [...order];
    lines = result;
    for (const id of edits.keys()) if (!lines.has(id)) edits.delete(id);
  };
  const put = (id: string, part: Partial<Line>): void =>
    update(ids, new Map(lines).set(id, { ...lines.get(id)!, ...part }));
  const drop = (id: string): void =>
    update(
      ids.filter((each) => each !== id),
      lines,
    );
  const open = (id: string, isNew = false): Edit => {
    const known = edits.get(id);
    if (known !== undefined) return known;
    const edit: Edit = {
      before: lines.get(id)!,
      isNew,
      texts: new Map(),
      typed: 0,
      failed: undefined,
    };
    edits.set(id, edit);
    return edit;
  };
  const typeInto = (id: string, field: Field, [text, value]: readonly [string, string | null]) => {
    const edit = edits.get(id)!;
    edit.texts.set(field, [text, value]);
    edit.typed += 1;
    if (lines.get(id)![field] === value) return;
    put(id, { ...(field === "name" ? { note: noteFor(value) } : {}), [field]: value });
  };
  const columnErrors = ({ locked, amount, note }: Line): Partial<Record<Field, true>> =>
    locked
      ? {}
      : {
          ...(amount !== null && !/^-?\d+$/.test(amount) ? { amount: true } : {}),
          ...((note?.length ?? 0) > NOTE_LENGTH ? { note: true } : {}),
        };
  const wrongFields = (line: Line): Field[] =>
    FIELDS.filter((field) => formErrors(line)[field] !== undefined || columnErrors(line)[field]);
  const isWrong = (line: Line): boolean =>
    wrongFields(line).length > 0 || formErrors(line).rest !== undefined;
  const counts = (one: Asked): boolean =>
    one.mounts === mounts &&
    (one.rowId === undefined
      ? one === asked.filter((each) => each.rowId === undefined).at(-1) &&
        one.state === stateOf(undefined)
      : edits.get(one.rowId) === one.edit && one.state === stateOf(one.rowId, one.edit));
  const running = (id: string): Asked | undefined =>
    asked.find((one) => one.rowId === id && !one.isOver && counts(one));
  const canAdd = (): boolean => ids.length < 6;

  // ── What an answer may do ──
  const focusFor = (one: Asked, id: string, isReopened: boolean): RowModeEvent[] => {
    const line = lines.get(id)!;
    if (one.acts !== userActs || line.locked) return [];
    const columnId = wrongFields(line)[0] ?? (isReopened ? undefined : one.columnId) ?? "name";
    return [{ kind: "focus-field", rowId: id, columnId }];
  };
  const arrived = (one: Asked, isFailure: boolean): void => {
    const isCounted = counts(one);
    one.isOver = true;
    const { rowId, edit } = one;
    let expected: string | boolean;
    let focus: RowModeEvent[] = [];
    const complete: string[] = [];
    if (rowId !== undefined) {
      if (!isCounted) expected = "superseded";
      else if (isFailure) {
        expected = "failed";
        edit!.failed = stateOf(rowId, edit);
        check(session.getRow(rowId).message !== undefined, "a check failed and the row is silent");
      } else if (one.isValid && Object.keys(columnErrors(lines.get(rowId)!)).length === 0) {
        expected = "committed";
        edits.delete(rowId);
        if (one.acts === userActs) focus = [{ kind: "closed", rowId, columnId: one.columnId }];
      } else {
        expected = "invalid";
        complete.push(rowId);
        focus = focusFor(one, rowId, false);
      }
    } else if (!isCounted) expected = false;
    else if (isFailure) {
      expected = false;
      check(session.getView().formError !== undefined, "a submit failed and the form is silent");
    } else {
      const wrong = ids.filter((id) => isWrong(lines.get(id)!));
      expected = one.isValid && wrong.length === 0;
      if (expected) edits.clear();
      else {
        for (const id of wrong) open(id);
        complete.push(...wrong);
        if (wrong.length > 0) focus = focusFor(one, wrong[0]!, true);
        if (hasTwins([...lines.values()]) && options.bare !== true) {
          same(session.getView().formError, "Names must differ", "the error of the form");
        }
      }
    }
    same(one.outcome, expected, "the outcome");
    same(events, focus, "focus moved by an answer");
    for (const id of complete) {
      const line = lines.get(id)!;
      const found = FIELDS.filter((field) => session.getCell(id, field).error !== undefined);
      same(found, wrongFields(line), `errors shown for ${id}`);
      if (formErrors(line).rest) check(session.getRow(id).message !== undefined, "no row error");
    }
  };

  // ── What is on screen, as those who listen know it ──
  const screen = new Map<string, { text: string; off: () => void }>();
  const look = (id: string): string =>
    JSON.stringify([session.getRow(id), FIELDS.map((field) => session.getCell(id, field))]);
  const watch = (): void => {
    for (const id of ids) {
      if (screen.has(id)) continue;
      const entry = { text: look(id), off: () => {} };
      entry.off = session.subscribeRow(id, () => void (entry.text = look(id)));
      screen.set(id, entry);
    }
    if (screen.size === ids.length) return;
    for (const [id, { off }] of screen) {
      if (lines.has(id)) continue;
      off();
      screen.delete(id);
    }
  };

  const compare = async (): Promise<void> => {
    same(form.getRowIds(), ids, "the order");
    for (const id of ids) {
      const { name, amount, note, locked, rest } = form.getRow(id);
      const line = lines.get(id)!;
      const { name: n, amount: a, note: t, locked: l, rest: r } = line;
      same([name, amount, note, locked, rest], [n, a, t, l, r], `the values of ${id}`);
      const edit = edits.get(id);
      check(session.isOpen(id) === (edit !== undefined), `${id} is ${edit ? "closed" : "open"}`);
      const { isChecking, message, number } = session.getRow(id);
      check(isChecking === (running(id) !== undefined), `${id}: isChecking is ${isChecking}`);
      check(number === ids.indexOf(id) + 1, `${id} has number ${number}`);
      const isTrue =
        edit?.failed === stateOf(id, edit) ||
        formErrors(line).rest !== undefined ||
        (locked && wrongFields(line).length > 0);
      check(message === undefined || isTrue, `${id} says "${message}"`);
      for (const field of FIELDS) {
        const { text, error } = session.getCell(id, field);
        const [words, value] = edit?.texts.get(field) ?? [];
        const wanted = value !== undefined && value === line[field] ? words : (line[field] ?? "");
        if (edit !== undefined) same(text, wanted, `the text of ${id}.${field}`);
        check(
          error === undefined || wrongFields(line).includes(field),
          `${id}.${field} says "${error}" of ${JSON.stringify(line[field])}`,
        );
      }
      const heard = screen.get(id)?.text;
      const now = heard === undefined ? undefined : look(id);
      check(heard === now, `${id} on screen: ${heard}, expected ${now}`);
    }
    same(
      session.getView().openIds,
      ids.filter((id) => edits.has(id)),
      "the open rows",
    );
    if (mounted.kept) same([...mounted.kept()].sort(), [...edits.keys()].sort(), "the kept rows");
    const shown = await mounted.shown?.();
    for (const [id, row] of shown ?? []) {
      if (edits.has(id)) continue;
      same(row, form.getRow(id), `the cells of ${id}`);
    }
  };

  const act = async ([kind, a, b, c]: Act): Promise<void> => {
    const pickFrom = <T>(all: readonly T[], n: number): T | undefined => all[n % all.length];
    const id = pickFrom(ids, a)!;
    const openId = pickFrom(
      ids.filter((each) => edits.has(each)),
      a,
    );
    const field = FIELDS[b % 3]!;
    events.length = 0;
    if (kind < 22) {
      if (openId === undefined) return;
      const word = pickFrom(WORDS[field], c)!;
      trace.push(`type "${word[0]}" into ${openId}.${field}`);
      const { locked } = lines.get(openId)!;
      if (!locked) userActs += 1;
      check(session.setText(openId, field, word[0]) === !locked, "setText and a locked row");
      if (!locked) typeInto(openId, field, word);
    } else if (kind < 40 || (kind >= 72 && kind < 79)) {
      const isForm = kind >= 72;
      const rowId = isForm ? undefined : (openId ?? id);
      const edit = rowId === undefined ? undefined : edits.get(rowId);
      if (rowId !== undefined && edit === undefined) {
        trace.push(`commit ${rowId}, which is closed`);
        same((await session.commitRow(rowId)).status, "closed", "the outcome");
        return;
      }
      const isBusy = rowId !== undefined && running(rowId) !== undefined;
      if (!isBusy) userActs += 1;
      const isLate = isForm && options.bare === true;
      how = isLate || c % 10 < 7 ? "late" : c % 10 < 9 ? "at once" : "throws at once";
      const before = new Set(form.checks);
      const one: Asked = {
        rowId,
        edit,
        columnId: rowId === undefined ? undefined : field,
        parts: new Set(),
        state: stateOf(rowId, edit),
        acts: userActs,
        mounts,
        isValid: true,
        isOver: false,
        outcome: undefined,
      };
      trace.push(`${rowId === undefined ? "submit" : `commit ${rowId}`}${isBusy ? " again" : ""}`);
      if (!isBusy) asked.push(one);
      const answer = isForm
        ? session.validateAll()
        : session.commitRow(rowId!, field).then(({ status }) => status);
      void answer.then(
        (outcome) => void (one.outcome = outcome),
        () => void (one.outcome = "an exception"),
      );
      for (const each of form.checks) if (!before.has(each)) one.parts.add(each);
      const wasLate = how === "late";
      if (!wasLate && !isBusy)
        trace[trace.length - 1] += `, which ${how.replace("at once", "answers at once")}`;
      const about = rowId === undefined ? [...lines.values()] : [lines.get(rowId)!];
      const isFine = about.every((line) => Object.keys(formErrors(line)).length === 0);
      await flush();
      if (isBusy) {
        same([one.outcome, one.parts.size], ["busy", 0], "a second commit");
      } else if (!wasLate) {
        one.isValid = isFine && (rowId !== undefined || !hasTwins(about));
        arrived(one, how === "throws at once");
      } else check(one.parts.size > 0, "nothing was checked");
    } else if (kind < 47) {
      const target = openId ?? id;
      const edit = edits.get(target);
      trace.push(`cancel ${target}`);
      session.cancelRow(target);
      if (edit === undefined) return;
      userActs += 1;
      if (edit.isNew && ids.length > 1) drop(target);
      else {
        edits.delete(target);
        put(target, edit.before);
      }
    } else if (kind < 55) {
      trace.push(`open ${id}`);
      userActs += 1;
      session.openRow(id, { columnId: field });
      open(id);
    } else if (kind < 62) {
      const from = kind < 59 ? undefined : id;
      trace.push(from === undefined ? "add" : `duplicate ${from}`);
      userActs += 1;
      const isAllowed = canAdd();
      const result = from === undefined ? session.addRow() : session.duplicateRow(from);
      check(result.ok === isAllowed, "a row over the limit, or none under it");
      if (!isAllowed) return;
      const added = form.getRowIds().find((each) => !lines.has(each))!;
      const order = [...ids];
      order.splice(from === undefined ? ids.length : ids.indexOf(from) + 1, 0, added);
      update(order, new Map(lines).set(added, from ? lines.get(from)! : emptyLine));
      open(added, true);
    } else if (kind < 66) {
      trace.push(`remove ${id}`);
      userActs += 1;
      check(session.removeRow(id).ok === ids.length > 1, "a removal and the limit");
      if (ids.length > 1) drop(id);
    } else if (kind < 72) {
      const width = 1 + (c % (3 - (b % 3)));
      const rows = Array.from({ length: 1 + (Math.floor(c / 8) % 3) }, (_, y) =>
        Array.from({ length: width }, (__, x) => {
          const words = WORDS[FIELDS[(b % 3) + x]!].filter(([text]) => text !== "");
          return words[(c + y * 7 + x * 3) % words.length]!;
        }),
      );
      const text = rows.map((cells) => cells.map(([word]) => word).join("\t")).join("\n");
      trace.push(`paste ${JSON.stringify(text)} at ${id}.${field}`);
      userActs += 1;
      const outcome = session.paste({ rowId: id, columnId: field }, text);
      const first = ids.indexOf(id);
      let refused = 0;
      let done = 0;
      for (const [y, cells] of rows.entries()) {
        let target = ids[first + y];
        if (target === undefined) {
          if (!canAdd()) break;
          target = form.getRowIds()[first + y]!;
          update([...ids, target], new Map(lines).set(target, emptyLine));
          open(target, true);
        }
        done += 1;
        if (lines.get(target)!.locked) {
          refused += cells.length;
          continue;
        }
        open(target);
        for (const [x, [words, value]] of cells.entries()) {
          // What was read is shown as the value that it is.
          const isRead = words !== "12x";
          typeInto(target, FIELDS[(b % 3) + x]!, [isRead ? (value ?? "") : words, value]);
        }
      }
      same(outcome.rows, done, "pasted rows");
      same(outcome.truncated, done < rows.length, "a paste that was cut");
      same(outcome.droppedCells, refused, "cells that a paste could not write");
    } else if (kind < 84) {
      const part: Partial<Line> =
        c % 6 === 0
          ? { locked: !lines.get(id)!.locked }
          : { [field]: pickFrom(WORDS[field], c)![1] };
      const isReset = b % 4 === 0;
      trace.push(
        `the form ${isReset ? "is reset with" : "writes"} ${JSON.stringify(part)} into ${id}`,
      );
      form[isReset ? "replace" : "write"](id, part);
      put(id, part);
      const edit = edits.get(id);
      if (isReset && edit) Object.assign(edit, { before: lines.get(id)!, isNew: false });
    } else if (kind < 86) {
      const to = b % ids.length;
      trace.push(`the form moves ${id} to ${to}`);
      form.move(id, to);
      const order = ids.filter((each) => each !== id);
      order.splice(to, 0, id);
      update(order, lines);
    } else if (kind < 87) {
      if (ids.length < 2) return;
      trace.push(`the form removes ${id}`);
      form.remove!(id);
      drop(id);
    } else if (kind < 88) {
      trace.push("unmounted and mounted again");
      detach();
      detach = session.attach();
      mounts += 1;
    } else {
      const one = pickFrom(form.checks, a);
      if (one === undefined) return;
      const owner = asked.find(({ parts }) => parts.has(one));
      const isFailure = c % 6 === 0;
      trace.push(
        `the check of ${one.rowId ?? "the form"} ${isFailure ? "fails" : one.isValid ? "says valid" : "says invalid"}`,
      );
      if (isFailure) one.fail();
      else one.answer();
      await flush();
      if (owner === undefined || owner.isOver) {
        same(events, [], "focus moved by an answer that nobody waits for");
        return;
      }
      owner.parts.delete(one);
      owner.isValid &&= one.isValid;
      if (isFailure || owner.parts.size === 0) arrived(owner, isFailure);
      else same(events, [], "focus moved by a part of an answer");
    }
    await flush();
  };

  try {
    await compare();
    for (const each of acts) {
      watch();
      await act(each);
      watch();
      await compare();
    }
    trace.push("the end");
    detach();
    for (const { off } of screen.values()) off();
    events.length = 0;
    const calls = form.callCount();
    const state = JSON.stringify(ids.map((id) => form.getRow(id)));
    for (const each of Array.from(form.checks)) {
      each.answer();
      await flush();
    }
    same(events, [], "events after the end");
    same(form.callCount(), calls, "calls after the end");
    same(JSON.stringify(ids.map((id) => form.getRow(id))), state, "the form after the end");
    if (mounted.kept) same([...mounted.kept()], [], "rows kept after the end");
    for (const [id, row] of (await mounted.shown?.()) ?? []) {
      same(row, form.getRow(id), `the cells of ${id} after the end`);
    }
    stop();
    mounted.end();
    same(form.listenerCount(), 0, "listeners after the end");
    return undefined;
  } catch (error) {
    stop();
    detach();
    mounted.end();
    const { message, stack } = error as Error;
    const where = process.env.BMESH_ROW_TRACE ? `\n${stack}` : "";
    return `${trace.map((step, at) => `${at + 1}. ${step}`).join("\n")}\n=> ${message}${where}`;
  }
};

/** The same failure with fewer acts and lines. */
export const shorten = async (
  mount: MountRowMode,
  scenario: Scenario,
  more?: Partial<LateFormOptions>,
): Promise<{ readonly scenario: Scenario; readonly failure: string }> => {
  const kindOf = (failure: string | undefined): string | undefined =>
    failure
      ?.slice(failure.lastIndexOf("\n=> "))
      .replace(/[rn]\d+|"[^"]*"|\d+/g, "")
      .slice(0, 34);
  let best = scenario;
  let failure = (await runScenario(mount, scenario, more))!;
  const wanted = kindOf(failure);
  const attempt = async (next: Scenario): Promise<boolean> => {
    const found = await runScenario(mount, next, more);
    if (found === undefined || kindOf(found) !== wanted) return false;
    best = next;
    failure = found;
    return true;
  };
  for (let size = Math.ceil(best.acts.length / 2); size >= 1; size = Math.floor(size / 2)) {
    for (let at = 0; at < best.acts.length; ) {
      const acts = [...best.acts.slice(0, at), ...best.acts.slice(at + size)];
      if (!(await attempt({ ...best, acts }))) at += size;
    }
  }
  while (best.form.lines.length > 1) {
    const lines = best.form.lines.slice(0, -1);
    if (!(await attempt({ ...best, form: { ...best.form, lines } }))) break;
  }
  return { scenario: best, failure };
};
