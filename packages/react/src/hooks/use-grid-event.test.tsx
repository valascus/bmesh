// @vitest-environment happy-dom

import { Sel, type GridApi, type RowClickEvent } from "@bmesh/core";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { StrictMode, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BMesh } from "../components/bmesh";
import { makeCountingAdapter, settleReal, testGetRowId, type TestRow } from "./test-adapters";
import { stubViewportSize, type ViewportStub } from "./test-viewport";
import { useGridApi } from "./use-grid-api";
import { useGridEvent } from "./use-grid-event";
import { internalOf } from "../internal-api";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

let viewport: ViewportStub;
beforeEach(() => {
  viewport = stubViewportSize(400, 600);
});
afterEach(() => {
  cleanup();
  viewport.restore();
  vi.restoreAllMocks();
});

const settle = () => act(async () => settleReal());
const click = (api: GridApi<TestRow>, rowId = "1"): void =>
  act(() =>
    internalOf(api)._notifyRowClick(rowId, { shift: false, ctrl: false, meta: false, alt: false }),
  );

/** Counts the listeners on `events.rowClick`, so that what is left of them can be told. */
const counted = (api: GridApi<TestRow>) => {
  const stats = { subscribes: 0, listeners: 0 };
  const channel = api.events.rowClick;
  const subscribe = channel.subscribe;
  channel.subscribe = (listener) => {
    stats.subscribes += 1;
    stats.listeners += 1;
    const off = subscribe(listener);
    return () => {
      stats.listeners -= 1;
      off();
    };
  };
  return stats;
};

const makeApi = async (): Promise<GridApi<TestRow>> => {
  const { adapter } = makeCountingAdapter();
  let api!: GridApi<TestRow>;
  const Probe = (): ReactNode => {
    api = useGridApi<TestRow>({ adapter, getRowId: testGetRowId, deferUntilSized: false });
    return null;
  };
  render(<Probe />);
  await settle();
  return api;
};

describe("useGridEvent", () => {
  it("calls the newest handler over one subscription, and leaves nothing behind", async () => {
    const api = await makeApi();
    const stats = counted(api);
    const Listener = ({ handler }: { handler: (event: RowClickEvent) => void }) => {
      useGridEvent(api, "rowClick", handler);
      return null;
    };
    const first = vi.fn();
    const second = vi.fn();
    const view = render(<Listener handler={first} />);
    click(api, "1");
    view.rerender(<Listener handler={second} />);
    view.rerender(<Listener handler={second} />);
    click(api, "2");
    expect(first.mock.calls.map(([e]) => e.rowId)).toEqual(["1"]);
    expect(second.mock.calls.map(([e]) => e.rowId)).toEqual(["2"]);
    expect(stats.subscribes).toBe(1);
    view.unmount();
    expect(stats.listeners).toBe(0);
  });

  it("StrictMode leaves one listener while mounted and none after", async () => {
    const api = await makeApi();
    const stats = counted(api);
    const handler = vi.fn();
    const Listener = () => {
      useGridEvent(api, "rowClick", handler);
      return null;
    };
    const view = render(
      <StrictMode>
        <Listener />
      </StrictMode>,
    );
    expect(stats.listeners).toBe(1);
    click(api);
    expect(handler).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(stats.listeners).toBe(0);
  });

  it("without a handler it does not subscribe", async () => {
    const api = await makeApi();
    const stats = counted(api);
    const Listener = () => {
      useGridEvent(api, "rowClick", undefined);
      return null;
    };
    render(<Listener />);
    expect(stats.subscribes).toBe(0);
  });

  it("takes the grid of BMeshProvider when no api is given", async () => {
    const handler = vi.fn();
    let api!: GridApi<TestRow>;
    const Inside = () => {
      useGridEvent("rowClick", handler);
      return null;
    };
    const { adapter } = makeCountingAdapter();
    const Probe = () => {
      api = useGridApi<TestRow>({ adapter, getRowId: testGetRowId });
      return <BMesh<TestRow> api={api} aria-label="Rows" overlay={<Inside />} />;
    };
    render(<Probe />);
    await settle();
    click(api);
    expect(handler).toHaveBeenCalledTimes(1);
  });
});

describe("onRowClick and onSelectionChange on <BMesh>", () => {
  const rowCell = (container: HTMLElement) =>
    container.querySelector('[role="row"][data-bmesh-row-id="1"] [role="gridcell"]')!;

  it("are called in the inline form, with the newest handler", async () => {
    const { adapter } = makeCountingAdapter();
    const stale = vi.fn();
    const onRowClick = vi.fn();
    const onSelectionChange = vi.fn();
    const grid = (handler: (event: RowClickEvent) => void) => (
      <BMesh<TestRow>
        adapter={adapter}
        getRowId={testGetRowId}
        aria-label="Rows"
        onRowClick={handler}
        onSelectionChange={onSelectionChange}
      />
    );
    const view = render(grid(stale));
    await settle();
    view.rerender(grid(onRowClick));
    act(() => void fireEvent.click(rowCell(view.container)));
    expect(stale).not.toHaveBeenCalled();
    expect(onRowClick.mock.calls[0]![0].rowId).toBe("1");
    expect(onSelectionChange).toHaveBeenCalledTimes(1);
    expect([...onSelectionChange.mock.calls[0]![0].selection.include.keys()]).toEqual(["1"]);
  });

  it("are called with an api, also for a change that the app makes", async () => {
    const { adapter } = makeCountingAdapter();
    const onSelectionChange = vi.fn();
    const onRowClick = vi.fn();
    let api!: GridApi<TestRow>;
    const Probe = () => {
      api = useGridApi<TestRow>({ adapter, getRowId: testGetRowId });
      return (
        <BMesh<TestRow>
          api={api}
          aria-label="Rows"
          onRowClick={onRowClick}
          onSelectionChange={onSelectionChange}
        />
      );
    };
    const view = render(<Probe />);
    await settle();
    act(() => void api.setSelection(Sel.fromIds(["2"])));
    expect(onSelectionChange).toHaveBeenCalledTimes(1);
    act(() => void fireEvent.click(rowCell(view.container)));
    expect(onRowClick).toHaveBeenCalledTimes(1);
  });
});
