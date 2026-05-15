import { describe, expect, it, vi } from "vitest";
import { createSubscriptionsStore } from "./subscriptions";

describe("createSubscriptionsStore", () => {
  it("notifies grid subscribers when snapshot changes", () => {
    const store = createSubscriptionsStore<{ value: number }>({ value: 0 });
    const listener = vi.fn();
    store.subscribe(listener);
    store.update((s) => ({ value: s.value + 1 }));
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("does not notify when snapshot is unchanged by identity", () => {
    const store = createSubscriptionsStore<{ value: number }>({ value: 0 });
    const listener = vi.fn();
    store.subscribe(listener);
    store.update((s) => s);
    expect(listener).not.toHaveBeenCalled();
  });

  it("getSnapshot returns the current state", () => {
    const store = createSubscriptionsStore<{ value: number }>({ value: 0 });
    store.update(() => ({ value: 42 }));
    expect(store.getSnapshot()).toEqual({ value: 42 });
  });

  it("notifies per-cell listeners when their cell value changes", () => {
    const store = createSubscriptionsStore<unknown>({});
    const a = vi.fn();
    const b = vi.fn();
    store.subscribeCell("r1", "amount", a);
    store.subscribeCell("r1", "status", b);
    store.notifyCell("r1", "amount");
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).not.toHaveBeenCalled();
  });

  it("notifies per-row listeners on any patch affecting the row", () => {
    const store = createSubscriptionsStore<unknown>({});
    const listener = vi.fn();
    store.subscribeRow("r1", listener);
    store.notifyRow("r1");
    store.notifyRow("r1");
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("does not notify per-row listeners when other rows change", () => {
    const store = createSubscriptionsStore<unknown>({});
    const listener = vi.fn();
    store.subscribeRow("r1", listener);
    store.notifyRow("r2");
    expect(listener).not.toHaveBeenCalled();
  });

  it("notifies viewport listeners on notifyViewport", () => {
    const store = createSubscriptionsStore<unknown>({});
    const listener = vi.fn();
    store.subscribeViewport(listener);
    store.notifyViewport();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("unsubscribe stops further per-cell notifications", () => {
    const store = createSubscriptionsStore<unknown>({});
    const a = vi.fn();
    const off = store.subscribeCell("r1", "amount", a);
    store.notifyCell("r1", "amount");
    off();
    store.notifyCell("r1", "amount");
    expect(a).toHaveBeenCalledTimes(1);
  });

  it("unsubscribe stops grid, row, and viewport notifications", () => {
    const store = createSubscriptionsStore<{ value: number }>({ value: 0 });
    const grid = vi.fn();
    const row = vi.fn();
    const viewport = vi.fn();
    const offGrid = store.subscribe(grid);
    const offRow = store.subscribeRow("r1", row);
    const offViewport = store.subscribeViewport(viewport);

    offGrid();
    offRow();
    offViewport();
    store.update((s) => ({ value: s.value + 1 }));
    store.notifyRow("r1");
    store.notifyViewport();

    expect(grid).not.toHaveBeenCalled();
    expect(row).not.toHaveBeenCalled();
    expect(viewport).not.toHaveBeenCalled();
  });

  it("returns no-op unsubscribers after destroy", () => {
    const store = createSubscriptionsStore<unknown>({});
    store.destroy();
    expect(() => {
      store.subscribe(() => {})();
      store.subscribeCell("r1", "amount", () => {})();
      store.subscribeRow("r1", () => {})();
      store.subscribeViewport(() => {})();
    }).not.toThrow();
  });

  it("does not notify any listener after destroy", () => {
    const store = createSubscriptionsStore<{ value: number }>({ value: 0 });
    const grid = vi.fn();
    const cell = vi.fn();
    const row = vi.fn();
    const viewport = vi.fn();
    store.subscribe(grid);
    store.subscribeCell("r1", "f", cell);
    store.subscribeRow("r1", row);
    store.subscribeViewport(viewport);
    store.destroy();
    store.update(() => ({ value: 1 }));
    store.notifyCell("r1", "f");
    store.notifyRow("r1");
    store.notifyViewport();
    expect(grid).not.toHaveBeenCalled();
    expect(cell).not.toHaveBeenCalled();
    expect(row).not.toHaveBeenCalled();
    expect(viewport).not.toHaveBeenCalled();
  });
});
