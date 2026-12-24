/** The acts of row mode one by one; orders and late answers are in `row-mode.fuzz.test.ts`. */
import { describe, expect, it, vi } from "vitest";
import { createLateForm, type LateFormOptions, type Line } from "./late-form.harness";
import { columnErrors } from "./column-errors";
import { csvToPaste } from "./csv";
import { lineColumns, mountSession } from "./row-grid.harness";
import type { RowSessionEvent } from "./row-session";

const setUp = (
  lines: LateFormOptions["lines"] = [{ name: "a", amount: "1" }, { name: "b" }],
  options: Partial<LateFormOptions> = {},
) => {
  const form = createLateForm({ lines, next: () => "at once", ...options });
  const { session } = mountSession(form);
  const events: RowSessionEvent[] = [];
  session.onEvent((event) => void events.push(event));
  session.attach();
  const said = (): string[] =>
    events.flatMap((event) => (event.kind === "announce" ? [event.message] : []));
  return { form, session, events, said };
};
const field = (rowId: string, columnId: string) => ({ kind: "focus-field", rowId, columnId });

describe("T-ED-20 commit and cancel of a row", () => {
  it("opens with a snapshot and the focus on the first field, or on the one that was used", () => {
    const { session, events } = setUp();
    session.openRow("r0");
    session.openRow("r1", { columnId: "amount" });
    session.openRow("r1", { focus: false });
    expect(events).toEqual([field("r0", "name"), field("r1", "amount")]);
    expect(session.getView().openIds).toEqual(["r0", "r1"]);
    expect(session.openRow("gone").ok).toBe(false);
  });

  it("commits what is valid, and keeps a row open with the focus on its first error", async () => {
    const { form, session, events, said } = setUp();
    session.openRow("r0");
    session.setText("r0", "amount", "12x");
    expect(form.getRow("r0").amount).toBe("12x");
    expect(session.getCell("r0", "amount").error).toBeUndefined(); // not before it is checked
    expect(await session.commitRow("r0", "name")).toEqual({
      status: "invalid",
      columnId: "amount",
    });
    expect(session.getCell("r0", "amount")).toMatchObject({
      text: "12x",
      isBroken: true,
      error: "Enter a valid number",
    });
    expect(events.at(-1)).toEqual(field("r0", "amount"));
    expect(said()).toEqual(["1 row needs fixing"]);
    session.setText("r0", "amount", "-1,250");
    expect(session.getCell("r0", "amount")).toMatchObject({ text: "-1,250", value: "-1250" });
    expect(await session.commitRow("r0", "amount")).toEqual({ status: "committed" });
    expect(events.at(-1)).toEqual({ kind: "closed", rowId: "r0", columnId: "amount" });
    expect(session.isOpen("r0")).toBe(false);
  });

  it("cancel puts back every value from before, also one that the form filled in", () => {
    const { form, session } = setUp();
    const before = form.getRow("r0");
    session.openRow("r0");
    session.setText("r0", "name", "Else");
    expect(form.getRow("r0").note).toBe("re Else");
    session.cancelRow("r0");
    expect(form.getRow("r0")).toEqual(before);
  });

  it("a check that throws keeps the row open and says so", async () => {
    const { session, said } = setUp(undefined, { next: () => "throws at once" });
    session.openRow("r0");
    expect(await session.commitRow("r0")).toEqual({ status: "failed" });
    expect(session.getRow("r0").message).toBe("It could not be checked. Try again");
    expect(said()).toEqual(["It could not be checked. Try again"]);
  });

  it("an answer leaves the focus alone when the user went elsewhere meanwhile", async () => {
    const { form, session, events } = setUp(undefined, { next: () => "late" });
    session.openRow("r0");
    const committed = session.commitRow("r0");
    session._acted();
    events.length = 0;
    form.checks[0]!.answer();
    expect((await committed).status).toBe("committed");
    expect(events).toEqual([]);
  });
});

