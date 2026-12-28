// @vitest-environment happy-dom
/** A total of one currency is written as the cells of its column write it (R-PRO-22, INV-10). */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  InMemoryAdapter,
  querySurface,
  totals,
  type ColumnDef,
  type GridApi,
  type TotalsSpec,
} from "@bmesh/core";
import { settleReal } from "../hooks/test-adapters";
import { stubViewportSize, type ViewportStub } from "../hooks/test-viewport";
import { useGridApi, type UseGridApiOptions } from "../hooks/use-grid-api";
import { BMesh } from "./bmesh";
import { TotalsFooter } from "./totals-footer";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

interface Item {
  id: string;
  account: string;
  currency: string | null;
  amount: string | null;
}
type Overlays = UseGridApiOptions<Item>["columns"];
const columnsOf = (currency: string | undefined): readonly ColumnDef<Item>[] => [
  { id: "id", field: "id", type: "string", width: 80 },
  { id: "account", field: "account", type: "string", width: 100 },
  {
    id: "amount",
    field: "amount",
    type: "currency",
    ...(currency !== undefined && { currency }),
    width: 160,
  },
  { id: "currency", field: "currency", type: "string", width: 90 },
];
const item = (id: string, over: Partial<Item> = {}): Item => ({
  id,
  account: "A",
  currency: "GBP",
  amount: "1.00",
  ...over,
});

let stub: ViewportStub;
beforeEach(() => (stub = stubViewportSize()));
afterEach(() => {
  cleanup();
  stub.restore();
});

interface Setup {
  currency?: string | undefined;
  spec?: TotalsSpec;
  overlays?: Overlays;
  grouped?: boolean;
  locale?: string;
}

let api: GridApi<Item>;
const open = async (rows: readonly Item[], setup: Setup = {}) => {
  const columns = columnsOf("currency" in setup ? setup.currency : "GBP");
  const adapter = new InMemoryAdapter<Item>({ rows, columns, getRowId: (row) => row.id });
  const Page = () => {
    api = useGridApi<Item>({
      adapter,
      getRowId: (row) => row.id,
      querySurface: querySurface(),
      totals: totals(setup.spec ?? { columns: ["amount"], by: "currency" }),
      ...(setup.overlays && { columns: setup.overlays }),
      ...(setup.grouped && { initialState: { groupBy: [{ field: "account" }] } as never }),
      ...(setup.locale && { locale: setup.locale }),
    });
    return <BMesh api={api} aria-label="Items" footer={<TotalsFooter />} />;
  };
  const { container } = render(<Page />);
  await settle();
  const texts = (selector: string) =>
    [...container.querySelectorAll(selector)].map((element) => element.textContent);
  return {
    /** The lines of the total in the footer. */
    footer: () => texts('[data-bmesh-total="amount"] > div'),
    groups: () => texts(".bmesh-group-aggregation"),
    cells: () => texts('.bmesh-row [role="gridcell"][data-bmesh-column-id="amount"]'),
  };
};
const settle = () => act(async () => settleReal(80));

