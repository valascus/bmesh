import { Sel } from "@bmesh/core";
import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { GridApi, GridSnapshot } from "@bmesh/core";
import { usePendingIntents } from "./pending-intents";
import type { RowElementMap } from "./row-element-map";
import { internalOf } from "../internal-api";

interface Row {
  id: string;
}

const makeSnapshot = (overrides: Partial<GridSnapshot<Row>> = {}): GridSnapshot<Row> =>
  ({
    queryState: { kind: "success", viewQueryKey: "v", fetchedAt: 1 },
    rows: [],
    rowsStartIndex: 0,
    rowIdByIndex: [],
    viewport: {
      scrollTop: 0,
      scrollLeft: 0,
      containerHeight: 320,
      containerWidth: 800,
      rowHeight: 32,
    },
    columnLayout: {
      visibleStart: [],
      visibleMain: [],
      visibleEnd: [],
      hidden: [],
      widths: {},
      totalWidth: 0,
    },
    highlights: new Map(),
    selection: Sel.fromIds([]),
    ...overrides,
  }) as GridSnapshot<Row>;

const Harness = ({ api, rowMap }: { api: GridApi<Row>; rowMap: RowElementMap }) => {
  usePendingIntents(internalOf(api), rowMap);
  return null;
};

describe("pending intents", () => {
  it("fulfils pendingScrollRequest with a selector-free row map lookup", () => {
    const rowId = 'weird"id]\\:';
    const element = document.createElement("div");
    element.scrollIntoView = vi.fn();
    const rowMap: RowElementMap = new Map([[rowId, element]]);
    const ack = vi.fn();
    const api = {
      subscribe: () => () => {},
      getSnapshot: () =>
        makeSnapshot({ pendingScrollRequest: { id: 7, rowId, opts: { align: "center" } } }),
      focusCell: () => ({ ok: true, value: undefined }),
      _ackScrollRequest: ack,
      _ackFocusRequest: vi.fn(),
    } as never;

    render(<Harness api={api} rowMap={rowMap} />);

    expect(element.scrollIntoView).toHaveBeenCalledWith({ block: "center", behavior: "auto" });
    expect(ack).toHaveBeenCalledWith(7);
  });

  it("fulfils pendingFocusRequest and acks the request id", () => {
    const element = document.createElement("button");
    const focus = vi.spyOn(element, "focus");
    const rowMap: RowElementMap = new Map([["r1", element]]);
    const ack = vi.fn();
    const api = {
      subscribe: () => () => {},
      getSnapshot: () => makeSnapshot({ pendingFocusRequest: { id: 9, rowId: "r1" } }),
      focusCell: () => ({ ok: true, value: undefined }),
      _ackScrollRequest: vi.fn(),
      _ackFocusRequest: ack,
    } as never;

    render(<Harness api={api} rowMap={rowMap} />);

    expect(focus).toHaveBeenCalled();
    expect(ack).toHaveBeenCalledWith(9);
  });

  it("focuses a pending column request by escaped data attribute selector", () => {
    const row = document.createElement("div");
    const target = document.createElement("button");
    target.dataset.bmeshColumnId = 'amount.total"usd';
    const other = document.createElement("button");
    other.dataset.bmeshColumnId = "amount";
    row.append(target, other);
    const focus = vi.spyOn(target, "focus");
    const rowMap: RowElementMap = new Map([["r1", row]]);
    const ack = vi.fn();
    const api = {
      subscribe: () => () => {},
      getSnapshot: () =>
        makeSnapshot({
          pendingFocusRequest: { id: 10, rowId: "r1", columnId: 'amount.total"usd' },
        }),
      focusCell: () => ({ ok: true, value: undefined }),
      _ackScrollRequest: vi.fn(),
      _ackFocusRequest: ack,
    } as never;

    render(<Harness api={api} rowMap={rowMap} />);

    expect(focus).toHaveBeenCalled();
    expect(ack).toHaveBeenCalledWith(10);
  });

  it("defers the scroll ack until an off-projection row mounts, then DOM-refines it", () => {
    // The row is NOT in the row map on the first render (off-projection, not yet mounted).
    // Core has already set viewport.scrollTop so the row WILL mount on the next projection.
    const rowMap: RowElementMap = new Map();
    const scrollRequest = { id: 5, rowId: "45" };
    let rowIdByIndex: readonly string[] = ["0", "1", "2"];
    const ack = vi.fn();
    const api = {
      subscribe: () => () => {},
      getSnapshot: () => makeSnapshot({ pendingScrollRequest: scrollRequest, rowIdByIndex }),
      focusCell: () => ({ ok: true, value: undefined }),
      _ackScrollRequest: ack,
      _ackFocusRequest: vi.fn(),
    } as never;

    const { rerender } = render(<Harness api={api} rowMap={rowMap} />);
    // Off-projection: row not mounted yet, so nothing acked.
    expect(ack).not.toHaveBeenCalled();

    // The row mounts after core's scrollTop change re-projects the window.
    const element = document.createElement("div");
    element.scrollIntoView = vi.fn();
    rowMap.set("45", element);
    rowIdByIndex = ["43", "44", "45", "46"];
    rerender(<Harness api={api} rowMap={rowMap} />);

    expect(element.scrollIntoView).toHaveBeenCalledWith({ block: "center", behavior: "auto" });
    expect(ack).toHaveBeenCalledWith(5);
  });

  it("honours a new pendingScrollRequest during the same component lifecycle", () => {
    const first = document.createElement("div");
    const second = document.createElement("div");
    first.scrollIntoView = vi.fn();
    second.scrollIntoView = vi.fn();
    const rowMap: RowElementMap = new Map([
      ["r1", first],
      ["r2", second],
    ]);
    let snapshot = makeSnapshot({ pendingScrollRequest: { id: 1, rowId: "r1" } });
    const ack = vi.fn();
    const api = {
      subscribe: () => () => {},
      getSnapshot: () => snapshot,
      focusCell: () => ({ ok: true, value: undefined }),
      _ackScrollRequest: ack,
      _ackFocusRequest: vi.fn(),
    } as never;

    const { rerender } = render(<Harness api={api} rowMap={rowMap} />);
    snapshot = makeSnapshot({ pendingScrollRequest: { id: 2, rowId: "r2" } });
    rerender(<Harness api={api} rowMap={rowMap} />);

    expect(first.scrollIntoView).toHaveBeenCalledTimes(1);
    expect(second.scrollIntoView).toHaveBeenCalledTimes(1);
    expect(ack).toHaveBeenCalledWith(1);
    expect(ack).toHaveBeenCalledWith(2);
  });
});
