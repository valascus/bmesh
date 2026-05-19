import { describe, expect, it } from "vitest";
import { defaultInMemoryCapabilities } from "../adapter/capabilities";
import type { ColumnDef } from "../columns/column-def";
import type { NormalizedColumn } from "../grid/column-overlay";
import {
  isColumnFilterOperator,
  normalizeColumnFilterModel,
  getColumnFilterOperators,
} from "./column-filter-model";

interface Row {
  id: string;
  amount: number | null;
  status: string;
  active: boolean;
  settledAt?: Date;
}

const createNormalizedColumn = <TRow extends object>(
  column: ColumnDef<TRow>,
): NormalizedColumn<TRow> => ({
  kind: "schema",
  id: column.id,
  column,
  copyable: true,
});

const createViewOnlyColumn = <TRow extends object>(id: string): NormalizedColumn<TRow> => ({
  kind: "view-only",
  id,
  overlay: { id },
  copyable: true,
});

describe("isColumnFilterOperator", () => {
  it("returns true for valid column filter operators", () => {
    expect(isColumnFilterOperator("eq")).toBe(true);
    expect(isColumnFilterOperator("neq")).toBe(true);
    expect(isColumnFilterOperator("gt")).toBe(true);
    expect(isColumnFilterOperator("gte")).toBe(true);
    expect(isColumnFilterOperator("lt")).toBe(true);
    expect(isColumnFilterOperator("lte")).toBe(true);
    expect(isColumnFilterOperator("contains")).toBe(true);
    expect(isColumnFilterOperator("startsWith")).toBe(true);
    expect(isColumnFilterOperator("endsWith")).toBe(true);
    expect(isColumnFilterOperator("between")).toBe(true);
    expect(isColumnFilterOperator("in")).toBe(true);
    expect(isColumnFilterOperator("notIn")).toBe(true);
    expect(isColumnFilterOperator("isNull")).toBe(true);
    expect(isColumnFilterOperator("isNotNull")).toBe(true);
  });

  it("returns false for invalid operators", () => {
    expect(isColumnFilterOperator("invalid" as any)).toBe(false);
    expect(isColumnFilterOperator("" as any)).toBe(false);
  });
});

