import { describe, expect, it } from "vitest";
import { Operator } from "../filtering/operators";
import { migrateGridState, type GridState, type GridStateV1 } from "./grid-state";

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
  selection: { kind: "explicit", rowIds: [] },
});

describe("migrateGridState", () => {
  it("migrates a v1 state with no filter to version 2", () => {
    const result = migrateGridState(baseV1());

    expect(result.version).toBe(2);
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

  it("returns a v2 state with columnFilters unchanged", () => {
    const state: GridState<Row> = {
      ...baseV1(),
      version: 2,
      columnFilters: { amount: { op: "gte", value: 10 } },
    };

    expect(migrateGridState(state)).toBe(state);
  });

  it("ignores malformed forward-compatible root extra keys and does not throw", () => {
    const state = { ...baseV1(), future: { unknown: true } } as GridStateV1<Row> & {
      future: unknown;
    };

    expect(() => migrateGridState(state)).not.toThrow();
    expect(migrateGridState(state).version).toBe(2);
  });
});