describe("the symbol of the column in a total of one currency", () => {
  it("is the one of the cells", async () => {
    const page = await open([item("a", { amount: "1234.50" }), item("b", { amount: "35.40" })]);
    expect(page.cells()).toContain("£1,234.50");
    expect(page.footer()).toEqual(["£1,269.90"]);
  });

  it("comes without by too, with the decimals of the currency", async () => {
    const rows = [item("a", { amount: "1269.9" })];
    const page = await open(rows, { spec: { columns: ["amount"] } });
    expect(page.footer()).toEqual(["£1,269.90"]);
  });

  it("follows the locale of the grid", async () => {
    const page = await open([item("a", { currency: "EUR", amount: "1234.50" })], {
      currency: "EUR",
      locale: "de-DE",
    });
    expect(page.footer()).toEqual(["1.234,50\u00a0€"]);
  });

  it("keeps the minus of money, and every digit of a long sum", async () => {
    const negative = await open([item("a", { amount: "-0.20" })]);
    expect(negative.footer()).toEqual(["\u2212£0.20"]);
    cleanup();
    const long = await open([item("a", { amount: "90071992547409931.125" })]);
    expect(long.footer()).toEqual(["£90,071,992,547,409,931.125"]);
  });

  it("is not there when the currencies differ: each line says its code once", async () => {
    const page = await open([item("a"), item("b", { currency: "EUR", amount: "2.00" })]);
    expect(page.footer()).toEqual(["EUR 2.00", "GBP 1.00"]);
  });

  it("is not there when the one currency of the total is not that of the column", async () => {
    const page = await open([item("a", { currency: "JPY", amount: "1200" })]);
    expect(page.footer()).toEqual(["1,200"]);
  });

  it("stands beside the other dimensions, and the code is left out", async () => {
    const rows = [item("a"), item("b", { account: "B", amount: "2.00" })];
    const page = await open(rows, { spec: { columns: ["amount"], by: ["account", "currency"] } });
    expect(page.footer()).toEqual(["A £1.00", "B £2.00"]);
  });

  it("is never put on another currency, wherever the currency stands in `by`", async () => {
    const rows = [item("a", { account: "B" }), item("b", { currency: "EUR", amount: "2.00" })];
    const page = await open(rows, { spec: { columns: ["amount"], by: ["currency", "account"] } });
    expect(page.footer()).toEqual(["EUR A 2.00", "GBP B 1.00"]);
  });

  it("is not there when some rows have no currency beside those that have", async () => {
    const page = await open([item("a"), item("b", { currency: null, amount: "2.00" })]);
    expect(page.footer()).toEqual(["GBP 1.00", "(empty) 2.00"]);
  });

  it("is not there without a currency of the column, or where the app writes the cells", async () => {
    const without = await open([item("a")], { currency: undefined });
    expect(without.footer()).toEqual(["1.00"]);
    cleanup();
    const own = await open([item("a")], {
      overlays: [{ id: "amount", formatValue: (value) => `${String(value)} pounds` }],
    });
    expect(own.footer()).toEqual(["1.00"]);
  });

  it("is written with the number format of the column", async () => {
    const page = await open([item("a")], {
      overlays: [{ id: "amount", numberFormat: { currencyDisplay: "code" } }],
    });
    expect(page.footer()).toEqual(["GBP\u00a01.00"]);
  });

  it("is in the group rows, never next to the code", async () => {
    const rows = [item("a"), item("b", { account: "B", currency: "EUR" })];
    const page = await open(rows, { grouped: true });
    expect(page.groups()).toEqual(["£1.00", "EUR 1.00"]);
  });
});

describe("an app's own aggregation on a totals column", () => {
  const rows = [item("a", { amount: "1234.50" }), item("b", { amount: "35.40" })];

  it.each([
    ["by currency", { by: "currency" }],
    ["without by", {}],
  ])("%s is written as an amount", async (_, over) => {
    const page = await open(rows, { grouped: true });
    act(() => {
      api.setAggregations([{ function: "sum", field: "amount", as: "amount", ...over }] as never);
    });
    await settle();
    expect(page.groups()).toEqual(["£1,269.90"]);
  });

  it("is written with separators where the column has no currency", async () => {
    const page = await open(rows, { grouped: true, currency: undefined });
    act(() => {
      api.setAggregations([{ function: "sum", field: "amount", as: "amount" }] as never);
    });
    await settle();
    expect(page.groups()).toEqual(["1,269.90"]);
  });

  it("that counts rows is no amount", async () => {
    const page = await open(rows, { grouped: true });
    act(() => {
      api.setAggregations([{ function: "count", field: "amount", as: "amount" }] as never);
    });
    await settle();
    expect(page.groups()).toEqual(["2"]);
  });
});
