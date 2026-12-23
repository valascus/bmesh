// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { GridApi } from "@bmesh/core";
import { useRowFormatComposer } from "./use-format-composer";

afterEach(() => cleanup());

const makeApi = (overrides: Partial<GridApi<{ id: string; amount: number }>> = {}) =>
  ({
    subscribeRow: () => () => {},
    getRow: () => ({ id: "a", amount: -5 }),
    ...overrides,
  }) as unknown as GridApi<{ id: string; amount: number }>;

const Harness = ({ api }: { api: GridApi<{ id: string; amount: number }> }) => {
  const ref = useRowFormatComposer({
    api,
    rowId: "a",
    locale: "en-US",
    messages: {},
    rowFormat: {
      rowClassName: "bmesh-row-tone-neutral",
      rowClassRules: { "bmesh-row-tone-danger": (r) => r.amount < 0 },
    },
  });
  return <div ref={ref} className="bmesh-row" data-testid="row" />;
};

describe("useRowFormatComposer", () => {
  it("applies derived row classes to the public box", () => {
    const { getByTestId } = render(<Harness api={makeApi()} />);
    const el = getByTestId("row");
    expect(el.classList.contains("bmesh-row-tone-neutral")).toBe(true);
    expect(el.classList.contains("bmesh-row-tone-danger")).toBe(true);
  });

  it("re-derives on a subscribeRow tick", () => {
    let amount = -5;
    let fire: (() => void) | undefined;
    const api = makeApi({
      getRow: () => ({ id: "a", amount }),
      subscribeRow: (_rowId, listener) => {
        fire = listener;
        return () => {};
      },
    });
    const { getByTestId } = render(<Harness api={api} />);
    const el = getByTestId("row");
    expect(el.classList.contains("bmesh-row-tone-danger")).toBe(true);
    amount = 5;
    fire?.();
    expect(el.classList.contains("bmesh-row-tone-danger")).toBe(false);
  });

  it("re-derives and re-binds the tick subscription when rowId changes (pool reuse)", () => {
    const rows: Record<string, { id: string; amount: number }> = {
      a: { id: "a", amount: -5 },
      b: { id: "b", amount: 5 },
    };
    const subscribed: string[] = [];
    const api = makeApi({
      getRow: (id) => rows[id],
      subscribeRow: (rowId) => {
        subscribed.push(rowId);
        return () => {};
      },
    });
    const RowIdHarness = ({ rowId }: { rowId: string }) => {
      const ref = useRowFormatComposer({
        api,
        rowId,
        locale: "en-US",
        messages: {},
        rowFormat: { rowClassRules: { "bmesh-row-tone-danger": (r) => r.amount < 0 } },
      });
      return <div ref={ref} className="bmesh-row" data-testid="row" />;
    };
    const { getByTestId, rerender } = render(<RowIdHarness rowId="a" />);
    const el = getByTestId("row");
    expect(el.classList.contains("bmesh-row-tone-danger")).toBe(true);
    rerender(<RowIdHarness rowId="b" />);
    // The pooled node now represents row "b" (amount 5) — the stale danger tone is cleared...
    expect(el.classList.contains("bmesh-row-tone-danger")).toBe(false);
    // ...and the tick subscription is rebound to the new rowId.
    expect(subscribed).toContain("b");
  });
});
