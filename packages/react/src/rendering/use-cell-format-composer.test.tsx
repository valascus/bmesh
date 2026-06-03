// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { CellFormatConfig, GridApi } from "@hbfs-grid/core";
import { useCellFormatComposer } from "./use-cell-format-composer";

afterEach(() => cleanup());

interface Row {
  id: string;
  amount: number;
}

const rows: Record<string, Row> = {
  a: { id: "a", amount: -5 },
  b: { id: "b", amount: 5 },
};

const makeApi = (overrides: Partial<GridApi<Row>> = {}) =>
  ({
    subscribeRow: () => () => {},
    getRow: (id: string) => rows[id],
    getCellValue: (id: string) => rows[id]?.amount,
    ...overrides,
  }) as unknown as GridApi<Row>;

const dangerConfig: CellFormatConfig<Row> = {
  cellClassRules: { "hbfs-grid-cell-tone-danger": (value) => (value as number) < 0 },
};

const Harness = ({
  api,
  rowId,
  config,
}: {
  api: GridApi<Row>;
  rowId: string;
  config: CellFormatConfig<Row> | undefined;
}) => {
  const { ref } = useCellFormatComposer({
    api,
    rowId,
    columnId: "amount",
    locale: "en-US",
    messages: {},
    config,
  });
  return <div ref={ref} className="hbfs-grid-cell" data-testid="cell" />;
};

describe("useCellFormatComposer", () => {
  it("applies the derived cell tone class on mount", () => {
    const { getByTestId } = render(<Harness api={makeApi()} rowId="a" config={dangerConfig} />);
    expect(getByTestId("cell").classList.contains("hbfs-grid-cell-tone-danger")).toBe(true);
  });

  it("re-derives on a subscribeRow tick", () => {
    let amount = -5;
    let fire: (() => void) | undefined;
    const api = makeApi({
      getCellValue: () => amount,
      getRow: () => ({ id: "a", amount }),
      subscribeRow: (_rowId, listener) => {
        fire = listener;
        return () => {};
      },
    });
    const { getByTestId } = render(<Harness api={api} rowId="a" config={dangerConfig} />);
    const el = getByTestId("cell");
    expect(el.classList.contains("hbfs-grid-cell-tone-danger")).toBe(true);
    amount = 5;
    fire?.();
    expect(el.classList.contains("hbfs-grid-cell-tone-danger")).toBe(false);
  });

  it("re-derives for the new row when a pooled node's rowId changes (no stale tone)", () => {
    // Regression: a recycled cell DOM node must reflect the new row, not the mount-time row.
    const api = makeApi();
    const { getByTestId, rerender } = render(<Harness api={api} rowId="a" config={dangerConfig} />);
    const el = getByTestId("cell");
    expect(el.classList.contains("hbfs-grid-cell-tone-danger")).toBe(true);
    rerender(<Harness api={api} rowId="b" config={dangerConfig} />);
    expect(el.classList.contains("hbfs-grid-cell-tone-danger")).toBe(false);
  });

  it("does not subscribe when there is no format config", () => {
    let subscribeCount = 0;
    const api = makeApi({
      subscribeRow: () => {
        subscribeCount += 1;
        return () => {};
      },
    });
    render(<Harness api={api} rowId="a" config={undefined} />);
    expect(subscribeCount).toBe(0);
  });
});
