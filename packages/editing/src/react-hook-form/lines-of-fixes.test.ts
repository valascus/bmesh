/** What the review of `linesOf` found. */
import { createFormControl, type Resolver, type UseFormReturn } from "react-hook-form";
import { createGrid, type ColumnDef } from "@bmesh/core";
import { createManualScheduler } from "@bmesh/core/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connectRows, createRowSession, type RowSessionEvent } from "..";
import { linesOf, type LinesOptions } from ".";

interface Item {
  id: string;
  amount: string;
  total?: string;
  other?: unknown;
}
interface ItemsForm {
  lines: Item[];
}
type Options = Partial<LinesOptions<Item, "lines">> & { readonly resolver?: Resolver<ItemsForm> };

const item = (id: string, amount = "1", more: Partial<Item> = {}): Item => ({
  id,
  amount,
  ...more,
});
const columns: readonly ColumnDef<Item>[] = [
  { id: "amount", field: "amount", type: "string", header: "Amount", editable: true },
];
const setUp = (lines: Item[], { resolver, ...options }: Options = {}) => {
  const form = createFormControl<ItemsForm>({
    defaultValues: { lines },
    ...(resolver && { resolver }),
  });
  const source = linesOf(form, { name: "lines", key: "id", fields: ["amount"], ...options });
  const rows = connectRows({ source, columns });
  const api = createGrid<Item>({
    adapter: rows.adapter,
    getRowId: rows.getRowId,
    scheduler: createManualScheduler(),
  });
  const session = createRowSession({ api, rows, newRow: () => item("new", "") });
  const events: RowSessionEvent[] = [];
  session.onEvent((event) => void events.push(event));
  session.attach();
  return { form, source, session, events };
};
/** A total over the lines up to this one. */
const calculate = (lines: readonly Item[]): readonly Item[] => {
  let sum = 0;
  return lines.map((line) => ({ ...line, total: String((sum += Number(line.amount))) }));
};
/** Refuses with these errors for as long as `isWrong` says so. */
const refusing =
  (errors: unknown, isWrong = (lines: readonly Item[]) => lines[0]!.amount === "1") =>
  (values: ItemsForm) =>
    isWrong(values.lines)
      ? { values: {}, errors: { lines: errors } as never }
      : { values, errors: {} };

afterEach(() => void vi.restoreAllMocks());

describe("a batch", () => {
  it("that throws lets the error through, and what it wrote and later changes reach the form", () => {
    const { form, source } = setUp([item("a"), item("b")]);
    const told = vi.fn();
    source.subscribeRow("a", told);
    const run = () =>
      source.batch(() => {
        source.setField("a", "amount", "2");
        throw new Error("no");
      });
    expect(run).toThrow("no");
    expect(form.getValues("lines.0.amount")).toBe("2");
    expect(told).toHaveBeenCalledTimes(1);
    source.setField("b", "amount", "3");
    expect(form.getValues("lines.1.amount")).toBe("3");
  });

  it("inside of another one runs in it", () => {
    const { form, source } = setUp([item("a"), item("b")]);
    const told = vi.fn();
    source.subscribe(told);
    source.batch(() => {
      source.batch(() => source.setField("a", "amount", "2"));
      source.setField("b", "amount", "3");
      expect(told).not.toHaveBeenCalled();
    });
    expect(told).toHaveBeenCalledTimes(1);
    expect(form.getValues("lines").map(({ amount }) => amount)).toEqual(["2", "3"]);
  });
});

