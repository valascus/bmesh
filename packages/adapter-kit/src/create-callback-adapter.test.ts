import {
  ok,
  type Adapter,
  type AdapterCapabilities,
  type AdapterExportResult,
  type AdapterResult,
  type ColumnDef,
  type GetRowsResult,
  type GroupChildrenRequest,
  type Range,
} from "@bmesh/core";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import type { CallbackCapabilitiesInput } from "./capabilities";
import { createCallbackAdapter, type CallbackAdapterConfig } from "./create-callback-adapter";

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
    const exportRows = vi.fn(async (): Promise<AdapterResult<Blob | string | Uint8Array>> =>
      ok("csv,data"),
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

const empty = async (): Promise<GetRowsResult<Row>> => ok({ kind: "flat", rows: [] });
const range = { kind: "offset", offset: 0, limit: 10 } as const;

/** One of each optional member: a `Record`, so that a new member of `Adapter` is an error here. */
const everyMember: Record<
  Exclude<keyof Adapter<Row>, "capabilities" | "columns" | "getRows" | "local" | "over">,
  unknown
> = {
  sourceId: "orders",
  getGroupChildren: empty,
  normaliseGroupKey: (_field: string, value: unknown) => value,
  getChildren: async () => ok([]),
  childCount: () => 0,
  subscribe: () => () => {},
  exportRows: async () => ok("csv"),
  getRowIds: async () => ok([]),
  countSelection: async () => ok(0),
  summariseSelection: async () => ok({}),
  matches: async () => ok(new Set()),
};

describe("createCallbackAdapter takes the whole contract", () => {
  it("takes every optional method of Adapter, and every capability", () => {
    expectTypeOf<keyof CallbackAdapterConfig<Row>>().toEqualTypeOf<
      Exclude<keyof Adapter<Row>, "local" | "over">
    >();
    expectTypeOf<keyof CallbackCapabilitiesInput>().toEqualTypeOf<keyof AdapterCapabilities>();
  });

  it("puts on the result what is given, and nothing else", () => {
    const all = createCallbackAdapter<Row>({
      columns,
      getRows: empty,
      ...(everyMember as Partial<CallbackAdapterConfig<Row>>),
    });
    for (const name of Object.keys(everyMember)) {
      expect(all[name as keyof Adapter<Row>], name).toBeDefined();
    }
    const none = createCallbackAdapter<Row>({ columns, getRows: empty, sourceId: undefined });
    expect(Object.keys(none).sort()).toEqual(["capabilities", "columns", "getRows"]);
    // The grid's own marks are not taken, whatever a spread brings along.
    const marks = { local: true, over: () => ({}) };
    const marked = createCallbackAdapter<Row>({ columns, getRows: empty, ...marks });
    expect(Object.keys(marked).sort()).toEqual(["capabilities", "columns", "getRows"]);
  });

  it("calls a method of an object on that object", async () => {
    class Source {
      readonly columns = columns;
      readonly ids = ["1", "2"];
      getRows = empty;
      async getRowIds() {
        return ok(this.ids);
      }
    }
    const adapter = createCallbackAdapter<Row>(new Source());
    const signal = new AbortController().signal;
    expect(await adapter.getRowIds!({ query: { range }, range, signal })).toEqual(ok(["1", "2"]));
  });

  it("passes the reason of a request", async () => {
    const reasons: unknown[] = [];
    const adapter = createCallbackAdapter<Row>({
      columns,
      getRows: async (_query, { reason }) => {
        reasons.push(reason?.kind);
        return empty();
      },
    });
    await adapter.getRows({ range }, { reason: { kind: "initial" } });
    expect(reasons).toEqual(["initial"]);
  });

  it("answers a job or a download of an export as it is", async () => {
    const job: AdapterExportResult = { kind: "job", status: "queued", jobId: "7" };
    const adapter = createCallbackAdapter<Row>({
      columns,
      getRows: empty,
      exportRows: async () => ok(job),
    });
    expect(await adapter.exportRows!({ scope: "all-filtered", format: "xlsx" })).toEqual(ok(job));
  });

  it("reads the children of a group, and not after an abort", async () => {
    // Typed for cursor pages as the docs say.
    const children = vi.fn(async (_req: GroupChildrenRequest<Row, Range>) => empty());
    const adapter = createCallbackAdapter<Row>({
      columns,
      getRows: empty,
      getGroupChildren: children,
    });
    const controller = new AbortController();
    controller.abort();
    const result = await adapter.getGroupChildren!({
      query: { range },
      path: [],
      range,
      signal: controller.signal,
    });
    expect(!result.ok && result.error.kind).toBe("aborted");
    expect(children).not.toHaveBeenCalled();
  });

  it("declares the page sizes and that an export honours a selection filter", () => {
    const { capabilities } = createCallbackAdapter<Row>({
      columns,
      capabilities: { pageSize: 25, maxPageSize: 200, exportSelectionFilter: true },
      getRows: empty,
    });
    expect(capabilities).toMatchObject({
      pageSize: 25,
      maxPageSize: 200,
      exportSelectionFilter: true,
    });
  });
});
