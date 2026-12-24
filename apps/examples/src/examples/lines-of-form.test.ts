import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createFormControl, type Resolver, type UseFormReturn } from "react-hook-form";
import { checkDraftSource } from "@bmesh/editing/testing";
import { describe, expect, it } from "vitest";
import { linesOf, type Line, type PaymentForm } from "./lines-of-form";

const line = (key: string, amount: string): Line => ({
  key,
  account: "Rent",
  tax: null,
  text: null,
  due: null,
  amount,
  rest: "0",
  posted: false,
});
/** The rules read the values when they are asked and answer later, as a schema or a server does. */
const slow: Resolver<PaymentForm> = async (values) => {
  const wrong = values.lines.map(({ amount }) => !/^\d+$/.test(amount ?? ""));
  await new Promise((resolve) => setTimeout(resolve, 1));
  if (!wrong.includes(true)) return { values, errors: {} };
  const lines = wrong.map((is) => (is ? { amount: { type: "rule", message: "No number" } } : {}));
  return { values: {}, errors: { lines } };
};
const calculate = (lines: readonly Line[]): readonly Line[] => {
  let rest = 100;
  return lines.map((each) => {
    rest -= Number(each.amount) || 0;
    return each.rest === String(rest) ? each : { ...each, rest: String(rest) };
  });
};
const makeForm = () => {
  const form = createFormControl<PaymentForm>({
    defaultValues: { lines: [...calculate([line("a", "1"), line("b", "2"), line("c", "3")])] },
    resolver: slow,
  }) as unknown as UseFormReturn<PaymentForm>;
  const source = linesOf(form, {
    fields: ["account", "amount"],
    calculate,
    fillIn: (field) => (field === "account" ? { tax: "20%" } : {}),
  });
  return { form, source };
};

describe("T-ED-25 the lines of a react-hook-form with rules that answer late", () => {
  it("are a source as row mode needs it", async () => {
    const problems = await checkDraftSource<Line>({
      create: () => makeForm().source,
      field: "amount",
      valid: "7",
      invalid: "12x",
      newRow: () => line("new", "4"),
    });
    expect(problems).toEqual([]);
  });

  it("follow the form when the app writes into it or resets it", () => {
    const { form, source } = makeForm();
    const before = source.getRow("a");
    form.setValue("lines.1.text", "x");
    expect(source.getRow("b").text).toBe("x");
    expect(source.getRow("a")).toBe(before);
    form.setValue("lines.0.amount", "9");
    expect(form.getValues("lines").map(({ rest }) => rest)).toEqual(["91", "89", "86"]);
    form.reset({ lines: [line("z", "1")] });
    expect(source.getRowIds()).toEqual(["z"]);
  });
});

it("the example of the docs is the file that is type-checked here", () => {
  const read = (file: string): string =>
    readFileSync(join(process.cwd(), "apps", file), "utf8")
      .replaceAll("\r\n", "\n")
      .trim();
  const page = read("docs/src/content/docs/editing.md");
  expect(page).toContain(`\`\`\`tsx\n${read("examples/src/examples/row-mode-docs.tsx")}\n\`\`\``);
});
