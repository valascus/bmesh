/** `linesOf` where the example does not go: another place, another key, more than one list, and the end. */
import { createFormControl, type UseFormReturn } from "react-hook-form";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { checkDraftSource } from "../testing";
import { linesOf, type FormLines } from ".";

interface Item {
  readonly sku: string;
  readonly price: string;
  readonly note?: string;
}
interface Fee {
  readonly id: string;
  readonly amount: string;
}
interface OrderForm {
  customer: string;
  invoice: { lines: Item[]; fees?: Fee[] };
}
const item = (sku: string, price = "1"): Item => ({ sku, price });
const makeForm = () =>
  createFormControl<OrderForm>({
    defaultValues: {
      customer: "",
      invoice: { lines: [item("a"), item("b"), item("c")], fees: [{ id: "a", amount: "5" }] },
    },
    resolver: async (values) => {
      await Promise.resolve();
      const wrong = (text: string) =>
        /^\d+$/.test(text) ? undefined : { type: "x", message: "?" };
      const lines = values.invoice.lines.map(({ price }) => ({ price: wrong(price) }));
      const fees = (values.invoice.fees ?? []).map(({ amount }) => ({ amount: wrong(amount) }));
      const isValid = [...lines.map((e) => e.price), ...fees.map((e) => e.amount)].every((e) => !e);
      return isValid
        ? { values, errors: {} }
        : { values: {}, errors: { invoice: { lines, fees } } as never };
    },
  });
const itemsOf = (form: ReturnType<typeof makeForm>) =>
  linesOf(form, { name: "invoice.lines", key: "sku", fields: ["price"] });

describe("a list at a nested path, with a key of another name", () => {
  it("is a source as row mode needs it", async () => {
    const problems = await checkDraftSource<Item>({
      create: () => itemsOf(makeForm()),
      field: "price",
      valid: "7",
      invalid: "12x",
      newRow: () => item("new"),
    });
    expect(problems).toEqual([]);
  });

  it("gives a copy a key of its own, and leaves the rest of the form alone", () => {
    const form = makeForm();
    const source = itemsOf(form);
    const id = source.duplicate("b");
    expect(form.getValues("invoice.lines").map(({ sku }) => sku)).toEqual(["a", "b", id, "c"]);
    expect(form.getValues("invoice.fees")).toEqual([{ id: "a", amount: "5" }]);
  });

  it("goes back with Escape to what came with the object around it, but not to a single field", () => {
    const form = makeForm();
    const source = itemsOf(form);
    source.subscribe(() => {});
    form.setValue("invoice.lines.0.price", "2");
    expect(source.getBase("a")).toBeUndefined();
    form.setValue("invoice", { lines: [item("a", "3")] });
    expect(source.getBase("a")).toEqual(item("a", "3"));
    expect(source.getRowIds()).toEqual(["a"]);
  });

  it("may be missing, and comes later", () => {
    const form = createFormControl<OrderForm>({ defaultValues: { customer: "" } });
    const source = itemsOf(form);
    expect(source.getRowIds()).toEqual([]);
    form.reset({ customer: "", invoice: { lines: [item("a")] } });
    expect(source.getRowIds()).toEqual(["a"]);
  });

  it("has its types from the form", () => {
    const form = makeForm();
    expectTypeOf(itemsOf(form)).toEqualTypeOf<FormLines<Item>>();
    const fees = linesOf(form, { name: "invoice.fees", key: "id", fields: ["amount"] });
    expectTypeOf(fees).toEqualTypeOf<FormLines<Fee>>(); // a list that may be missing
    // The form of a resolver that gives other values than it takes.
    const other = form as unknown as UseFormReturn<OrderForm, { a: 1 }, { sum: number }>;
    linesOf(other, { name: "invoice.lines", key: "sku", fields: ["price"] });
    const refused = (): void => {
      // @ts-expect-error no list
      linesOf(form, { name: "customer", key: "sku", fields: [] });
      // @ts-expect-error no field of a line
      linesOf(form, { name: "invoice.lines", key: "sku", fields: ["amount"] });
      // @ts-expect-error a line may have no text there
      linesOf(form, { name: "invoice.lines", key: "note", fields: ["price"] });
    };
    expect(refused).toBeTypeOf("function"); // for the types only
  });
});