describe("normalizeColumnFilterModel", () => {
  it("returns null for unknown non-object input", () => {
    expect(normalizeColumnFilterModel(null)).toBeNull();
    expect(normalizeColumnFilterModel(undefined)).toBeNull();
    expect(normalizeColumnFilterModel("contains")).toBeNull();
  });

  it("returns null for unknown object shapes", () => {
    expect(normalizeColumnFilterModel({})).toBeNull();
    expect(normalizeColumnFilterModel({ op: "contains" })).toBeNull();
    expect(normalizeColumnFilterModel({ op: "in" })).toBeNull();
  });

  describe("scalar operators", () => {
    it("normalizes empty string to null for text operators", () => {
      const model = { op: "contains" as const, value: "" };
      const result = normalizeColumnFilterModel(model);
      expect(result).toBeNull();
    });

    it("normalizes undefined to null", () => {
      const model = { op: "eq" as const, value: undefined };
      const result = normalizeColumnFilterModel(model);
      expect(result).toBeNull();
    });

    it("normalizes null to null", () => {
      const model = { op: "eq" as const, value: null };
      const result = normalizeColumnFilterModel(model);
      expect(result).toBeNull();
    });

    it("normalizes NaN to null", () => {
      const model = { op: "eq" as const, value: Number.NaN };
      const result = normalizeColumnFilterModel(model);
      expect(result).toBeNull();
    });

    it("preserves non-empty string values", () => {
      const model = { op: "contains" as const, value: "test" };
      const result = normalizeColumnFilterModel(model);
      expect(result).toEqual(model);
    });

    it("preserves numeric values", () => {
      const model = { op: "eq" as const, value: 42 };
      const result = normalizeColumnFilterModel(model);
      expect(result).toEqual(model);
    });

    it("preserves zero as a valid value", () => {
      const model = { op: "eq" as const, value: 0 };
      const result = normalizeColumnFilterModel(model);
      expect(result).toEqual(model);
    });

    it("preserves false as a valid value", () => {
      const model = { op: "eq" as const, value: false };
      const result = normalizeColumnFilterModel(model);
      expect(result).toEqual(model);
    });

    it("preserves boolean values", () => {
      const model = { op: "eq" as const, value: true };
      const result = normalizeColumnFilterModel(model);
      expect(result).toEqual(model);
    });

    it("normalizes NaN in numeric context", () => {
      const model = { op: "gt" as const, value: Number.NaN };
      const result = normalizeColumnFilterModel(model);
      expect(result).toBeNull();
    });

    it("preserves string date values", () => {
      const model = { op: "eq" as const, value: "2026-05-18" };
      const result = normalizeColumnFilterModel(model);
      expect(result).toEqual(model);
    });
  });

  describe("between operator", () => {
    it("normalizes to null when both values are empty", () => {
      const model = { op: "between" as const, value: ["", ""] as const };
      const result = normalizeColumnFilterModel(model);
      expect(result).toBeNull();
    });

    it("normalizes to null when first value is empty", () => {
      const model = { op: "between" as const, value: ["", 100] as const };
      const result = normalizeColumnFilterModel(model);
      expect(result).toBeNull();
    });

    it("normalizes to null when second value is empty", () => {
      const model = { op: "between" as const, value: [100, ""] as const };
      const result = normalizeColumnFilterModel(model);
      expect(result).toBeNull();
    });

    it("normalizes to null when either value is null", () => {
      const model = { op: "between" as const, value: [null, 100] as const };
      const result = normalizeColumnFilterModel(model);
      expect(result).toBeNull();
    });

    it("normalizes to null when either value is undefined", () => {
      const model = { op: "between" as const, value: [undefined, 100] as const };
      const result = normalizeColumnFilterModel(model);
      expect(result).toBeNull();
    });

    it("normalizes to null when either value is NaN", () => {
      const model = { op: "between" as const, value: [Number.NaN, 100] as const };
      const result = normalizeColumnFilterModel(model);
      expect(result).toBeNull();
    });

    it("preserves valid between values", () => {
      const model = { op: "between" as const, value: [10, 100] as const };
      const result = normalizeColumnFilterModel(model);
      expect(result).toEqual(model);
    });

    it("preserves between with zero as valid value", () => {
      const model = { op: "between" as const, value: [0, 100] as const };
      const result = normalizeColumnFilterModel(model);
      expect(result).toEqual(model);
    });

    it("preserves between with date strings", () => {
      const model = {
        op: "between" as const,
        value: ["2026-05-01", "2026-05-31"] as const,
      };
      const result = normalizeColumnFilterModel(model);
      expect(result).toEqual(model);
    });
  });

  describe("in and notIn operators", () => {
    it("normalizes to null when values array is empty", () => {
      const model = { op: "in" as const, values: [] as const };
      const result = normalizeColumnFilterModel(model);
      expect(result).toBeNull();
    });

    it("normalizes notIn to null when values array is empty", () => {
      const model = { op: "notIn" as const, values: [] as const };
      const result = normalizeColumnFilterModel(model);
      expect(result).toBeNull();
    });

    it("preserves in with single value", () => {
      const model = { op: "in" as const, values: ["test"] as const };
      const result = normalizeColumnFilterModel(model);
      expect(result).toEqual(model);
    });

    it("removes duplicate values by Object.is equality", () => {
      const model = { op: "in" as const, values: ["a", "b", "a", "c", "b"] as const };
      const result = normalizeColumnFilterModel(model);
      expect(result).toEqual({ op: "in" as const, values: ["a", "b", "c"] as const });
    });

    it("removes NaN duplicates from in", () => {
      const model = {
        op: "in" as const,
        values: [1, Number.NaN, 2, Number.NaN] as const,
      };
      const result = normalizeColumnFilterModel(model);
      // NaN !== NaN, but Object.is considers them equal, so should deduplicate second NaN
      expect(result).toEqual({ op: "in" as const, values: [1, Number.NaN, 2] as const });
    });

    it("preserves notIn with multiple values", () => {
      const model = { op: "notIn" as const, values: [1, 2, 3] as const };
      const result = normalizeColumnFilterModel(model);
      expect(result).toEqual(model);
    });

    it("removes duplicates from notIn", () => {
      const model = { op: "notIn" as const, values: [1, 2, 1, 3] as const };
      const result = normalizeColumnFilterModel(model);
      expect(result).toEqual({ op: "notIn" as const, values: [1, 2, 3] as const });
    });
  });

  describe("null operators", () => {
    it("returns isNull unchanged", () => {
      const model = { op: "isNull" as const };
      const result = normalizeColumnFilterModel(model);
      expect(result).toEqual(model);
    });

    it("returns isNotNull unchanged", () => {
      const model = { op: "isNotNull" as const };
      const result = normalizeColumnFilterModel(model);
      expect(result).toEqual(model);
    });
  });
});

