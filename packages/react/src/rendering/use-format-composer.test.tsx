// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { GridApi } from "@hbfs-grid/core";
import { useRowFormatComposer } from "./use-format-composer";

afterEach(() => cleanup());

const makeApi = (overrides: Partial<GridApi<{ id: string; amount: number }>> = {}) =>
  ({
    subscribeRow: () => () => {},
    getRow: () => ({ id: "a", amount: -5 }),
    ...overrides,
  }) as unknown as GridApi<{ id: string; amount: number }>;

const Harness = ({
  api,
  highlights,
}: {
  api: GridApi<{ id: string; amount: number }>;
  highlights: ReadonlyMap<string, ReadonlySet<string>>;
}) => {
  const ref = useRowFormatComposer({
    api,
    rowId: "a",
    locale: "en-US",
    messages: {},
    highlights,
    rowFormat: {
      rowClassName: "hbfs-grid-row-tone-neutral",
      rowClassRules: { "hbfs-grid-row-tone-danger": (r) => r.amount < 0 },
    },
  });
  return <div ref={ref} className="hbfs-grid-row" data-testid="row" />;
};

describe("useRowFormatComposer", () => {
  it("applies derived row classes and highlight classes to the public box", () => {
    const { getByTestId } = render(
      <Harness
        api={makeApi()}
        highlights={new Map([["a", new Set(["hbfs-grid-paired-highlight"])]])}
      />,
    );
    const el = getByTestId("row");
    expect(el.classList.contains("hbfs-grid-row-tone-neutral")).toBe(true);
    expect(el.classList.contains("hbfs-grid-row-tone-danger")).toBe(true);
    expect(el.classList.contains("hbfs-grid-paired-highlight")).toBe(true);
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
    const { getByTestId } = render(<Harness api={api} highlights={new Map()} />);
    const el = getByTestId("row");
    expect(el.classList.contains("hbfs-grid-row-tone-danger")).toBe(true);
    amount = 5;
    fire?.();
    expect(el.classList.contains("hbfs-grid-row-tone-danger")).toBe(false);
  });

  it("removes a highlight class when it leaves the snapshot on re-render", () => {
    const api = makeApi();
    const { getByTestId, rerender } = render(
      <Harness api={api} highlights={new Map([["a", new Set(["hbfs-grid-paired-highlight"])]])} />,
    );
    const el = getByTestId("row");
    expect(el.classList.contains("hbfs-grid-paired-highlight")).toBe(true);
    rerender(<Harness api={api} highlights={new Map()} />);
    expect(el.classList.contains("hbfs-grid-paired-highlight")).toBe(false);
    // The row's own tone classes survive — only the departed highlight is cleared.
    expect(el.classList.contains("hbfs-grid-row-tone-neutral")).toBe(true);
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
        highlights: new Map(),
        rowFormat: { rowClassRules: { "hbfs-grid-row-tone-danger": (r) => r.amount < 0 } },
      });
      return <div ref={ref} className="hbfs-grid-row" data-testid="row" />;
    };
    const { getByTestId, rerender } = render(<RowIdHarness rowId="a" />);
    const el = getByTestId("row");
    expect(el.classList.contains("hbfs-grid-row-tone-danger")).toBe(true);
    rerender(<RowIdHarness rowId="b" />);
    // The pooled node now represents row "b" (amount 5) — the stale danger tone is cleared...
    expect(el.classList.contains("hbfs-grid-row-tone-danger")).toBe(false);
    // ...and the tick subscription is rebound to the new rowId.
    expect(subscribed).toContain("b");
  });
});
