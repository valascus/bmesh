/**
 * The rules of `DraftSource` (see its type) as a test that an app runs against its own source, in any test
 * runner: `expect(await checkDraftSource({ … })).toEqual([])`.
 */
import { deepValueEquals } from "@bmesh/core/internal";
import type { DraftSource } from "../types";

export interface DraftSourceTrial<TRow> {
  /** A new form each time, with three rows or more. Each passes its rules, and no error shows yet. */
  readonly create: () => DraftSource<TRow>;
  /** A field; best one that something is calculated from, also in other rows. */
  readonly field: keyof TRow & string;
  /** Another value for it in the second row, which its rules accept. */
  readonly valid: unknown;
  /** One that they refuse. */
  readonly invalid: unknown;
  /** A row to add. Without it `insert` is not tried. */
  readonly newRow?: () => TRow;
}

/** What the source does wrong, in words. Empty: it does all that row mode needs. */
export const checkDraftSource = async <TRow extends object>({
  create,
  field,
  valid,
  invalid,
  newRow,
}: DraftSourceTrial<TRow>): Promise<readonly string[]> => {
  const problems: string[] = [];
  const expect = (isTrue: boolean, problem: string): void => {
    if (!isTrue && !problems.includes(problem)) problems.push(problem);
  };
  /** One trial on a form of its own. */
  const trial = async (
    name: string,
    run: (source: DraftSource<TRow>, ids: readonly [string, string, string]) => unknown,
  ): Promise<void> => {
    try {
      const source = create();
      const ids = source.getRowIds();
      if (ids.length < 3) throw new Error("the trial needs three rows");
      await run(source, ids as unknown as readonly [string, string, string]);
    } catch (error) {
      problems.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const valueOf = (source: DraftSource<TRow>, id: string): unknown =>
    (source.getRow(id) as Record<string, unknown> | undefined)?.[field];
  const all = (source: DraftSource<TRow>): TRow[] =>
    source.getRowIds().map((id) => source.getRow(id));
  const isWrong = (source: DraftSource<TRow>, id: string): boolean =>
    Object.keys(source.getErrors(id)).length > 0;

  await trial("reading", (source, [first, second]) => {
    expect(source.getRowIds() === source.getRowIds(), "getRowIds: a new array without a change");
    expect(source.getRow(first) === source.getRow(first), "getRow: a new object without a change");
    const ids = source.getRowIds();
    const [untouched, before] = [source.getRow(first), source.getRow(second)];
    const old = valueOf(source, second);
    source.setField(second, field, valid);
    expect(source.getRow(second) !== before, "getRow: the same object after a change");
    expect(
      Object.is((before as Record<string, unknown>)[field], old),
      "getRow: an object that was given before has changed",
    );
    expect(Object.is(valueOf(source, second), valid), "setField: the value is not there at once");
    expect(source.getRowIds() === ids, "getRowIds: a new array after a value changed");
    const same = source.getRow(first);
    expect(
      same === untouched || !deepValueEquals(same, untouched),
      "getRow: a new object for a row that did not change",
    );
  });

  await trial("telling", async (source, [first, second]) => {
    let [any, own, other] = [0, 0, 0];
    const offs = [
      source.subscribe(() => void (any += 1)),
      source.subscribeRow?.(second, () => void (own += 1)),
      source.subscribeRow?.(first, () => void (other += 1)),
    ];
    const before = source.getRow(first);
    source.setField(second, field, valid);
    expect(any > 0, "subscribe: not called for a new value");
    expect(!source.subscribeRow || own > 0, "subscribeRow: not called for a new value");
    expect(
      other === 0 || source.getRow(first) !== before,
      "subscribeRow: called for a change of another row",
    );
    [any, own] = [0, 0];
    source.setField(second, field, invalid);
    [any, own] = [0, 0];
    await source.validateRow(second);
    expect(any > 0, "subscribe: not called for new errors");
    expect(!source.subscribeRow || own > 0, "subscribeRow: not called for new errors");
    for (const off of offs) off?.();
    any = 0;
    source.setField(second, field, valid);
    expect(any === 0, "subscribe: still called after its end");
  });

  await trial("restoring", async (source, [, second]) => {
    const before = all(source);
    const snapshot = source.getRow(second);
    source.setField(second, field, valid);
    source.setField(second, field, invalid);
    await source.validateRow(second);
    let told = 0;
    const off = source.subscribe(() => void (told += 1));
    source.restoreRow(second, snapshot);
    off();
    expect(told > 0, "restoreRow: tells nobody");
    expect(
      deepValueEquals(source.getRow(second), snapshot),
      "restoreRow: the row is not as it was given",
    );
    expect(
      deepValueEquals(all(source), before),
      "restoreRow: what is calculated in other rows is not as before",
    );
    expect(!isWrong(source, second), "restoreRow: the errors are still there");
  });

  await trial("checking a form that is right", async (source) => {
    const [ids, rows] = [source.getRowIds(), all(source)];
    if (!source.validateAll) return;
    expect((await source.validateAll()) === true, "validateAll: refuses a form that is right");
    expect(source.getRowIds() === ids, "validateAll: getRowIds gives another array after it");
    expect(
      all(source).every((row, at) => row === rows[at]),
      "validateAll: getRow gives other objects after it",
    );
  });

  await trial("checking", async (source, [first, second]) => {
    const about = source.getRow(first);
    expect((await source.validateRow(first)) === true, "validateRow: refuses a row that is right");
    expect(source.getRow(first) === about, "validateRow: gives the row another object");
    source.setField(second, field, invalid);
    expect((await source.validateRow(second)) === false, "validateRow: accepts a wrong value");
    expect(isWrong(source, second), "getErrors: nothing about a wrong value");
    expect(!isWrong(source, first), "getErrors: an error of another row");
    if (source.validateAll) {
      expect((await source.validateAll()) === false, "validateAll: accepts a wrong value");
    }
    source.setField(second, field, valid);
    expect(
      source.getErrors(second)[field] === undefined,
      "getErrors: an error about a value that is gone",
    );
  });

  await trial("late answers", async (source, [, second]) => {
    source.setField(second, field, invalid);
    const answer = source.validateRow(second);
    source.setField(second, field, valid);
    await answer;
    expect(!isWrong(source, second), "getErrors: written by the answer about an older value");
  });
  await trial("late answers for the form", async (source, [, second]) => {
    if (!source.validateAll) return;
    source.setField(second, field, invalid);
    const answer = source.validateAll();
    source.setField(second, field, valid);
    await answer;
    expect(!isWrong(source, second), "validateAll: writes the errors of an older value");
  });
  await trial("late answers and removed rows", async (source, [first, second, third]) => {
    if (!source.remove) return;
    source.setField(second, field, invalid);
    const answer = source.validateRow(second);
    source.remove(first);
    await answer;
    expect(!isWrong(source, third), "getErrors: on the wrong row after one above was removed");
  });

  await trial("rows", (source, [first, second]) => {
    /** Runs one act, which has to tell. */
    const act = <T>(name: string, run: () => T): T => {
      let told = 0;
      const off = source.subscribe(() => void (told += 1));
      const result = run();
      off();
      expect(told > 0, `${name}: tells nobody`);
      return result;
    };
    if (source.insert && newRow) {
      const id = act("insert", () => source.insert!(1, newRow()));
      expect(id !== "" && source.getRowIds()[1] === id, "insert: the row is not at its index");
      expect(source.getRow(id) !== undefined, "insert: the row cannot be read at once");
    }
    if (source.duplicate) {
      const id = act("duplicate", () => source.duplicate!(second));
      const at = source.getRowIds().indexOf(second);
      expect(
        id !== second && source.getRowIds()[at + 1] === id,
        "duplicate: the copy is not below its row, with an id of its own",
      );
      expect(Object.is(valueOf(source, id), valueOf(source, second)), "duplicate: another value");
    }
    if (source.remove) {
      const ids = source.getRowIds();
      act("remove", () => source.remove!(first));
      expect(source.getRowIds() !== ids, "getRowIds: the same array after a row was removed");
      expect(!source.getRowIds().includes(first), "remove: the row is still there");
      source.getRow(first); // must not throw, and nor must the errors
      source.getErrors(first);
    }
  });

  await trial("batch", (source, [, second]) => {
    if (!source.batch) return;
    let told = 0;
    const off = source.subscribe(() => void (told += 1));
    source.batch(() => {
      source.setField(second, field, invalid);
      source.setField(second, field, valid);
      expect(told === 0, "batch: tells before its end");
      expect(Object.is(valueOf(source, second), valid), "batch: a value is not there at once");
    });
    expect(told === 1, "batch: does not tell once at its end");
    off();
  });
  return problems;
};
