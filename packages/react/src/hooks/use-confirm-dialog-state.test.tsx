// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { GridApi, GridWarningEvent } from "@hbfs-grid/core";
import { useConfirmDialogState } from "./use-confirm-dialog-state";

interface Row {
  id: string;
}

const makeWatchApi = () => {
  let row: Row | undefined = { id: "a" };
  let listener: (() => void) | undefined;
  const warnings: GridWarningEvent[] = [];
  const api = {
    getRow: () => row,
    subscribeRow: (_rowId: string, l: () => void) => {
      listener = l;
      return () => {
        if (listener === l) listener = undefined;
      };
    },
    _emitWarning: (event: GridWarningEvent) => warnings.push(event),
  } as unknown as GridApi<Row>;
  return {
    api,
    warnings,
    removeRow: () => {
      row = undefined;
      listener?.();
    },
  };
};

describe("useConfirmDialogState", () => {
  it("resolves true when confirmed and exposes the request payload", async () => {
    const { result } = renderHook(() => useConfirmDialogState());
    let promise!: Promise<boolean>;
    act(() => {
      promise = result.current.request({ actionId: "delete", label: "Delete" });
    });
    expect(result.current.pending?.actionId).toBe("delete");
    act(() => result.current.resolve(true));
    await expect(promise).resolves.toBe(true);
    expect(result.current.pending).toBeUndefined();
  });

  it("resolves false when cancelled", async () => {
    const { result } = renderHook(() => useConfirmDialogState());
    let promise!: Promise<boolean>;
    act(() => {
      promise = result.current.request({ actionId: "delete", label: "Delete" });
    });
    act(() => result.current.resolve(false));
    await expect(promise).resolves.toBe(false);
  });

  it("auto-dismisses with false when dismiss is called (target removed)", async () => {
    const { result } = renderHook(() => useConfirmDialogState());
    let promise!: Promise<boolean>;
    act(() => {
      promise = result.current.request({ actionId: "delete", label: "Delete" });
    });
    act(() => result.current.dismiss());
    await expect(promise).resolves.toBe(false);
    expect(result.current.pending).toBeUndefined();
  });

  it("auto-dismisses and emits a warning when the target row is removed while open", async () => {
    const { api, warnings, removeRow } = makeWatchApi();
    const { result } = renderHook(() => useConfirmDialogState(api));
    let promise!: Promise<boolean>;
    act(() => {
      promise = result.current.request({ actionId: "delete", label: "Delete", rowId: "a" });
    });
    expect(result.current.pending?.actionId).toBe("delete");
    act(() => removeRow());
    await expect(promise).resolves.toBe(false);
    expect(result.current.pending).toBeUndefined();
    expect(warnings).toEqual([
      expect.objectContaining({
        kind: "action-confirm-dismissed",
        actionId: "delete",
        reason: "target-removed",
      }),
    ]);
  });

  it("does not emit a warning when the user resolves before the row is removed", async () => {
    const { api, warnings } = makeWatchApi();
    const { result } = renderHook(() => useConfirmDialogState(api));
    let promise!: Promise<boolean>;
    act(() => {
      promise = result.current.request({ actionId: "delete", label: "Delete", rowId: "a" });
    });
    act(() => result.current.resolve(true));
    await expect(promise).resolves.toBe(true);
    expect(warnings).toEqual([]);
  });

  it("ignores a row removal that fires after the request already settled", async () => {
    const { api, warnings, removeRow } = makeWatchApi();
    const { result } = renderHook(() => useConfirmDialogState(api));
    let promise!: Promise<boolean>;
    act(() => {
      promise = result.current.request({ actionId: "delete", label: "Delete", rowId: "a" });
    });
    act(() => result.current.resolve(false));
    await expect(promise).resolves.toBe(false);
    act(() => removeRow());
    expect(warnings).toEqual([]);
  });

  it("ignores requests without a rowId (no watch wired)", async () => {
    const { api, warnings, removeRow } = makeWatchApi();
    const { result } = renderHook(() => useConfirmDialogState(api));
    let promise!: Promise<boolean>;
    act(() => {
      promise = result.current.request({ actionId: "delete", label: "Delete" });
    });
    act(() => removeRow());
    expect(result.current.pending?.actionId).toBe("delete");
    expect(warnings).toEqual([]);
    act(() => result.current.resolve(true));
    await expect(promise).resolves.toBe(true);
  });
});
