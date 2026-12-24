import { describe, expect, it } from "vitest";
import { createDraftStore } from "../draft-store";
import { createLateForm, emptyLine, type LateFormOptions } from "../row/late-form.harness";
import { checkDraftSource, type DraftSourceTrial } from "./check-draft-source";
import type { Line } from "../row/late-form.harness";
import type { DraftSource } from "../types";

const lines = [{ name: "a", amount: "1" }, { name: "b", amount: "2" }, { name: "c" }];
const lateForm = (more: Partial<LateFormOptions> = {}): DraftSource<Line> => {
  const form = createLateForm({ lines, ...more });
  // Nobody answers by hand here: each check is late by a task.
  const late = (run: () => Promise<boolean> | boolean) => {
    const answer = run();
    setTimeout(() => form.checks[0]?.answer());
    return answer;
  };
  return {
    ...form,
    validateRow: (id) => late(() => form.validateRow(id)),
    ...(form.validateAll && { validateAll: () => late(() => form.validateAll!()) }),
  };
};
const trial = (create: () => DraftSource<Line>): DraftSourceTrial<Line> => ({
  create,
  field: "amount",
  valid: "7",
  invalid: "12x",
  newRow: () => ({ ...emptyLine }),
});

describe("checkDraftSource", () => {
  it("finds nothing in a form as row mode needs it, with and without what is optional", async () => {
    expect(await checkDraftSource(trial(() => lateForm()))).toEqual([]);
    expect(await checkDraftSource(trial(() => lateForm({ bare: true })))).toEqual([]);
  });

  it.each<[string, (form: DraftSource<Line>) => Partial<DraftSource<Line>>]>([
    ["getRow: a new object without", (form) => ({ getRow: (id) => ({ ...form.getRow(id) }) })],
    ["getRowIds: a new array without", (form) => ({ getRowIds: () => [...form.getRowIds()] })],
    ["subscribe: not called for a new value", () => ({ subscribe: () => () => {} })],
    ["subscribeRow: not called", () => ({ subscribeRow: () => () => {} })],
    ["restoreRow: the row is not", () => ({ restoreRow: () => {} })],
    ["validateRow: accepts a wrong", () => ({ validateRow: () => true })],
    ["insert: the row is not at", () => ({ insert: () => "x" })],
    ["batch: does not tell once", () => ({ batch: (run) => run() })],
  ])("finds: %s", async (problem, change) => {
    const create = () => {
      const form = lateForm();
      return { ...form, ...change(form) };
    };
    expect((await checkDraftSource(trial(create))).join("\n")).toContain(problem);
  });

  it("finds a form that writes the errors of old answers, and one that calculates nothing", async () => {
    const old = await checkDraftSource(trial(() => lateForm({ writesOldErrors: true })));
    expect(old.join("\n")).toContain("written by the answer about an older value");
    const lazy = await checkDraftSource(trial(() => lateForm({ forgetsToCalculate: true })));
    expect(lazy.join("\n")).toContain("calculated in other rows");
  });

  /** The source of a form that calls nobody while this member runs. */
  const mute = (
    form: DraftSource<Line>,
    name: "insert" | "duplicate" | "remove" | "restoreRow",
  ) => {
    let isMute = false;
    return {
      subscribe: (listener: () => void) => form.subscribe(() => void (isMute || listener())),
      [name]: (...args: never[]) => {
        isMute = true;
        try {
          return (form[name] as (...all: never[]) => unknown)(...args);
        } finally {
          isMute = false;
        }
      },
    };
  };
  it.each<[string, (form: DraftSource<Line>) => Partial<DraftSource<Line>>]>([
    ["insert tells nobody: the row is not drawn", (form) => mute(form, "insert")],
    ["duplicate tells nobody", (form) => mute(form, "duplicate")],
    ["remove tells nobody: the row stays on screen", (form) => mute(form, "remove")],
    ["restoreRow tells nobody: other rows keep a wrong total", (form) => mute(form, "restoreRow")],
    [
      "getRowIds is another array after validateAll: no form is ever valid",
      (form) => {
        let ids = form.getRowIds();
        const isSame = (now: readonly string[]): boolean =>
          now.length === ids.length && now.every((id, at) => id === ids[at]);
        return {
          getRowIds: () => (isSame(form.getRowIds()) ? ids : (ids = form.getRowIds())),
          async validateAll() {
            const isValid = await form.validateAll!();
            ids = [...form.getRowIds()];
            return isValid;
          },
        };
      },
    ],
    [
      "validateAll writes the errors of an old answer",
      (form) => {
        const old = new Map<string, Record<string, string>>();
        return {
          async validateAll() {
            const wrong = form.getRowIds().filter((id) => form.getRow(id).amount === "12x");
            await form.validateAll!();
            for (const id of wrong) old.set(id, { amount: "No number" });
            return wrong.length === 0;
          },
          setField(id, field, value) {
            old.delete(id);
            form.setField(id, field, value);
          },
          getErrors: (id) => ({ ...form.getErrors(id), ...old.get(id) }),
        };
      },
    ],
  ])("does not pass a source where %s", async (_name, change) => {
    const create = () => {
      const form = lateForm();
      return { ...form, ...change(form) };
    };
    expect(await checkDraftSource(trial(create))).not.toEqual([]);
  });

  it("the draft store is such a source", async () => {
    const problems = await checkDraftSource<{ name: string; amount: string }>({
      create: () => {
        const store = createDraftStore<{ name: string; amount: string }>({
          empty: () => ({ name: "", amount: "" }),
          validate: ({ amount }): Record<string, string> =>
            amount === "12x" ? { amount: "No number" } : {},
        });
        for (const name of ["a", "b", "c"]) store.add({ name, amount: "1" });
        return store as DraftSource<{ name: string; amount: string }>;
      },
      field: "amount",
      valid: "7",
      invalid: "12x",
      newRow: () => ({ name: "", amount: "" }),
    });
    expect(problems).toEqual([]);
  });
});
