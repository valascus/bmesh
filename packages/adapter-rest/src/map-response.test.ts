import type { Query } from "@hbfs-grid/core";
import { describe, expect, it } from "vitest";
import { defaultMapResponse } from "./map-response";

interface Row {
  id: string;
  amount: number;
}

const flatQuery: Query<Row> = { range: { kind: "offset", offset: 0, limit: 10 } };

describe("defaultMapResponse", () => {
  it("normalizes a flat envelope", () => {
    const result = defaultMapResponse<Row>(
      { rows: [{ id: "1", amount: 10 }], totalCount: 1 },
      flatQuery,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.rows).toEqual([{ id: "1", amount: 10 }]);
      expect(result.value.totalCount).toBe(1);
    }
  });

  it("normalizes a grouped envelope and carries groupCount", () => {
    const groupedQuery: Query<Row> = {
      range: { kind: "offset", offset: 0, limit: 10 },
      groupBy: [{ field: "amount" }],
    };
    const result = defaultMapResponse<Row>(
      {
        groups: [{ field: "amount", key: 10, rowCount: 1, aggregations: {} }],
        totalCount: 1,
        groupCount: 1,
      },
      groupedQuery,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.groups).toEqual([
        { field: "amount", key: 10, rowCount: 1, aggregations: {} },
      ]);
      expect(result.value.groupCount).toBe(1);
      expect(result.value.totalCount).toBe(1);
    }
  });

  it("returns an adapter error when the response is not an object", () => {
    const result = defaultMapResponse<Row>(null, flatQuery);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("adapter");
  });

  it("returns an adapter error when a flat query is missing rows", () => {
    const result = defaultMapResponse<Row>({ totalCount: 0 }, flatQuery);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("adapter");
  });

  it("returns an adapter error when a grouped query is missing groups", () => {
    const groupedQuery: Query<Row> = {
      range: { kind: "offset", offset: 0, limit: 10 },
      groupBy: [{ field: "amount" }],
    };
    const result = defaultMapResponse<Row>({ totalCount: 0 }, groupedQuery);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("adapter");
  });
});