describe("an error of a whole line", () => {
  const whole = [{ type: "custom", message: "Not together" }];

  it("keeps the row open with its message, and goes with any change of the line", async () => {
    const { source, session } = setUp([item("a"), item("b")], { resolver: refusing(whole) });
    session.openRow("a");
    expect(await session.commitRow("a")).toMatchObject({ status: "invalid" });
    expect(session.getRow("a").message).toBe("Not together");
    expect(source.getErrors("b")).toEqual({});
    source.setField("a", "other", "x");
    expect(source.getErrors("a")).toEqual({});
    session.setText("a", "amount", "2");
    expect(await session.commitRow("a")).toEqual({ status: "committed" });
  });

  it("opens the row at the submit", async () => {
    const { session } = setUp([item("a"), item("b")], { resolver: refusing(whole) });
    expect(await session.validateAll()).toBe(false);
    expect(session.isOpen("a")).toBe(true);
    expect(session.getRow("a").message).toBe("Not together");
  });

  it("may stand under `root`, and beside one of a field", async () => {
    const error = { type: "x", message: "Field" };
    const root = setUp([item("a")], { resolver: refusing([{ root: whole[0] }]) });
    expect(await root.source.validateRow("a")).toBe(false);
    expect(root.source.getErrors("a")).toEqual({ root: "Not together" });
    const both = setUp([item("a")], { resolver: refusing([{ ...whole[0], amount: error }]) });
    expect(await both.source.validateRow("a")).toBe(false);
    expect(both.source.getErrors("a")).toEqual({ root: "Not together", amount: "Field" });
  });

  it("no row is refused without a message", async () => {
    const error = { type: "x", message: "Inside" };
    const outside = setUp([item("a")], { resolver: refusing([{ other: error }]) });
    expect(await outside.source.validateRow("a")).toBe(true); // not in `fields`
    const inside = setUp([item("a")], {
      resolver: refusing([{ other: [undefined, { name: error }] }]),
      fields: ["amount", "other"],
    });
    expect(await inside.source.validateRow("a")).toBe(false);
    expect(inside.source.getErrors("a")).toEqual({ other: "Inside" });
  });
});

describe("values that are no plain ones", () => {
  class Money {
    constructor(readonly value: string) {}
  }

  it.each<[string, () => unknown]>([
    ["a file", () => new File([crypto.randomUUID()], "a.pdf")],
    ["a Map", () => new Map([["a", crypto.randomUUID()]])],
    ["a Set", () => new Set([crypto.randomUUID()])],
    ["an object of a class", () => new Money(crypto.randomUUID())],
    ["a function", () => () => 1],
  ])("%s that the app replaced is not put back", (_name, make) => {
    const [one, two] = [make(), make()];
    const { form, source } = setUp([item("a", "1", { other: one }), item("b")]);
    source.setField("b", "amount", "2");
    expect(form.getValues("lines.0.other")).toBe(one); // the same one, not a copy
    form.setValue("lines.0.other", two);
    expect(source.getRow("a").other).toBe(two);
    source.setField("b", "amount", "3");
    expect(form.getValues("lines.0.other")).toBe(two);
  });

  it("a line that is an object of a class is not shared with the form", () => {
    class Row {
      constructor(
        readonly id: string,
        readonly amount: string,
      ) {}
    }
    const { form, source } = setUp([new Row("a", "1")]);
    const before = source.getRow("a");
    form.setValue("lines.0.amount", "2");
    expect([before.amount, source.getRow("a").amount]).toEqual(["1", "2"]);
  });
});

describe("Escape with calculated fields", () => {
  it("takes back what was typed when another line went and the total changed", () => {
    const { form, session } = setUp([...calculate([item("a"), item("b", "2")])], { calculate });
    session.openRow("b");
    session.setText("b", "amount", "20");
    form.setValue("lines", form.getValues("lines").slice(1));
    expect(form.getValues("lines")).toEqual([item("b", "20", { total: "20" })]);
    session.cancelRow("b");
    expect(form.getValues("lines")).toEqual([item("b", "2", { total: "2" })]);
  });

  it("takes out a new row when the app has put a line above it", () => {
    const { form, session } = setUp([...calculate([item("a")])], { calculate });
    session.addRow();
    form.setValue("lines", [item("z", "5"), ...form.getValues("lines")]);
    session.cancelRow("new");
    expect(form.getValues("lines").map(({ id }) => id)).toEqual(["z", "a"]);
  });

  it("does so when the change came while nobody listened", async () => {
    const { form, source } = (() => {
      const own = createFormControl<ItemsForm>({
        defaultValues: { lines: [...calculate([item("a"), item("b", "2")])] },
      });
      const options = { name: "lines", key: "id", fields: ["amount"], calculate } as const;
      return { form: own, source: linesOf(own, options) };
    })();
    source.getRowIds();
    await Promise.resolve();
    form.setValue("lines", [item("a", "5"), form.getValues("lines.1")]);
    expect(source.getRow("b").total).toBe("7");
    expect([source.getBase("a")?.amount, source.getBase("b")]).toEqual(["5", undefined]);
    expect(form.getValues("lines.1.total")).toBe("7");
  });
});