describe("getColumnFilterOperators", () => {
  it("returns empty array for view-only columns", () => {
    const column = createViewOnlyColumn<Row>("actions");
    const input = {
      column,
      capabilities: defaultInMemoryCapabilities(),
    };

    const result = getColumnFilterOperators(input);
    expect(result).toEqual([]);
  });

  it("returns empty array when filtering is disabled", () => {
    const columnDef: ColumnDef<Row> = {
      id: "amount",
      field: "amount",
      type: "number",
    };
    const column = createNormalizedColumn(columnDef);
    const input = {
      column,
      capabilities: {
        ...defaultInMemoryCapabilities(),
        filtering: { enabled: false, operators: [] },
      },
    };

    const result = getColumnFilterOperators(input);
    expect(result).toEqual([]);
  });

  it("returns intersection of model-supported and column-type-valid operators", () => {
    const columnDef: ColumnDef<Row> = {
      id: "status",
      field: "status",
      type: "string",
    };
    const column = createNormalizedColumn(columnDef);
    const input = {
      column,
      capabilities: defaultInMemoryCapabilities(),
    };

    const result = getColumnFilterOperators(input);
    // String type supports: eq, neq, in, notIn, isNull, isNotNull, contains, startsWith, endsWith
    expect(result).toContain("eq");
    expect(result).toContain("contains");
    expect(result).toContain("startsWith");
    expect(result).toContain("endsWith");
    // Number operators should not be included
    expect(result).not.toContain("gt");
    expect(result).not.toContain("between");
  });

  it("filters by adapter capabilities", () => {
    const columnDef: ColumnDef<Row> = {
      id: "status",
      field: "status",
      type: "string",
    };
    const column = createNormalizedColumn(columnDef);
    const input = {
      column,
      capabilities: {
        ...defaultInMemoryCapabilities(),
        filtering: {
          enabled: true,
          operators: ["eq", "neq"] as any[],
        },
      },
    };

    const result = getColumnFilterOperators(input);
    // Only eq and neq from the adapter capabilities
    expect(result).toEqual(["eq", "neq"]);
  });

  it("filters by column-specific filterOperators", () => {
    const columnDef: ColumnDef<Row> = {
      id: "status",
      field: "status",
      type: "string",
      filterOperators: ["eq", "contains"],
    };
    const column = createNormalizedColumn(columnDef);
    const input = {
      column,
      capabilities: defaultInMemoryCapabilities(),
    };

    const result = getColumnFilterOperators(input);
    // Only eq and contains as specified by filterOperators
    expect(result).toEqual(["eq", "contains"]);
  });

  it("returns operators for number columns", () => {
    const columnDef: ColumnDef<Row> = {
      id: "amount",
      field: "amount",
      type: "number",
    };
    const column = createNormalizedColumn(columnDef);
    const input = {
      column,
      capabilities: defaultInMemoryCapabilities(),
    };

    const result = getColumnFilterOperators(input);
    // Number type supports: eq, neq, gt, gte, lt, lte, between, in, notIn, isNull, isNotNull
    expect(result).toContain("eq");
    expect(result).toContain("gt");
    expect(result).toContain("between");
    expect(result).toContain("in");
    // String operators should not be included
    expect(result).not.toContain("contains");
  });

  it("returns operators for boolean columns", () => {
    const columnDef: ColumnDef<Row> = {
      id: "active",
      field: "active",
      type: "boolean",
    };
    const column = createNormalizedColumn(columnDef);
    const input = {
      column,
      capabilities: defaultInMemoryCapabilities(),
    };

    const result = getColumnFilterOperators(input);
    // Boolean type supports: eq, neq, isNull, isNotNull
    expect(result).toContain("eq");
    expect(result).toContain("neq");
    expect(result).toContain("isNull");
    expect(result).toContain("isNotNull");
    // Other operators should not be included
    expect(result).not.toContain("gt");
    expect(result).not.toContain("contains");
  });

  it("returns operators for date columns", () => {
    const columnDef: ColumnDef<Row> = {
      id: "settledAt",
      field: "settledAt",
      type: "date",
    };
    const column = createNormalizedColumn(columnDef);
    const input = {
      column,
      capabilities: defaultInMemoryCapabilities(),
    };

    const result = getColumnFilterOperators(input);
    // Date type supports comparable operators
    expect(result).toContain("eq");
    expect(result).toContain("gt");
    expect(result).toContain("between");
    expect(result).not.toContain("contains");
  });

  it("returns empty array when capabilities and column filters have no intersection", () => {
    const columnDef: ColumnDef<Row> = {
      id: "status",
      field: "status",
      type: "string",
      filterOperators: ["startsWith"],
    };
    const column = createNormalizedColumn(columnDef);
    const input = {
      column,
      capabilities: {
        ...defaultInMemoryCapabilities(),
        filtering: {
          enabled: true,
          operators: ["eq", "neq"] as const,
        },
      },
    };

    const result = getColumnFilterOperators(input);
    expect(result).toEqual([]);
  });

  it("respects overlay column filterOperators if present", () => {
    const columnDef: ColumnDef<Row> = {
      id: "status",
      field: "status",
      type: "string",
    };
    const column: NormalizedColumn<Row> = {
      kind: "schema",
      id: "status",
      column: columnDef,
      overlay: {
        id: "status",
        // Note: overlay doesn't have filterOperators in current schema
        // but test that it would be considered if it did
      },
      copyable: true,
    };
    const input = {
      column,
      capabilities: defaultInMemoryCapabilities(),
    };

    const result = getColumnFilterOperators(input);
    // Should use column.column.filterOperators if overlay doesn't define it
    expect(result.length).toBeGreaterThan(0);
  });
});
