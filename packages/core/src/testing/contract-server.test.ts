import { describe, expect, it } from "vitest";
import { Operator } from "../filtering/operators";
import { contractRows } from "./adapter-contract";
import { createContractServer } from "./contract-server";

describe("createContractServer", () => {
  it("serves the full contractRows set with an exact totalCount over the REST shape", async () => {
    const server = createContractServer();
    const response = await server.app.request("/rest/rows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ skip: 0, take: 100 }),
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as { rows: typeof contractRows; totalCount: number };
    expect(body.rows).toEqual(contractRows);
    expect(body.totalCount).toBe(contractRows.length);
  });

  it("filters, sorts, and paginates over the REST shape", async () => {
    const server = createContractServer();
    const response = await server.app.request("/rest/rows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        skip: 0,
        take: 1,
        sort: [{ field: "amount", direction: "asc" }],
        filter: {
          kind: "predicate",
          predicate: { field: "status", op: Operator.Eq, value: "break" },
        },
      }),
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      rows: { id: string }[];
      totalCount: number;
    };
    expect(body.rows).toEqual([{ id: "3", status: "break", amount: 20 }]);
    expect(body.totalCount).toBe(2);
  });

  it("returns a grouped REST envelope with totalCount and groupCount", async () => {
    const server = createContractServer();
    const response = await server.app.request("/rest/rows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        skip: 0,
        take: 100,
        groupBy: [{ field: "status" }],
        aggregations: [{ function: "sum", field: "amount", as: "sum" }],
      }),
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      groups: { key: unknown; rowCount: number; aggregations: Record<string, unknown> }[];
      totalCount: number;
      groupCount: number;
    };
    expect(body.totalCount).toBe(3);
    expect(body.groupCount).toBe(2);
    const breakGroup = body.groups.find((group) => group.key === "break");
    expect(breakGroup).toMatchObject({ rowCount: 2, aggregations: { sum: 50 } });
  });

  it("maps a validation failure to HTTP 400", async () => {
    const server = createContractServer();
    const response = await server.app.request("/rest/rows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        skip: 0,
        take: 1,
        sort: [{ field: "missing", direction: "asc" }],
      }),
    });

    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: { kind: string } };
    expect(body.error.kind).toBe("validation");
  });

  it("serves the DevExtreme loadOptions shape with skip/take and requireTotalCount", async () => {
    const server = createContractServer();
    const response = await server.app.request("/load", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ skip: 0, take: 100, requireTotalCount: true }),
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: typeof contractRows; totalCount: number };
    expect(body.data).toEqual(contractRows);
    expect(body.totalCount).toBe(contractRows.length);
  });

  it("translates a loadOptions sort descriptor and array-DSL filter", async () => {
    const server = createContractServer();
    const response = await server.app.request("/load", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        skip: 0,
        take: 1,
        sort: [{ selector: "amount", desc: false }],
        filter: ["status", "=", "break"],
        requireTotalCount: true,
      }),
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: { id: string }[]; totalCount: number };
    expect(body.data).toEqual([{ id: "3", status: "break", amount: 20 }]);
    expect(body.totalCount).toBe(2);
  });

  it("returns a loadOptions grouped result with group items, groupCount, and summaries", async () => {
    const server = createContractServer();
    const response = await server.app.request("/load", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        skip: 0,
        take: 100,
        group: [{ selector: "status" }],
        groupSummary: [{ selector: "amount", summaryType: "sum" }],
        requireTotalCount: true,
        requireGroupCount: true,
      }),
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: { key: unknown; count: number; summary: unknown[] }[];
      totalCount: number;
      groupCount: number;
    };
    expect(body.totalCount).toBe(3);
    expect(body.groupCount).toBe(2);
    const breakGroup = body.data.find((group) => group.key === "break");
    expect(breakGroup).toMatchObject({ count: 2, summary: [50] });
  });

  it("accepts a caller-supplied row set and column schema", async () => {
    interface Widget {
      id: string;
      label: string;
    }
    const server = createContractServer<Widget>({
      rows: [
        { id: "a", label: "Alpha" },
        { id: "b", label: "Beta" },
      ],
      columns: [{ id: "label", field: "label", type: "string" }],
      getRowId: (row) => row.id,
    });

    const response = await server.app.request("/rest/rows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ skip: 0, take: 100 }),
    });
    const body = (await response.json()) as { rows: Widget[]; totalCount: number };
    expect(body.totalCount).toBe(2);
    expect(body.rows.map((row) => row.label)).toEqual(["Alpha", "Beta"]);
  });
});