describe("two lists in a form", () => {
  it("keep to themselves, also with the same keys", async () => {
    const form = makeForm();
    const items = itemsOf(form);
    const fees = linesOf(form, { name: "invoice.fees", key: "id", fields: ["amount"] });
    const told = vi.fn();
    items.subscribe(told);
    fees.subscribe(() => {});
    fees.setField("a", "amount", "x");
    expect(await fees.validateRow("a")).toBe(false);
    expect([items.getErrors("a"), fees.getErrors("a")]).toEqual([{}, { amount: "?" }]);
    expect(items.getRow("a")).toEqual(item("a"));
    expect(told).not.toHaveBeenCalled();
    expect(await items.validateAll()).toBe(false); // the whole form
    expect(items.getErrors("a")).toEqual({});
  });
});

describe("listening to the form", () => {
  /** How many of the listeners of the form are still there. */
  const counted = () => {
    const form = makeForm();
    let count = 0;
    const subscribe: typeof form.subscribe = (options) => {
      const off = form.subscribe(options);
      count += 1;
      return () => {
        count -= 1;
        off();
      };
    };
    return { form, source: itemsOf({ ...form, subscribe }), count: () => count };
  };

  it("begins with the first listener and ends with the last", async () => {
    const { source, count } = counted();
    expect(count()).toBe(0); // one that StrictMode throws away leaves nothing
    const offs = [source.subscribe(() => {}), source.subscribeRow("a", () => {})];
    await Promise.resolve();
    expect(count()).toBe(1);
    offs[0]!();
    expect(count()).toBe(1);
    offs[1]!();
    expect(count()).toBe(0);
  });

  it("ends after a look, a check or a submit without a listener", async () => {
    const { form, source, count } = counted();
    source.getRowIds();
    await Promise.resolve();
    expect(count()).toBe(0);
    const answer = source.validateRow("a");
    await Promise.resolve();
    expect(count()).toBe(1);
    await answer;
    expect(count()).toBe(0);
    const off = source.subscribe(() => {});
    const sent = form.handleSubmit(() => {})();
    off();
    expect(count()).toBe(1); // its errors are still to come
    await sent;
    await Promise.resolve();
    expect(count()).toBe(0);
  });

  it("goes on with what the form did meanwhile: values, rows and errors", async () => {
    const { form, source } = counted();
    source.subscribe(() => {})();
    source.setField("b", "price", "typed");
    await Promise.resolve();
    form.reset({ customer: "", invoice: { lines: [item("b", "8"), item("a")] } });
    form.setError("invoice.lines.1.price", { type: "server", message: "Too low" });
    source.subscribe(() => {});
    expect(source.getRowIds()).toEqual(["b", "a"]);
    expect(source.getRow("b").price).toBe("8");
    expect(source.getBase("b")).toEqual(item("b", "8")); // Escape does not write the old value
    expect([source.getErrors("b"), source.getErrors("a")]).toEqual([{}, { price: "Too low" }]);
  });

  it("calculates what the form changed meanwhile, and writes nothing without a change", async () => {
    const form = makeForm();
    const source = linesOf(form, {
      name: "invoice.lines",
      key: "sku",
      fields: ["price"],
      calculate: (lines) => lines.map((line) => ({ ...line, note: `${line.price}!` })),
    });
    const write = vi.fn();
    form.subscribe({ formState: { values: true }, callback: write });
    source.getRowIds();
    expect(write).not.toHaveBeenCalled();
    await Promise.resolve();
    form.setValue("invoice.lines.0.price", "4");
    source.getRowIds();
    expect(form.getValues("invoice.lines.0.note")).toBe("4!");
  });
});
