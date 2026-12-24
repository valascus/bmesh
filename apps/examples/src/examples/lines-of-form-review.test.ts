/** What the review of row mode found, over the source of the example as an app copies it. */
import { createFormControl, type Resolver, type UseFormReturn } from "react-hook-form";
import { createGrid, type ColumnDef } from "@bmesh/core";
import { createManualScheduler } from "@bmesh/core/testing";
import { columnErrors, connectRows, createRowSession, type RowSessionEvent } from "@bmesh/editing";
import { describe, expect, it, vi } from "vitest";
import { linesOf, type Line, type PaymentForm } from "./lines-of-form";

const line = (key: string, amount: string | null, over: Partial<Line> = {}): Line => ({
  key,
  account: "Rent",
  tax: null,
  text: null,
  due: null,
  amount,
  rest: "0",
  posted: false,
  ...over,
});
const columns: readonly ColumnDef<Line>[] = [
  { id: "account", field: "account", type: "string", header: "Account", editable: true },
  {
    id: "amount",
    field: "amount",
    type: "number",
    header: "Amount",
    editable: ({ account }) => account !== "Free",
  },
];
const errorsOf = columnErrors({ columns });
/** As in the docs: the rules of the columns, and one that only the form has. */
const rules: Resolver<PaymentForm> = (values) => {
  const wrong = values.lines.map((each) => {
    const found = errorsOf(each);
    if (each.amount?.startsWith("-")) found.amount = "Not negative";
    return Object.fromEntries(
      Object.entries(found).map(([field, message]) => [field, { type: "x", message }]),
    );
  });
  const isValid = wrong.every((errors) => Object.keys(errors).length === 0);
  return isValid ? { values, errors: {} } : { values: {}, errors: { lines: wrong } };
};
const setUp = (lines: Line[], resolver: Resolver<PaymentForm> = rules) => {
  const form = createFormControl<PaymentForm>({
    defaultValues: { lines },
    resolver,
  }) as unknown as UseFormReturn<PaymentForm>;
  const source = linesOf(form, { fields: ["account", "amount"] });
  const rows = connectRows({ source, columns });
  const api = createGrid<Line>({
    adapter: rows.adapter,
    getRowId: rows.getRowId,
    scheduler: createManualScheduler(),
  });
  const session = createRowSession({ api, rows, newRow: () => line(crypto.randomUUID(), null) });
  const events: RowSessionEvent[] = [];
  session.onEvent((event) => void events.push(event));
  session.attach();
  return { form, source, session, events };
};

describe("the form checks itself, or gets errors from a server", () => {
  it("reopenInvalid opens the lines that the form's own submit refused", async () => {
    const { form, session } = setUp([line("a", "1"), line("b", "-2")]);
    const send = vi.fn();
    await form.handleSubmit(send)();
    expect(send).not.toHaveBeenCalled();
    expect(session.reopenInvalid()).toEqual(["b"]);
    expect(session.getCell("b", "amount").error).toBe("Not negative");
  });

  it("does so in `onInvalid` of the submit too, before the form has told of its errors", async () => {
    const { form, session } = setUp([line("a", "1"), line("b", "-2")]);
    const opened = vi.fn(() => session.reopenInvalid());
    await form.handleSubmit(vi.fn(), opened)();
    expect(opened).toHaveReturnedWith(["b"]);
  });

  it("the submit writes no error about a value that has changed since, nor on another line", async () => {
    let answer!: () => void;
    const { form, source } = setUp(
      [line("a", "1"), line("b", "-2"), line("c", "-3")],
      (...args) => {
        const found = rules(...args);
        return new Promise((resolve) => (answer = () => resolve(found)));
      },
    );
    const sent = form.handleSubmit(vi.fn())();
    source.setField("b", "amount", "2");
    source.remove!("a");
    answer();
    await sent;
    expect([source.getErrors("b"), source.getErrors("c")]).toEqual([
      {},
      { amount: "Not negative" },
    ]);
  });

  it("the answer of a server comes from inside of the submit, and goes with its value", async () => {
    const { form, session, source } = setUp([line("a", "1"), line("b", "2")]);
    await form.handleSubmit(() => {
      form.setError("lines.1.amount", { type: "server", message: "Over the limit" });
      form.setError("root.server", { type: "server", message: "Not saved" });
    })();
    expect(session.reopenInvalid()).toEqual(["b"]);
    expect(session.getView().formError).toBe("Not saved");
    session.setText("b", "amount", "1");
    expect([source.getErrors("b"), session.getView().formError]).toEqual([{}, undefined]);
    form.setError("lines.0.amount", { type: "server", message: "This one" });
    expect([source.getErrors("a"), source.getErrors("b")]).toEqual([{ amount: "This one" }, {}]);
    form.clearErrors();
    expect(source.getErrors("a")).toEqual({});
  });

  it("an error that the app sets on a line, as one of the server, is shown on it", () => {
    const { form, session } = setUp([line("a", "1"), line("b", "2")]);
    form.setError("lines.1.amount", { type: "server", message: "Over the limit" });
    expect(session.getCell("b", "amount").error).toBe("Over the limit");
  });

  it("an error of the list of lines is said, and not only that nothing was sent", async () => {
    // What a schema gives for a rule over the whole list.
    const { session, events } = setUp([line("a", "1")], () => ({
      values: {},
      errors: { lines: { type: "custom", message: "Two lines are needed" } } as never,
    }));
    expect(await session.validateAll()).toBe(false);
    const said = events.flatMap((event) => (event.kind === "announce" ? [event.message] : []));
    expect([session.getView().formError, ...said].join()).toContain("Two lines are needed");
  });
});

