/**
 * Test-only: the rules of row mode over a form alone, without a grid, columns or a locale. It shows that the
 * random test can be passed, and with a `Fault` that the test finds what it is for. The mode itself takes its
 * place in `row-mode.fuzz.test.ts`.
 *
 * A check is remembered by the line that it is about. Because a line is another object after a change, "is it
 * still the same object?" is all that has to be asked when the answer comes; nothing is counted or locked.
 */
import { emptyLine, type LateForm, type Line } from "./late-form.harness";
import type { RowModeEvent, RowModeSession } from "./row-mode.harness";

export const FAULTS = [
  "an old answer closes the row",
  "an old answer sends the form",
  "a check goes on while the user types",
  "an answer always takes the focus",
  "a check that throws says nothing",
  "the rules of the columns are not asked",
  "lines of a paste stay after Escape",
  "an answer counts after the end",
  "Escape goes back over a reset",
] as const;
export type Fault = (typeof FAULTS)[number];

type Field = "name" | "amount" | "note";
const FIELDS: readonly Field[] = ["name", "amount", "note"];
interface OpenRow {
  readonly snapshot: Line;
  readonly base: Line | undefined;
  readonly isNew: boolean;
  readonly texts: Map<Field, { readonly text: string; readonly value: string | null }>;
  isTried: boolean;
  checking: { readonly line: Line } | undefined;
  failed: Line | undefined;
}

const FAILED = "It could not be checked";
const isAmount = (text: string): boolean => /^-?[\d,]+$/.test(text);
const read = (field: Field, text: string): string | null => {
  if (text === "") return null;
  return field === "amount" && isAmount(text) ? text.replaceAll(",", "") : text;
};
const refusal = (line: Line | undefined, field: Field): string | undefined => {
  if (line === undefined || line.locked) return undefined;
  if (field === "amount" && !isAmount(line.amount ?? "0")) return "Enter a number";
  return field === "note" && (line.note?.length ?? 0) > 12 ? "Too long" : undefined;
};