describe("T-ED-21 rows come and go within the limits", () => {
  it("adds, duplicates and removes, and says at which limit it refuses", () => {
    const { form, session, events, said } = setUp(undefined, { limits: { min: 1, max: 4 } });
    const added = session.addRow({ name: "c" });
    expect(added.ok && form.getRow(added.value).name).toBe("c");
    expect(events.at(-1)).toEqual(field("n1", "name"));
    expect(session.duplicateRow("r0").ok).toBe(true);
    expect(form.getRowIds()).toEqual(["r0", "n2", "r1", "n1"]);
    expect([session.canAdd(), session.canRemove()]).toEqual([false, true]);
    expect(session.addRow().ok || session.duplicateRow("r0").ok).toBe(false);
    expect(said()).toEqual(["At most 4 rows are possible", "At most 4 rows are possible"]);
    for (const id of ["n1", "n2", "r1"]) expect(session.removeRow(id).ok).toBe(true);
    expect(events).toContainEqual({ kind: "closed", rowId: "r1", columnId: undefined });
    expect(session.removeRow("r0").ok).toBe(false);
    expect(said().at(-1)).toBe("At least 1 row is needed");
    expect(session.removeRow("gone").ok).toBe(false);
  });

  it("Escape in a row that was only just added takes it out; after a commit it does not", async () => {
    const { form, session } = setUp();
    session.addRow();
    session.cancelRow("n1");
    expect(form.getRowIds()).toEqual(["r0", "r1"]);
    session.addRow({ name: "c" });
    await session.commitRow("n2");
    session.openRow("n2");
    session.cancelRow("n2");
    expect(form.getRowIds()).toEqual(["r0", "r1", "n2"]);
  });
});

describe("T-ED-23 and T-ED-25 the whole form", () => {
  const twins = [{ name: "a" }, { name: "a" }, { name: null }];

  it("validateAll opens the rows with errors, focuses the first and shows the error of the form", async () => {
    const { session, events } = setUp(twins);
    expect(await session.validateAll()).toBe(false);
    expect(session.getView().openIds).toEqual(["r2"]);
    expect(session.getView().formError).toBe("Names must differ");
    expect(events.at(-1)).toEqual(field("r2", "name"));
  });

  it("asks the rules of the columns of closed rows too, and is true when all is well", async () => {
    const { form, session } = setUp([{ name: "a", note: "much too long a note" }, { name: "b" }]);
    expect(await session.validateAll()).toBe(false);
    expect(session.getCell("r0", "note").error).toBe("Use 12 characters or fewer");
    form.write("r0", { note: "ok" });
    expect(await session.validateAll()).toBe(true);
    expect(session.getView().openIds).toEqual([]);
  });

  it("reopenInvalid opens what a form that was checked by itself found", () => {
    const { form, session, events } = setUp([{ name: "a" }, { name: null }]);
    void form.validateAll!();
    expect(session.reopenInvalid()).toEqual(["r1"]);
    expect(events.at(-1)).toEqual(field("r1", "name"));
  });

  it("says that nothing is sent when the form refuses and names no error", async () => {
    const { form, session, said } = setUp();
    form.validateAll = () => false; // as for a rule whose error the source does not know how to give
    expect(await session.validateAll()).toBe(false);
    expect([...said(), session.getView().formError ?? ""].join("")).not.toBe("");
  });

  it("an error of a field without an editor is said for the row, with its header", async () => {
    const { session } = setUp([{ name: "a", amount: "101" }]);
    session.openRow("r0");
    await session.commitRow("r0");
    expect(session.getRow("r0").message).toBe("Rest: Too much");
  });
});

