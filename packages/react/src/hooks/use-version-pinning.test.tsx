// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GridApi } from "@bmesh/core";
import { useVersionPinning, type VersionPinSource } from "./use-version-pinning";

afterEach(() => cleanup());

const makeSource = () => {
  let state: { version: number | undefined; stale: boolean } = { version: 1, stale: false };
  const listeners = new Set<() => void>();
  const source: VersionPinSource<number> & { set(next: typeof state): void } = {
    getPinState: () => state,
    subscribePin: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    reset: vi.fn(() => source.set({ version: undefined, stale: false })),
    bindGrid: vi.fn(() => () => {}),
    set(next) {
      state = next;
      for (const listener of listeners) listener();
    },
  };
  return source;
};

describe("useVersionPinning", () => {
  it("binds the grid, exposes the pin and stale state, and reloads with unpin + refetch", () => {
    const source = makeSource();
    const api = { refetch: vi.fn(), subscribe: () => () => {}, getSnapshot: () => ({}) };
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useVersionPinning(api as unknown as GridApi<unknown>, source);
    });
    expect(source.bindGrid).toHaveBeenCalledTimes(1);
    expect(result.current).toMatchObject({ version: 1, stale: false });

    act(() => source.set({ version: 1, stale: true }));
    expect(result.current.stale).toBe(true);
    const rendersBeforeReload = renders;

    act(() => result.current.reload());
    expect(source.reset).toHaveBeenCalledTimes(1);
    expect(api.refetch).toHaveBeenCalledTimes(1);
    expect(result.current).toMatchObject({ version: undefined, stale: false });
    expect(renders).toBe(rendersBeforeReload + 1);
  });
});