describe("cancel", () => {
  it("does not put old values over those that a reset brought from the server", () => {
    const { form, session } = setUp([line("a", "1"), line("b", "2")]);
    session.openRow("a");
    form.reset({ lines: [line("a", "100"), line("b", "200")] });
    expect(session.getCell("a", "amount").text).toBe("100");
    session.cancelRow("a");
    expect(form.getValues("lines.0.amount")).toBe("100");
  });

  it("goes back to the reset also when it brought what the user had typed", () => {
    const { form, session } = setUp([line("a", "1")]);
    session.openRow("a");
    session.setText("a", "amount", "5");
    form.reset({ lines: [line("a", "5")] });
    session.setText("a", "amount", "6");
    session.cancelRow("a");
    expect(form.getValues("lines.0.amount")).toBe("5");
  });

  it("takes back a field that the app wrote while the row was open, as one that it looked up", () => {
    const { form, session } = setUp([line("a", "1"), line("b", "2")]);
    form.reset({ lines: [line("a", "1"), line("b", "2")] }); // as when the form is there
    form.register("lines.0.tax");
    session.openRow("a");
    session.setText("a", "account", "Travel");
    form.setValue("lines.0.tax", "20%");
    session.cancelRow("a");
    expect(form.getValues("lines.0")).toMatchObject({ account: "Rent", tax: null });
  });

  it("takes out a value that the line did not have before", () => {
    const { text: _none, ...bare } = line("a", "1");
    const { form, source } = setUp([bare as Line, line("b", "2")]);
    const before = source.getRow("a");
    source.setField("a", "text", "typed");
    source.restoreRow("a", before);
    expect(source.getRow("a").text).toBeUndefined();
    expect(form.getValues("lines.0.text")).toBeUndefined();
  });
});

describe("a reset", () => {
  it("shows that a value is gone when the new line leaves it out", () => {
    const { text: _none, ...bare } = line("a", "1");
    const { form, source } = setUp([line("a", "1", { text: "old" })]);
    form.reset({ lines: [bare as Line] });
    expect(source.getRow("a").text).toBeUndefined();
  });
});

describe("a value that is wrong and cannot be changed any more", () => {
  it("does not go out: the choice in another field locked the one that holds 12x", async () => {
    const { form, session } = setUp([line("a", "1"), line("b", "2")]);
    session.openRow("a");
    session.setText("a", "amount", "12x");
    session.setText("a", "account", "Free");
    expect(form.getValues("lines.0.amount")).toBe("12x");
    expect(await session.validateAll()).toBe(false);
  });
});

describe("a line with a value that is an object or a list", () => {
  const tagged = [line("a", "1", { tags: ["travel"] } as never), line("b", "2")]; // a field of the app

  it("closes at the first Enter", async () => {
    const { session } = setUp(tagged);
    session.openRow("a");
    session.setText("a", "amount", "3");
    expect(await session.commitRow("a")).toEqual({ status: "committed" });
  });

  it("shows a change inside of it, and one of a date", () => {
    const { form, source } = setUp(tagged);
    const [a, b] = [source.getRow("a"), source.getRow("b")];
    form.setValue("lines.0.tags.0" as never, "meals" as never);
    expect(source.getRow("a")).toMatchObject({ tags: ["meals"] });
    expect(a).toMatchObject({ tags: ["travel"] });
    form.setValue("lines.1.due", new Date(0) as never);
    const dated = source.getRow("b");
    expect(dated).not.toBe(b);
    form.setValue("lines.1.due", new Date(0) as never);
    expect(source.getRow("b")).toBe(dated);
  });

  it("is sent at the first submit", async () => {
    const { session } = setUp(tagged);
    session.openRow("a");
    session.setText("a", "amount", "3");
    expect(await session.validateAll()).toBe(true);
  });
});
