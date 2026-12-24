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

  it("is sent at the first submit", async () => {
    const { session } = setUp(tagged);
    session.openRow("a");
    session.setText("a", "amount", "3");
    expect(await session.validateAll()).toBe(true);
  });
});
