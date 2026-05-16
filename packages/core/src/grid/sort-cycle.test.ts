import { describe, expect, it } from "vitest";
import type { SortClause } from "../adapter/query";
import { cycleSort } from "./sort-cycle";

interface Row {
  amount: number;
  name: string;
  status: string;
  settledAt: Date;
}

describe("cycleSort", () => {
  it("adds an ascending sort for an unsorted field", () => {
    expect(cycleSort<Row>({ sort: undefined, field: "amount", multi: false })).toEqual([
      { field: "amount", direction: "asc" },
    ]);
  });

  it("advances an ascending single-sort clause to descending", () => {
    expect(
      cycleSort<Row>({
        sort: [{ field: "amount", direction: "asc" }],
        field: "amount",
        multi: false,
      }),
    ).toEqual([{ field: "amount", direction: "desc" }]);
  });

  it("removes a descending single-sort clause", () => {
    expect(
      cycleSort<Row>({
        sort: [{ field: "amount", direction: "desc" }],
        field: "amount",
        multi: false,
      }),
    ).toBeUndefined();
  });

  it("switches fields in single-sort mode", () => {
    expect(
      cycleSort<Row>({
        sort: [
          { field: "amount", direction: "desc" },
          { field: "status", direction: "asc" },
        ],
        field: "name",
        multi: false,
      }),
    ).toEqual([{ field: "name", direction: "asc" }]);
  });

  it("adds a field in multi-sort mode while preserving existing clause order", () => {
    expect(
      cycleSort<Row>({
        sort: [
          { field: "amount", direction: "asc" },
          { field: "status", direction: "desc" },
        ],
        field: "name",
        multi: true,
      }),
    ).toEqual([
      { field: "amount", direction: "asc" },
      { field: "status", direction: "desc" },
      { field: "name", direction: "asc" },
    ]);
  });

  it("advances the targeted field in multi-sort mode without moving other clauses", () => {
    expect(
      cycleSort<Row>({
        sort: [
          { field: "amount", direction: "asc" },
          { field: "status", direction: "asc" },
          { field: "settledAt", direction: "desc" },
        ],
        field: "status",
        multi: true,
      }),
    ).toEqual([
      { field: "amount", direction: "asc" },
      { field: "status", direction: "desc" },
      { field: "settledAt", direction: "desc" },
    ]);
  });

  it("removes the targeted field in multi-sort mode without moving other clauses", () => {
    const sort: readonly SortClause<Row>[] = [
      { field: "amount", direction: "asc" },
      { field: "status", direction: "desc" },
      { field: "settledAt", direction: "asc" },
    ];

    expect(cycleSort<Row>({ sort, field: "status", multi: true })).toEqual([
      { field: "amount", direction: "asc" },
      { field: "settledAt", direction: "asc" },
    ]);
  });
});