export const createReferenceSession = (form: LateForm, fault?: Fault): RowModeSession => {
  const open = new Map<string, OpenRow>();
  const rowListeners = new Map<string, Set<() => void>>();
  const eventListeners = new Set<(event: RowModeEvent) => void>();
  /** Counts what the user does. */
  let acts = 0;
  let submit: object | undefined;
  let failure: string | undefined;
  let detach: (() => void) | undefined;
  let order = form.getRowIds();

  const line = (rowId: string): Line | undefined => form.getRow(rowId);
  const emit = (event: RowModeEvent): void => {
    for (const listener of eventListeners) listener(event);
  };
  const rowChanged = (rowId: string): void => {
    for (const listener of Array.from(rowListeners.get(rowId) ?? [])) listener();
  };
  const isRefused = (rowId: string): boolean =>
    fault !== "the rules of the columns are not asked" &&
    FIELDS.some((field) => refusal(line(rowId), field) !== undefined);
  const errorOf = (rowId: string, field: Field): string | undefined =>
    (open.get(rowId)?.isTried ? refusal(line(rowId), field) : undefined) ??
    form.getErrors(rowId)[field];
  const close = (rowId: string): void => {
    const state = open.get(rowId);
    if (state === undefined) return;
    state.checking = undefined;
    open.delete(rowId);
    rowChanged(rowId);
  };
  const start = (rowId: string, isNew = false): OpenRow => {
    const known = open.get(rowId);
    if (known !== undefined) return known;
    const state: OpenRow = {
      snapshot: form.getRow(rowId),
      base: form.getBase!(rowId),
      isNew,
      texts: new Map(),
      isTried: false,
      checking: undefined,
      failed: undefined,
    };
    open.set(rowId, state);
    return state;
  };
  const focusError = (rowId: string, otherwise = "name"): void => {
    if (line(rowId)?.locked !== false) return;
    const columnId = FIELDS.find((field) => errorOf(rowId, field) !== undefined) ?? otherwise;
    emit({ kind: "focus-field", rowId, columnId });
  };
  const takesFocus = (asked: number): boolean =>
    asked === acts || fault === "an answer always takes the focus";
  const write = (rowId: string, field: Field, text: string, value: string | null): void => {
    const state = open.get(rowId)!;
    if (fault !== "a check goes on while the user types") state.checking = undefined;
    state.failed = undefined;
    state.texts.set(field, { text, value });
    form.setField(rowId, field, value);
    rowChanged(rowId);
  };
  const add = (rowId: string): { readonly ok: boolean } => {
    if (rowId === "") return { ok: false };
    start(rowId, true);
    return { ok: true };
  };
  const formChanged = (): void => {
    const now = form.getRowIds();
    failure = undefined;
    for (const rowId of Array.from(open.keys())) if (!now.includes(rowId)) close(rowId);
    if (now === order && form.subscribeRow !== undefined) return;
    order = now; // the lines have other numbers, or the form does not say which line changed
    for (const rowId of Array.from(rowListeners.keys())) rowChanged(rowId);
  };

  return {
    attach() {
      if (detach !== undefined) return detach;
      const off = form.subscribe(formChanged);
      detach = () => {
        off();
        detach = undefined;
        if (fault === "an answer counts after the end") return;
        submit = undefined;
        for (const [rowId, state] of open) {
          state.checking = undefined;
          rowChanged(rowId);
        }
      };
      return detach;
    },
    openRow(rowId) {
      acts += 1;
      start(rowId);
    },
    async commitRow(rowId, columnId) {
      const state = open.get(rowId);
      if (state === undefined) return { status: "closed" };
      const about = form.getRow(rowId);
      if (state.checking?.line === about) return { status: "busy" };
      const asked = (acts += 1);
      const own = (state.checking = { line: about });
      state.isTried = true;
      state.failed = undefined;
      rowChanged(rowId);
      let isValid: boolean | undefined;
      try {
        const answer = form.validateRow(rowId);
        isValid = typeof answer === "boolean" ? answer : await answer;
      } catch {
        // Said below.
      }
      const isOld = state.checking !== own || line(rowId) !== about;
      if (isOld && (fault !== "an old answer closes the row" || open.get(rowId) !== state)) {
        return { status: "superseded" };
      }
      state.checking = undefined;
      if (isValid === true && !isRefused(rowId)) {
        close(rowId);
        if (takesFocus(asked)) emit({ kind: "closed", rowId, columnId });
        return { status: "committed" };
      }
      if (isValid === undefined && fault !== "a check that throws says nothing") {
        state.failed = about;
      }
      rowChanged(rowId);
      if (isValid === undefined) return { status: "failed" };
      if (takesFocus(asked)) focusError(rowId, columnId);
      return { status: "invalid" };
    },
    cancelRow(rowId) {
      const state = open.get(rowId);
      if (state === undefined) return;
      acts += 1;
      const base = form.getBase!(rowId);
      const isReplaced = base !== state.base && fault !== "Escape goes back over a reset";
      const canRemove = form.getRowIds().length > (form.limits?.min ?? 0);
      if (state.isNew && !isReplaced && canRemove) form.remove!(rowId);
      else form.restoreRow(rowId, isReplaced ? base! : state.snapshot);
      close(rowId);
    },
    async validateAll() {
      const asked = (acts += 1);
      const own = (submit = {});
      for (const [rowId, state] of open) {
        state.isTried = true;
        rowChanged(rowId);
      }
      const ids = form.getRowIds();
      const about = ids.map((rowId) => form.getRow(rowId));
      let isValid: boolean | undefined;
      try {
        isValid = form.validateAll
          ? await form.validateAll()
          : (await Promise.all(ids.map((rowId) => form.validateRow(rowId)))).every(Boolean);
      } catch {
        // Said below.
      }
      const isSame =
        form.getRowIds() === ids && ids.every((rowId, at) => line(rowId) === about[at]);
      if (submit !== own || (!isSame && fault !== "an old answer sends the form")) return false;
      if (isValid === undefined) {
        failure = FAILED;
        return false;
      }
      if (isValid && !ids.some(isRefused)) {
        for (const rowId of Array.from(open.keys())) close(rowId);
        return true;
      }
      const wrong = ids.filter(
        (rowId) => isRefused(rowId) || Object.keys(form.getErrors(rowId)).length > 0,
      );
      for (const rowId of wrong) {
        start(rowId).isTried = true;
        rowChanged(rowId);
      }
      if (wrong[0] !== undefined && takesFocus(asked)) focusError(wrong[0]);
      return false;
    },
    addRow() {
      acts += 1;
      return add(form.insert!(form.getRowIds().length, emptyLine));
    },
    duplicateRow(rowId) {
      acts += 1;
      return add(form.duplicate!(rowId));
    },
    removeRow(rowId) {
      acts += 1;
      if (form.getRowIds().length <= (form.limits?.min ?? 0)) return { ok: false };
      form.remove!(rowId);
      return { ok: true };
    },
    paste({ rowId, columnId }, text) {
      acts += 1;
      const pasted = text.split("\n").map((cells) => cells.split("\t"));
      const first = form.getRowIds().indexOf(rowId);
      let rows = 0;
      let droppedCells = 0;
      for (const cells of pasted) {
        let target = form.getRowIds()[first + rows];
        if (target === undefined) {
          target = form.insert!(first + rows, emptyLine);
          if (target === "") break;
          start(target, fault !== "lines of a paste stay after Escape");
        }
        rows += 1;
        if (line(target)!.locked) {
          droppedCells += cells.length;
          continue;
        }
        start(target);
        for (const [at, cell] of cells.entries()) {
          const field = FIELDS[FIELDS.indexOf(columnId as Field) + at]!;
          const value = read(field, cell);
          write(target, field, value ?? "", value);
        }
      }
      return { rows, truncated: rows < pasted.length, droppedCells };
    },
    setText(rowId, columnId, text) {
      if (!open.has(rowId) || line(rowId)?.locked !== false) return false;
      acts += 1;
      write(rowId, columnId as Field, text, read(columnId as Field, text));
      return true;
    },
    isOpen: (rowId) => open.has(rowId),
    getView: () => ({
      openIds: form.getRowIds().filter((rowId) => open.has(rowId)),
      formError: form.getRootError?.() ?? failure,
    }),
    getRow(rowId) {
      const state = open.get(rowId);
      const now = line(rowId);
      const hidden = Object.entries(form.getErrors(rowId)).filter(
        ([field]) => now?.locked !== false || !FIELDS.includes(field as Field),
      );
      const isFailed = state?.failed !== undefined && state.failed === now;
      return {
        number: form.getRowIds().indexOf(rowId) + 1,
        isChecking: state?.checking !== undefined && state.checking.line === now,
        message: isFailed ? FAILED : hidden[0]?.[1],
      };
    },
    getCell(rowId, columnId) {
      const field = columnId as Field;
      const value = line(rowId)?.[field] ?? null;
      const typed = open.get(rowId)?.texts.get(field);
      return {
        text: typed?.value === value ? typed.text : (value ?? ""),
        error: errorOf(rowId, field),
      };
    },
    subscribeRow(rowId, listener) {
      const set = rowListeners.get(rowId) ?? new Set();
      rowListeners.set(rowId, set.add(listener));
      const off = form.subscribeRow?.(rowId, listener);
      return () => {
        off?.();
        set.delete(listener);
        if (set.size === 0) rowListeners.delete(rowId);
      };
    },
    onEvent(listener) {
      eventListeners.add(listener);
      return () => void eventListeners.delete(listener);
    },
  };
};