describe("a form without a resolver", () => {
  const server = { type: "server", message: "Too much" };
  /** The server refuses the first time only. */
  const refuseOnce = (
    form: Pick<UseFormReturn<ItemsForm>, "setError">,
    name: "lines.1" | "lines.1.amount",
  ) => vi.fn(() => void form.setError(name, server)).mockName("onValid");

  it.each(["lines.1.amount", "lines.1"] as const)(
    "is sent again after %s was put right",
    async (name) => {
      const { form, source } = setUp([item("a"), item("b")]);
      await form.handleSubmit(refuseOnce(form, name))();
      expect(Object.values(source.getErrors("b"))).toEqual(["Too much"]);
      source.setField("b", "amount", "2");
      const send = vi.fn();
      await form.handleSubmit(send)();
      expect(send).toHaveBeenCalledTimes(1);
    },
  );

  it("is sent when the line moved before, was put back or is gone", async () => {
    const acts: ((source: ReturnType<typeof setUp>["source"]) => void)[] = [
      (source) => {
        source.remove("a");
        source.setField("b", "amount", "2");
      },
      (source) => source.restoreRow("b", item("b", "0")),
      (source) => source.remove("b"),
      (source) => source.batch(() => source.setField("b", "amount", "2")),
    ];
    for (const act of acts) {
      const { form, source } = setUp([item("a"), item("b"), item("c")]);
      await form.handleSubmit(refuseOnce(form, "lines.1.amount"))();
      act(source);
      const send = vi.fn();
      await form.handleSubmit(send)();
      expect(send).toHaveBeenCalledTimes(1);
    }
  });

  it("keeps the errors of other fields and lines, in the form and in the grid", async () => {
    const { form, source } = setUp([item("a"), item("b", "1", { other: "x" })]);
    form.setError("lines.0.amount", server);
    form.setError("lines.1", server);
    form.setError("lines.1.amount", server);
    source.setField("b", "other", "y");
    expect([source.getErrors("a"), source.getErrors("b")]).toEqual([
      { amount: "Too much" },
      { amount: "Too much" },
    ]);
    expect(form.getFieldState("lines.0.amount").invalid).toBe(true);
    expect(form.getFieldState("lines.1.amount").invalid).toBe(true);
    expect(form.getFieldState("lines.1").error?.message).toBeUndefined();
  });

  it("the errors that the form's own rules found stay in it until its next check", async () => {
    const { form, source } = setUp([item("a")], {
      resolver: refusing([{ amount: { type: "x", message: "No" } }]),
    });
    await source.validateRow("a");
    source.setField("a", "amount", "2");
    expect(source.getErrors("a")).toEqual({});
    expect(form.getFieldState("lines.0.amount").invalid).toBe(true);
  });

  it("an error that goes while the form is being checked does not take its answer", async () => {
    let answer!: () => void;
    const { form, source } = setUp([item("a"), item("b"), item("c")], {
      resolver: () =>
        new Promise((resolve) => {
          const errors = {
            lines: [undefined, undefined, { amount: { type: "x", message: "No" } }],
          };
          answer = () => resolve({ values: {}, errors: errors as never });
        }),
    });
    form.setError("lines.1.amount", server);
    const sent = form.handleSubmit(vi.fn())();
    source.setField("b", "amount", "2");
    source.remove("a");
    answer();
    await sent;
    expect([source.getErrors("b"), source.getErrors("c")]).toEqual([{}, { amount: "No" }]);
  });
});

it("two lines with the same key are said once", () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const form = createFormControl<ItemsForm>({ defaultValues: { lines: [item("a"), item("b")] } });
  const source = linesOf(form, { name: "lines", key: "id", fields: [] });
  source.subscribe(() => {});
  expect(error).not.toHaveBeenCalled();
  form.setValue("lines", [item("a"), item("a", "2")]);
  source.setField("a", "amount", "3");
  linesOf(form, { name: "lines", key: "id", fields: [] }); // as StrictMode does
  expect(error).toHaveBeenCalledTimes(1);
  expect(error.mock.calls[0]![0]).toContain('the key "a" in "id"');
});
