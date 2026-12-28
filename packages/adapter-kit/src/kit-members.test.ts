/** What the members that the kit takes now do to an adapter that was made with it before. */
import { InMemoryAdapter, ok, type Adapter, type ColumnDef } from "@bmesh/core";
import { createRestAdapter } from "@bmesh/adapter-rest";
import { describe, expect, it } from "vitest";
import { createCallbackAdapter } from "./create-callback-adapter";
import { createLatencyAdapter } from "./latency-adapter";
import { createVersionPinnedAdapter } from "./version-pinning";

interface Row {
  id: string;
  tenant: string;
}
const columns: ColumnDef<Row>[] = [
  { id: "id", field: "id", type: "string" },
  { id: "tenant", field: "tenant", type: "string" },
];
const memory = () =>
  new InMemoryAdapter<Row>({
    rows: [
      { id: "1", tenant: "a" },
      { id: "2", tenant: "b" },
    ],
    columns,
    getRowId: ({ id }) => id,
  });
const range = { kind: "offset", offset: 0, limit: 10 } as const;

describe("members", () => {
  it("does not take `local` from an adapter that is spread and made remote", () => {
    const inner = memory();
    const adapter = createCallbackAdapter<Row>({
      ...inner,
      getRows: (q, c) => inner.getRows(q, c),
    });
    expect(adapter.local).toBeUndefined();
  });

  it("asks the `getRows` of the app for a group when the wrapper names what it forwards", async () => {
    const inner = createLatencyAdapter<Row>(memory(), { seed: 1, baseMs: 0, jitterMs: 0 });
    // No spread: each member that is given is used, and `getGroupChildren` of `inner` knows no filter.
    const onlyA: Adapter<Row> = createCallbackAdapter<Row>({
      columns: inner.columns,
      capabilities: inner.capabilities,
      getRows: (query, ctx) =>
        inner.getRows(
          {
            ...query,
            filter: { kind: "predicate", predicate: { field: "tenant", op: "eq", value: "a" } },
          },
          ctx,
        ),
    });
    // The grid asks `getGroupChildren` when it is there, else `getRows` with the path as a filter.
    const answer = await (onlyA.getGroupChildren?.({
      query: { range, groupBy: [{ field: "tenant" }] },
      path: [],
      range,
    }) ?? onlyA.getRows({ range, groupBy: [{ field: "tenant" }] }));
    expect(answer.ok && answer.value.kind === "grouped" && answer.value.groups.length).toBe(1);
  });

  it("REST: a member and `headers` see the same `this`", async () => {
    const sent: (string | null)[] = [];
    const config = {
      url: "http://x/",
      columns,
      token: "old",
      headers(): Record<string, string> {
        return { authorization: this.token };
      },
      childCount(): number {
        this.token = "new";
        return 0;
      },
      fetch: async (request: RequestInfo | URL) => {
        sent.push((request as Request).headers.get("authorization"));
        return new Response(JSON.stringify({ rows: [] }));
      },
    };
    const adapter = createRestAdapter<Row>(config as never);
    adapter.childCount!({ id: "1", tenant: "a" });
    await adapter.getRows({ range });
    expect(sent).toEqual(["new"]);
  });

  it("leaves out a member that is given as undefined", () => {
    const given = { columns, getRows: async () => ok({ kind: "flat" as const, rows: [] }) };
    const adapter = createCallbackAdapter<Row>({ ...given, getRowIds: undefined } as never);
    expect("getRowIds" in adapter).toBe(false);
    const pinned = createVersionPinnedAdapter<Row, number>({
      columns,
      getRows: async () => ok({ response: { kind: "flat", rows: [] }, version: 1 }),
      getGroupChildren: undefined,
    } as never);
    expect("getGroupChildren" in pinned).toBe(false);
  });
});