describe("T-ED-24 paste and CSV", () => {
  it("fills the rows from the cell on, adds rows up to the maximum and says what is cut", () => {
    const { form, session, said } = setUp(undefined, { limits: { max: 3 } });
    const outcome = session.paste({ rowId: "r1", columnId: "name" }, "x\t1,000\ny\tzz\nz\t3");
    expect(outcome).toMatchObject({ rows: 2, truncated: true, errors: [{ row: 1 }] });
    expect(form.getRow("r1")).toMatchObject({ name: "x", amount: "1000" });
    expect(form.getRow("n1")).toMatchObject({ name: "y", amount: "zz" });
    expect(said()).toEqual(["Only the first 2 rows were pasted. 1 cell needs fixing"]);
    session.cancelRow("n1");
    session.cancelRow("r1");
    expect(form.getRowIds()).toEqual(["r0", "r1"]);
    expect(form.getRow("r1").name).toBe("b");
  });

  it("asks per row what can be edited, and says what a locked row refused", () => {
    const { form, session, said, events } = setUp([{ name: "a" }, { name: "b", locked: true }]);
    const outcome = session.paste({ rowId: "r0", columnId: "name" }, "x\t1\ny\t2");
    expect(outcome).toMatchObject({ rows: 2, droppedCells: 2 });
    expect(form.getRow("r1").name).toBe("b");
    expect(said()).toEqual(["2 rows pasted. 2 cells cannot be changed and were left out"]);
    expect(events.at(-1)).toMatchObject({ isNotice: true });
    session.paste({ rowId: "r0", columnId: "name" }, "x\t1");
    expect(events.at(-1)).toEqual({ kind: "announce", message: "1 row pasted" });
  });

  it("tells each listener once, whether the source has a batch or not", () => {
    const { session } = setUp();
    const [view, row] = [vi.fn(), vi.fn()];
    session.subscribe(view);
    session.subscribeRow("r0", row);
    session.paste({ rowId: "r0", columnId: "name" }, "x\t1\tn\ny\t2\tn\nz\t3\tn");
    expect(view).toHaveBeenCalledTimes(1);
    expect(row).toHaveBeenCalledTimes(1);
  });

  it("reads a CSV file into rows at the end", () => {
    const { form, session } = setUp([]);
    const csv = '\uFEFFx,"1,250.5","a ""b"""\r\n"y\nz",2,\r\n';
    session.paste({}, csvToPaste(csv), { copied: true });
    expect(form.getRowIds().map((id) => form.getRow(id))).toMatchObject([
      { name: "x", amount: "1250.5", note: 'a "b"' },
      { name: "y\nz", amount: "2", note: null },
    ]);
  });

  it("csvToPaste takes the separator of the first line and quotes what a paste would split", () => {
    expect(csvToPaste('a;"b;c";d,e\n1;2;3')).toBe("a\tb;c\td,e\n1\t2\t3");
    expect(csvToPaste('"a\tb",c')).toBe('"a\tb"\tc');
    expect(csvToPaste("")).toBe("");
    expect(csvToPaste('a,"open')).toBe('a\t"""open"');
  });
});

describe("values that would change without a word", () => {
  it("what is pasted wins over what the form fills in for a cell to the right", () => {
    const { form, session } = setUp();
    const setField = form.setField.bind(form);
    // Of the amount, which stands to the right of the name.
    form.setField = (id, field, value) => {
      setField(id, field, value);
      if (field === "amount") form.write(id, { name: "filled in" });
    };
    session.paste({ rowId: "r0", columnId: "name" }, "Ann\t5");
    expect(form.getRow("r0")).toMatchObject({ name: "Ann", amount: "5" });
  });

  it("text that is no value here and one in the notation of the form does not become that one", async () => {
    const form = createLateForm({ lines: [{ name: "a" }], next: () => "at once" });
    const { session } = mountSession(form, "de-DE");
    session.openRow("r0");
    session.setText("r0", "amount", "1.50");
    expect(session.getCell("r0", "amount")).toMatchObject({ text: "1.50", isBroken: true });
    expect(form.getRow("r0").amount).toBe("?1.50");
    expect(columnErrors<Line>({ columns: lineColumns })(form.getRow("r0"))).toHaveProperty(
      "amount",
    );
    session.setText("r0", "amount", "1,50");
    expect(form.getRow("r0").amount).toBe("1.50");
  });

  it("a CSV file of an old Mac has rows too", () => {
    expect(csvToPaste("a,b\r1,2\r")).toBe("a\tb\n1\t2\n");
    expect(csvToPaste("a;b\r1,5;2")).toBe("a\tb\n1,5\t2");
  });
});

