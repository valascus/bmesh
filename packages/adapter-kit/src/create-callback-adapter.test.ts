import { ok, type AdapterResult, type ColumnDef, type GetRowsResult } from "@hbfs-grid/core";
import { describe, expect, it, vi } from "vitest";
import { createCallbackAdapter } from "./create-callback-adapter";

interface Row {
  id: string;
  amount: number;
}

const columns: ColumnDef<Row>[] = [{ id: "amount", field: "amount", type: "number" }];

describe("createCallbackAdapter", () => {
  it("wires getRows through and exposes resolved capabilities", async () => {
    const adapter = createCallbackAdapter<Row>({
      columns,
      capabilities: { filtering: { enabled: true, operators: [] }, totalCount: "exact" },
      getRows: async () =>
        ok({
          kind: "flat",
          rows: [{ id: "1", amount: 10 }],
          totalCount: 1,
        }) satisfies GetRowsResult<Row>,
    });

    expect(adapter.capabilities.filtering.enabled).toBe(true);
    expect(adapter.capabilities.totalCount).toBe("exact");
    expect(adapter.columns).toBe(columns);

    const result = await adapter.getRows({ range: { kind: "offset", offset: 0, limit: 10 } });
    expect(result.ok).toBe(true);
    if (result.ok && result.value.kind === "flat") {
      expect(result.value.rows).toEqual([{ id: "1", amount: 10 }]);
    }
  });

  it("short-circuits getRows with an aborted error when the signal is already aborted", async () => {
    const getRows = vi.fn();
    const adapter = createCallbackAdapter<Row>({ columns, getRows });
    const controller = new AbortController();
    controller.abort();

    const result = await adapter.getRows(
      { range: { kind: "offset", offset: 0, limit: 10 } },
      { signal: controller.signal },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("aborted");
    expect(getRows).not.toHaveBeenCalled();
  });

  it("omits subscribe and exportRows when not provided", () => {
    const adapter = createCallbackAdapter<Row>({
      columns,
      getRows: async () => ok({ kind: "flat", rows: [] }) satisfies GetRowsResult<Row>,
    });
    expect(adapter.subscribe).toBeUndefined();
    expect(adapter.exportRows).toBeUndefined();
  });

  it("forwards subscribe when provided", () => {
    const unsubscribe = vi.fn();
    const subscribe = vi.fn(() => unsubscribe);
    const adapter = createCallbackAdapter<Row>({
      columns,
      getRows: async () => ok({ kind: "flat", rows: [] }) satisfies GetRowsResult<Row>,
      subscribe,
    });
    const off = adapter.subscribe?.({});
    expect(subscribe).toHaveBeenCalledTimes(1);
    off?.();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("wires exportRows through and short-circuits a pre-aborted signal", async () => {
    const exportRows = vi.fn(
      async (): Promise<AdapterResult<Blob | string | Uint8Array>> => ok("csv,data"),
    );
    const adapter = createCallbackAdapter<Row>({
      columns,
      getRows: async () => ok({ kind: "flat", rows: [] }) satisfies GetRowsResult<Row>,
      exportRows,
    });

    const fine = await adapter.exportRows?.({ scope: "all-filtered", format: "csv" });
    expect(fine?.ok).toBe(true);
    expect(exportRows).toHaveBeenCalledTimes(1);

    const controller = new AbortController();
    controller.abort();
    const aborted = await adapter.exportRows?.(
      { scope: "all-filtered", format: "csv" },
      { signal: controller.signal },
    );
    expect(aborted?.ok).toBe(false);
    if (aborted && !aborted.ok) expect(aborted.error.kind).toBe("aborted");
    expect(exportRows).toHaveBeenCalledTimes(1);
  });
});
