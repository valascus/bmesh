// @vitest-environment happy-dom
/** What the review of the symbol in totals found. */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  InMemoryAdapter,
  querySurface,
  totals,
  type Adapter,
  type ColumnDef,
  type TotalsSpec,
} from "@bmesh/core";
import { settleReal } from "../hooks/test-adapters";
import { stubViewportSize, type ViewportStub } from "../hooks/test-viewport";
import { useGridApi, type UseGridApiOptions } from "../hooks/use-grid-api";
import { BMesh } from "./bmesh";
import { TotalsFooter, type TotalsFooterProps } from "./totals-footer";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

interface Item {
  id: string;
  companyId: number;
  currency: string;
  amount: string;
}
const columns: readonly ColumnDef<Item>[] = [
  { id: "id", field: "id", type: "string", width: 80 },
  { id: "companyId", field: "companyId", type: "number", width: 80 },
  { id: "amount", field: "amount", type: "currency", currency: "GBP", width: 160 },
  { id: "currency", field: "currency", type: "string", width: 90 },
];
const rows: Item[] = [
  { id: "a", companyId: 7, currency: "GBP", amount: "1234.50" },
  { id: "b", companyId: 7, currency: "GBP", amount: "35.41" },
];

let stub: ViewportStub;
beforeEach(() => (stub = stubViewportSize()));
afterEach(() => {
  cleanup();
  stub.restore();
});

interface Setup {
  spec?: TotalsSpec;
  overlays?: UseGridApiOptions<Item>["columns"];
  footer?: TotalsFooterProps;
  /** Instead of those of `rows`. */
  amounts?: readonly string[];
  /** The server sends its keys as they are in its JSON. */
  numericKeys?: boolean;
}
const open = async ({ spec, overlays, footer, numericKeys, amounts }: Setup) => {
  const data = amounts ? rows.map((row, i) => ({ ...row, amount: amounts[i]! })) : rows;
  const inner = new InMemoryAdapter<Item>({ rows: data, columns, getRowId: (row) => row.id });
  const adapter: Adapter<Item> = {
    capabilities: inner.capabilities,
    columns,
    async getRows(query, ctx) {
      const answer = await inner.getRows(query, ctx);
      return numericKeys
        ? JSON.parse(JSON.stringify(answer).replaceAll('"dimension":"7"', '"dimension":7'))
        : answer;
    },
  };
  const Page = () => {
    const api = useGridApi<Item>({
      adapter,
      getRowId: (row) => row.id,
      querySurface: querySurface(),
      totals: totals(spec ?? { columns: ["amount"], by: "currency" }),
      ...(overlays && { columns: overlays }),
    });
    return <BMesh api={api} aria-label="Items" footer={<TotalsFooter {...footer} />} />;
  };
  const { container } = render(<Page />);
  await act(async () => settleReal(80));
  return container.querySelector('[data-bmesh-total="amount"]')?.textContent;
};

describe("renderTotal", () => {
  it("gets the lines that it got before: a symbol of the app's own is there once", async () => {
    const seen: string[] = [];
    const text = await open({
      footer: {
        renderTotal: ({ lines }) => {
          seen.push(...lines);
          return lines.map((line) => <b key={line}>£{line}</b>);
        },
      },
    });
    expect(seen).toContain("1,269.91");
    expect(text).toBe("£1,269.91");
  });
});

describe("a total of a currency column", () => {
  it("is shown when the server names its dimension with a number", async () => {
    const text = await open({ spec: { columns: ["amount"], by: "companyId" }, numericKeys: true });
    expect(text).toMatch(/1,269\.91$/);
  });

  it("is not rounded by the `roundingIncrement` of the cells (cash, in steps of 0.05)", async () => {
    const numberFormat = {
      roundingIncrement: 5,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    } as Intl.NumberFormatOptions;
    expect(await open({ overlays: [{ id: "amount", numberFormat }] })).toMatch(/1,269\.91$/);
  });

  it("keeps its minus where the cells show none (`signDisplay`)", async () => {
    const overlays = [{ id: "amount", numberFormat: { signDisplay: "never" as const } }];
    expect(await open({ overlays, amounts: ["-1234.50", "-35.41"] })).toBe("\u2212£1,269.91");
  });
});