describe("a row that is wrong where nothing can be typed", () => {
  it("is named, since no field in it can take the focus", async () => {
    const { form, session } = setUp([{ name: "a" }, { name: "b", amount: "1" }]);
    form.validateAll = () => true;
    session.openRow("r1");
    session.setText("r1", "amount", "12x");
    form.write("r1", { locked: true });
    expect(await session.validateAll()).toBe(false);
    expect(session.getView().formError).toBe("Row 2: Amount: Enter a valid number");
    expect(session.isOpen("r1")).toBe(true);
  });
});

describe("T-ED-26 fields that depend on others", () => {
  it("shows what the form calculates in every row, and calculates it again after a cancel", () => {
    const { form, session } = setUp([{ name: "a", amount: "10" }, { name: "b" }]);
    session.openRow("r0");
    session.setText("r0", "amount", "40");
    expect(form.getRowIds().map((id) => form.getRow(id).rest)).toEqual([60, 60]);
    session.cancelRow("r0");
    expect(form.getRowIds().map((id) => form.getRow(id).rest)).toEqual([90, 90]);
  });

  it("a value that the form writes wins over the typed text", () => {
    const { form, session } = setUp();
    session.openRow("r0");
    session.setText("r0", "amount", "1,250");
    form.write("r0", { amount: "7" });
    expect(session.getCell("r0", "amount").text).toBe("7");
  });
});

describe("T-ED-28 values of a row pass through as text", () => {
  it("keeps 10 decimals and a date without a time zone", () => {
    const { form, session } = setUp();
    session.openRow("r0");
    session.setText("r0", "amount", "0.1234567891");
    session.setText("r0", "note", "2026-03-29");
    expect(form.getRow("r0")).toMatchObject({ amount: "0.1234567891", note: "2026-03-29" });
  });
});

describe("Tab and locked rows", () => {
  it("goes through the fields of the open rows, over rows that have none", () => {
    const { session } = setUp([{ name: "a" }, { name: "b", locked: true }, { name: "c" }]);
    for (const id of ["r0", "r1", "r2"]) session.openRow(id, { focus: false });
    expect(session.next("r0", "name", 1)).toEqual({ rowId: "r0", columnId: "amount" });
    expect(session.next("r0", "note", 1)).toEqual({ rowId: "r2", columnId: "name" });
    expect(session.next("r2", "name", -1)).toEqual({ rowId: "r0", columnId: "note" });
    expect(session.next("r2", "note", 1)).toBeUndefined();
    expect(session.getCell("r1", "name").isLocked).toBe(true);
    expect(session.setText("r1", "name", "x")).toBe(false);
  });
});

describe("columnErrors, for the rules of the form", () => {
  it("says the same as the session, by field, and of a locked row only what is no value", () => {
    const check = columnErrors<Line>({
      columns: lineColumns,
      editors: { name: { required: true }, note: { maxLength: 3 } },
    });
    const line: Line = { name: null, amount: "12x", note: "long", locked: false, rest: 0 };
    expect(check(line)).toEqual({
      name: "Enter a value",
      amount: "Enter a valid number",
      note: "Use 3 characters or fewer",
    });
    // Text that is no value does not go out, also when the field was locked after it was typed.
    expect(check({ ...line, locked: true })).toEqual({ amount: "Enter a valid number" });
    expect(check({ ...line, locked: true, amount: null })).toEqual({});
    expect(check({ ...line, name: "a", amount: "1.5", note: null })).toEqual({});
  });
});
