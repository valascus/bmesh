import { EMPTY_SELECTION_STATE } from "../selection/sel";
import { describe, expect, it } from "vitest";
import { Operator } from "../filtering/operators";
import {
  migrateGridState,
  type GridStateV1,
  type GridStateV2,
  type GridStateV3,
} from "./grid-state";

interface Row {
  id: string;
  amount: number;
  status: string;
}

const baseV1 = (): GridStateV1<Row> => ({
  version: 1,
  columns: { order: ["id", "amount"], widths: {}, hidden: [], pinned: {} },
  sort: undefined,
  expandedGroups: [],
  expandedDetail: [],
  selection: EMPTY_SELECTION_STATE,
});

describe("migrateGridState", () => {
  it("migrates a v1 state with no filter to version 3", () => {
    const result = migrateGridState(baseV1());

    expect(result.version).toBe(3);
    expect(result.filter).toBeUndefined();
    expect(result.columnFilters).toBeUndefined();
  });

  it("keeps a scalar programmatic filter from v1", () => {
    const state = {
      ...baseV1(),
      filter: { kind: "predicate", predicate: { field: "amount", op: Operator.Gt, value: 5 } },
    } satisfies GridStateV1<Row>;

    expect(migrateGridState(state).filter).toEqual(state.filter);
  });

  it("keeps a complex filter tree from v1", () => {
    const state = {
      ...baseV1(),
      filter: {
        kind: "and",
        children: [
          { kind: "predicate", predicate: { field: "amount", op: Operator.Gt, value: 5 } },
          {
            kind: "not",
            child: {
              kind: "predicate",
              predicate: { field: "status", op: Operator.Eq, value: "x" },
            },
          },
        ],
      },
    } satisfies GridStateV1<Row>;

    expect(migrateGridState(state).filter).toEqual(state.filter);
  });

  it("migrates a v2 state to v3 without adding aggregations", () => {
    const state: GridStateV2<Row> = {
      ...baseV1(),
      version: 2,
      columnFilters: { amount: { op: "gte", value: 10 } },
    };

    const result = migrateGridState(state);

    expect(result).not.toBe(state);
    expect(result.version).toBe(3);
    expect(result.columnFilters).toEqual(state.columnFilters);
    expect(result.aggregations).toBeUndefined();
  });

  it("drops legacy extra aggregations from v2 state during migration", () => {
    const state = {
      ...baseV1(),
      version: 2,
      aggregations: [{ field: "amount", function: "sum", as: "legacyTotal" }],
    } as GridStateV2<Row> & { aggregations: unknown };

    expect(migrateGridState(state).aggregations).toBeUndefined();
  });

  it("preserves v3 aggregations and returns the same object", () => {
    const state: GridStateV3<Row> = {
      ...baseV1(),
      version: 3,
      aggregations: [{ field: "amount", function: "sum", as: "totalAmount" }],
    };

    expect(migrateGridState(state)).toBe(state);
  });

  it("ignores malformed forward-compatible root extra keys and does not throw", () => {
    const state = { ...baseV1(), future: { unknown: true } } as GridStateV1<Row> & {
      future: unknown;
    };

    expect(() => migrateGridState(state)).not.toThrow();
    expect(migrateGridState(state).version).toBe(3);
  });
});
