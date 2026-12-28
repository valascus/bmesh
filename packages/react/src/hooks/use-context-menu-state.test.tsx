// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { GridApi, HeaderContextMenuEvent, RowContextMenuEvent } from "@bmesh/core";
import { useContextMenuState } from "./use-context-menu-state";

interface Row {
  id: string;
}

const makeApi = () => {
  let cellListener: ((e: never) => void) | undefined;
  let rowListener: ((e: RowContextMenuEvent) => void) | undefined;
  let groupListener: ((e: RowContextMenuEvent) => void) | undefined;
  let headerListener: ((e: HeaderContextMenuEvent) => void) | undefined;
  const api = {
    events: {
      cellContextMenu: { subscribe: (l: (e: never) => void) => ((cellListener = l), () => {}) },
      rowContextMenu: {
        subscribe: (l: (e: RowContextMenuEvent) => void) => ((rowListener = l), () => {}),
      },
      groupContextMenu: {
        subscribe: (l: (e: RowContextMenuEvent) => void) => ((groupListener = l), () => {}),
      },
      headerContextMenu: {
        subscribe: (l: (e: HeaderContextMenuEvent) => void) => ((headerListener = l), () => {}),
      },
    },
  } as unknown as GridApi<Row>;
  void cellListener;
  return {
    api,
    emitRow: (e: RowContextMenuEvent) => rowListener?.(e),
    emitGroup: (e: RowContextMenuEvent) => groupListener?.(e),
    emitHeader: (e: HeaderContextMenuEvent) => headerListener?.(e),
  };
};

describe("useContextMenuState", () => {
  it("opens with the row payload when a row context-menu event fires and closes on demand", () => {
    const { api, emitRow } = makeApi();
    const { result } = renderHook(() => useContextMenuState(api));
    expect(result.current.menu).toBeUndefined();
    act(() =>
      emitRow({ rowId: "a", anchor: { x: 1, y: 2, width: 3, height: 4 }, preventDefault: false }),
    );
    expect(result.current.menu).toMatchObject({ target: "row", rowId: "a" });
    act(() => result.current.close());
    expect(result.current.menu).toBeUndefined();
  });

  it("opens with a group target", () => {
    const { api, emitGroup } = makeApi();
    const { result } = renderHook(() => useContextMenuState(api));
    const anchor = { x: 1, y: 2, width: 3, height: 4 };
    act(() => emitGroup({ rowId: "group:a", anchor, preventDefault: false }));
    expect(result.current.menu).toEqual({ target: "group", rowId: "group:a", anchor });
  });

  it("sets preventDefault on the event so the browser menu is suppressed", () => {
    const { api, emitRow } = makeApi();
    renderHook(() => useContextMenuState(api));
    const event: RowContextMenuEvent = {
      rowId: "a",
      anchor: { x: 1, y: 2, width: 3, height: 4 },
      preventDefault: false,
    };
    act(() => emitRow(event));
    expect(event.preventDefault).toBe(true);
  });

  it("opens with the header payload but leaves the native menu intact (no controlled header menu yet)", () => {
    const { api, emitHeader } = makeApi();
    const { result } = renderHook(() => useContextMenuState(api));
    const event: HeaderContextMenuEvent = {
      columnId: "amount",
      anchor: { x: 1, y: 2, width: 3, height: 4 },
      preventDefault: false,
    };
    act(() => emitHeader(event));
    expect(result.current.menu).toMatchObject({ target: "header", columnId: "amount" });
    // The headless context menu does not render a header surface, so the native menu must still
    // appear: the event is not preventDefaulted (documented follow-up: reuse the Phase 5 column menu).
    expect(event.preventDefault).toBe(false);
  });
});

describe("useContextMenuState with offers", () => {
  it("leaves the browser's menu and opens nothing where nothing is offered", () => {
    const { api, emitRow, emitGroup } = makeApi();
    const offers = vi.fn((rowId: string) => rowId !== "a");
    const { result } = renderHook(() => useContextMenuState(api, { offers }));
    const anchor = { x: 1, y: 2, width: 3, height: 4 };
    const refused = { rowId: "a", anchor, preventDefault: false };
    act(() => emitRow(refused));
    expect(refused.preventDefault).toBe(false);
    expect(result.current.menu).toBeUndefined();
    const offered = { rowId: "b", anchor, preventDefault: false };
    act(() => emitRow(offered));
    expect(offered.preventDefault).toBe(true);
    expect(result.current.menu).toMatchObject({ target: "row", rowId: "b" });
    act(() => emitGroup({ rowId: "g", anchor, preventDefault: false }));
    expect(offers).toHaveBeenLastCalledWith("g", "group");
    expect(result.current.menu).toMatchObject({ target: "group" });
  });
});
