// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GridApi } from "@hbfs-grid/core";
import { useMeasuredRowHeight } from "./use-measured-row-height";

interface Row {
  id: string;
}

afterEach(() => cleanup());

const makeApi = () =>
  ({
    setRenderRowHeight: vi.fn(() => ({ ok: true, value: undefined })),
  }) as unknown as GridApi<Row>;

describe("useMeasuredRowHeight", () => {
  it("reports clamped measured height to the grid api", () => {
    const api = makeApi();
    const { result } = renderHook(() =>
      useMeasuredRowHeight({
        api,
        rowId: "detail:a",
        minHeight: 48,
        maxHeight: 240,
      }),
    );

    act(() => result.current.report(500));

    expect(api.setRenderRowHeight).toHaveBeenCalledWith("detail:a", 240);
  });

  it("does not report duplicate clamped heights", () => {
    const api = makeApi();
    const { result } = renderHook(() =>
      useMeasuredRowHeight({
        api,
        rowId: "detail:a",
        minHeight: 48,
        maxHeight: 240,
      }),
    );

    act(() => {
      result.current.report(500);
      result.current.report(300);
    });

    expect(api.setRenderRowHeight).toHaveBeenCalledTimes(1);
  });
});
